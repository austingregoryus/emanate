'use strict';
// Talking to a language model the user runs themselves, against a stand-in
// server with the same shape: what is sent, what is accepted, the rules a
// home server needs kept (a limit on every answer, thinking off, nothing
// loaded just to check it), and that nothing at all is sent until the user
// has set the server up.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAi, jsonFrom, normalizeBase } = require('../src/engine/ai');
const { startStandInAi } = require('./helpers');
const { sanitizeSettings, DEFAULTS } = require('../src/engine/settings');

test('an address is taken as typed, with or without the scheme, and nothing else is', () => {
  assert.equal(normalizeBase('http://192.0.2.10:11434/'), 'http://192.0.2.10:11434');
  assert.equal(normalizeBase(' 192.0.2.10:11434 '), 'http://192.0.2.10:11434');
  assert.equal(normalizeBase('localhost:1234'), 'http://localhost:1234');
  assert.equal(normalizeBase('https://ai.lan:8443/v1/'), 'https://ai.lan:8443/v1');
  for (const bad of ['', '   ', 'not an address', 'ftp://192.168.1.5:3000', 'mailto:someone@example.org', 'http://user:secret@192.168.1.5:3000', 'http://192.168.1.5:3000/?x=1', 'http://192.168.1.5:3000/#chat', 'http://192.168.1.5:3000/page.html', null, 42]) {
    assert.equal(normalizeBase(bad), null, String(bad));
  }
});

test('the JSON in an answer is found wherever the model put it', () => {
  assert.deepEqual(jsonFrom('{"name":"A","searches":["x"]}'), { name: 'A', searches: ['x'] });
  assert.deepEqual(jsonFrom('Here it is:\n```json\n{"name":"A"}\n```\nHope that helps.'), { name: 'A' });
  assert.deepEqual(jsonFrom('<think>maybe {"name":"a thought"}</think> {"name":"A"}'), { name: 'A' });
  assert.deepEqual(jsonFrom('[{"name":"A"},{"name":"B"},]'), [{ name: 'A' }, { name: 'B' }]);
  assert.equal(jsonFrom('I would rather not.'), null);
  assert.equal(jsonFrom(null), null);
});

test('the AI settings are three lines of text at most, possibly empty, and one on/off switch; nothing else gets in', () => {
  const { values, problems } = sanitizeSettings({ ai: { baseUrl: ' 192.0.2.10:11434 ', apiKey: 'sk-abc', model: ' qwen3:14b ' }, bogus: true });
  assert.deepEqual(problems, []);
  assert.equal('bogus' in values, false);
  assert.deepEqual(values.ai, { baseUrl: '192.0.2.10:11434', apiKey: 'sk-abc', model: 'qwen3:14b', freshSearches: false });
  assert.deepEqual(sanitizeSettings({}).values.ai, DEFAULTS.ai);
  assert.equal(DEFAULTS.ai.freshSearches, false, 'nothing is asked of the model before a session until the user turns this on');
  assert.equal(sanitizeSettings({ ai: { freshSearches: true } }).values.ai.freshSearches, true);
  for (const [key, bad] of [
    ['ai.baseUrl', 'http://x\n/y'],
    ['ai.baseUrl', 42],
    ['ai.baseUrl', `http://${'a'.repeat(400)}`],
    ['ai.apiKey', 'sk-abc\u0000'],
    ['ai.apiKey', ['sk-abc']],
    ['ai.model', 'a'.repeat(201)],
    ['ai.freshSearches', 'yes'],
    ['ai.freshSearches', 1],
  ]) {
    const name = key.split('.')[1];
    const result = sanitizeSettings({ [key.split('.')[0]]: { [name]: bad } });
    assert.deepEqual(result.problems.map((p) => p.key), [key], `${key} accepts ${JSON.stringify(bad)}`);
    assert.equal(result.values.ai[name], DEFAULTS.ai[name], 'and falls back to its default');
  }
});

test('nothing is sent anywhere until the server and a model are given', async (t) => {
  const standIn = await startStandInAi();
  t.after(standIn.close);
  const none = createAi({});
  assert.equal(none.configured(), false);
  await assert.rejects(none.chat({ user: 'hello' }), /no AI server address is set/);
  assert.deepEqual(await none.check(), { ok: false, state: 'unset', models: [], message: 'no AI server address is set' });
  assert.equal(standIn.requests.length, 0, 'not one request was made');

  const noModel = createAi({ baseUrl: standIn.origin });
  assert.equal(noModel.configured(), false);
  await assert.rejects(noModel.chat({ user: 'hello' }), /no model is named/);
  // ...but the server is still asked what it has, so the window can show it.
  const checked = await noModel.check();
  assert.equal(checked.ok, false);
  assert.equal(checked.state, 'unnamed');
  assert.deepEqual(checked.models, [{ id: 'stand-in', name: 'Stand-in Model' }]);
  assert.match(checked.message, /Ready to use: stand-in\. Now name one\./);
  assert.equal(standIn.requests.filter((r) => r.path.startsWith('/v1/chat')).length, 0, 'and no model was asked anything');

  const wrong = createAi({ baseUrl: 'not an address', model: 'stand-in' });
  assert.equal(wrong.configured(), false);
  assert.equal((await wrong.check()).state, 'unset');
});

test('a chat request goes where an OpenAI-compatible server expects it, with the things a home server needs', async (t) => {
  const standIn = await startStandInAi({ answer: 'A ready answer.' });
  t.after(standIn.close);
  const ai = createAi({ baseUrl: standIn.origin, apiKey: ' sk-test-123 ', model: 'stand-in' });
  assert.equal(ai.configured(), true);
  assert.equal(ai.hasKey, true);
  assert.equal(await ai.chat({ system: 'You are brief.', user: 'Say ready.', temperature: 0.3, maxTokens: 64 }), 'A ready answer.');
  const sent = standIn.requests[0];
  assert.equal(`${sent.method} ${sent.path}`, 'POST /v1/chat/completions', 'the standard address first');
  assert.equal(sent.headers.authorization, 'Bearer sk-test-123');
  assert.equal(sent.headers['content-type'], 'application/json');
  assert.deepEqual(sent.body, {
    model: 'stand-in',
    messages: [
      { role: 'system', content: 'You are brief.' },
      { role: 'user', content: 'Say ready.' },
    ],
    temperature: 0.3,
    max_tokens: 64,
    stream: false,
    reasoning_effort: 'none',
    chat_template_kwargs: { enable_thinking: false },
  });
  // No limit given: a sensible one is sent anyway, and never a single token (some servers answer those from a different model).
  assert.equal((await createAi({ baseUrl: standIn.origin, model: 'stand-in' }).chat({ user: 'x', maxTokens: 1 })).length > 0, true);
  assert.equal(standIn.requests.at(-1).body.max_tokens, 2);
  assert.equal('authorization' in standIn.requests.at(-1).headers, false, 'with no key given, none is sent');
  // Thinking can be left on for a hard question.
  await ai.chat({ user: 'think hard', thinking: true });
  assert.equal('reasoning_effort' in standIn.requests.at(-1).body, false);
  assert.equal('chat_template_kwargs' in standIn.requests.at(-1).body, false);
});

test('a server that keeps to the other usual addresses is understood: /v1 on the end of the address, Ollama\'s own list, Open WebUI\'s path', async (t) => {
  // LM Studio, llama.cpp and vLLM are usually named with the version on the end.
  const openai = await startStandInAi({ shape: 'openai', answer: 'From the OpenAI-shaped server.' });
  t.after(openai.close);
  const a = createAi({ baseUrl: `${openai.origin}/v1`, model: 'stand-in' });
  assert.deepEqual(await a.models(), [{ id: 'stand-in', name: 'Stand-in Model' }], 'the list of models is found without doubling the version');
  assert.equal(await a.chat({ user: 'hello' }), 'From the OpenAI-shaped server.');
  assert.deepEqual(openai.requests.map((r) => `${r.method} ${r.path}`), ['GET /v1/models', 'GET /v1/models?all=1', 'POST /v1/chat/completions']);

  // Ollama, named by its port alone.
  const ollama = await startStandInAi({ shape: 'ollama', answer: 'From Ollama.' });
  t.after(ollama.close);
  const b = createAi({ baseUrl: `127.0.0.1:${ollama.port}`, model: 'stand-in' });
  assert.deepEqual(await b.models(), [{ id: 'stand-in', name: 'Stand-in Model' }]);
  assert.equal(await b.chat({ user: 'hello' }), 'From Ollama.');
  assert.equal(await b.chat({ user: 'again' }), 'From Ollama.');
  assert.deepEqual(
    ollama.requests.map((r) => `${r.method} ${r.path}`),
    ['GET /v1/models', 'GET /api/models', 'GET /api/tags', 'GET /api/tags?all=1', 'POST /v1/chat/completions', 'POST /v1/chat/completions'],
    'the usual places are tried once; after that the one that answered is used',
  );

  // Open WebUI keeps to /api/chat/completions first, as a server that answers with a JSON "detail" on its 404s.
  const webui = await startStandInAi({ shape: 'webui-only', answer: 'From the WebUI.' });
  t.after(webui.close);
  const ui = createAi({ baseUrl: webui.origin, model: 'stand-in' });
  assert.equal(await ui.chat({ user: 'hello' }), 'From the WebUI.');
  assert.equal(await ui.chat({ user: 'again' }), 'From the WebUI.');
  assert.deepEqual(
    webui.requests.map((r) => `${r.method} ${r.path}`),
    ['POST /v1/chat/completions', 'POST /api/chat/completions', 'POST /api/chat/completions'],
    'found on the second address, and asked there directly afterwards',
  );
});

test('a check says which models are ready, which load on request, and which name is an alias; it never asks for a load', async (t) => {
  // The shape of the user's own router: the main model is listed under its real name, and an older alias still routes to it.
  const standIn = await startStandInAi({
    models: [{ id: 'small-2b', name: 'small-2b' }, { id: 'main-35b', name: 'main-35b' }],
    answer: 'Ready',
  });
  t.after(standIn.close);
  const main = { model_info: { 'general.architecture': 'qwen35moe', 'general.parameter_count': 35000000000, 'qwen35moe.context_length': 131072 }, details: { quantization_level: 'Q4_K_M' } };
  const small = { model_info: { 'general.architecture': 'minicpm', 'general.parameter_count': 2000000000, 'minicpm.context_length': 16384 }, details: { quantization_level: 'Q8_0' } };
  const giant = { model_info: { 'general.architecture': 'other', 'general.parameter_count': 70000000000, 'other.context_length': 65536 }, details: {} };
  const router = {
    '/v1/models': () => ({ data: [{ id: 'small-2b', object: 'model' }, { id: 'main-35b', object: 'model' }] }),
    '/v1/models?all=1': () => ({ data: [{ id: 'small-2b', object: 'model' }, { id: 'main-35b', object: 'model' }, { id: 'main-alias', object: 'model' }, { id: 'giant-70b', object: 'model' }] }),
    // The same model under two names, the way the router keeps an old name working.
    '/api/show': ({ body }) => (body.model === 'main-alias' || body.model === 'main-35b' ? main : body.model === 'small-2b' ? small : giant),
  };
  standIn.serve(router);

  const make = (model) => createAi({ baseUrl: standIn.origin, model });
  const loaded = await make('main-35b').check();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.state, 'loaded');
  assert.match(loaded.message, /"main-35b" is ready: it answered in \d+\.\d s\./);
  assert.equal(loaded.reply, 'Ready');
  assert.deepEqual(loaded.others.map((m) => m.id), ['main-alias', 'giant-70b']);

  const alias = await make('main-alias').check();
  assert.equal(alias.ok, true);
  assert.equal(alias.state, 'alias');
  assert.equal(alias.aliasOf, 'main-35b');
  assert.match(alias.message, /"main-alias" is another name for "main-35b", which is ready/);

  // One that would have to be loaded is reported, and is not asked for: that is the user's decision to make.
  const asked = standIn.requests.filter((r) => r.path === '/v1/chat/completions').length;
  const demand = await make('giant-70b').check();
  assert.equal(demand.state, 'on-demand');
  assert.equal(demand.ok, true, 'it is a model the server will take');
  assert.match(demand.message, /loads when it is first asked for/);
  assert.equal(standIn.requests.filter((r) => r.path === '/v1/chat/completions').length, asked, 'nothing was asked of it');

  const unknown = await make('nope').check();
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /the server has no model called "nope"\. Ready to use: small-2b, main-35b\./);

  // A server that has one list, and no page that describes models, is not asked twice for nothing it has.
  const plain = await startStandInAi({ answer: 'Ready' });
  t.after(plain.close);
  const once = await createAi({ baseUrl: plain.origin, model: 'stand-in' }).check();
  assert.equal(once.state, 'loaded');
  assert.equal(plain.requests.some((r) => r.path === '/api/show'), false);
});

test('a server that wants a key, refuses one, fails, or says what is wrong, is reported in plain words', async (t) => {
  const keyed = await startStandInAi({ key: 'right-one', answer: 'fine' });
  t.after(keyed.close);
  const ai = createAi({ baseUrl: keyed.origin, apiKey: 'wrong-one', model: 'stand-in' });
  await assert.rejects(ai.chat({ user: 'hello' }), /asked for a key, or refused the one it was given/);
  await assert.rejects(ai.models(), /asked for a key, or refused the one it was given/);
  assert.match((await ai.check()).message, /asked for a key/);

  const failing = await startStandInAi({ status: 500, answer: 'the model is loading' });
  t.after(failing.close);
  await assert.rejects(createAi({ baseUrl: failing.origin, model: 'stand-in' }).chat({ user: 'hello' }), /answered 500: the model is loading/);

  // A model the server does not have: its own list of what it does have is passed on, briefly.
  const missing = await startStandInAi({ status: 404, answer: `model 'nope' not found on this router. Valid models: a, b, c` });
  t.after(missing.close);
  await assert.rejects(createAi({ baseUrl: missing.origin, model: 'nope' }).chat({ user: 'hello' }), /the server has no model called "nope"\. It has: a, b, c/);
  // ...and a check says so first, without asking anything of it.
  const looked = await createAi({ baseUrl: missing.origin, model: 'nope' }).check();
  assert.equal(looked.state, 'unknown');
  assert.equal(missing.requests.filter((r) => r.method === 'POST').length, 1, 'the one request that was asked for');

  // An address that is not an AI server at all.
  const elsewhere = await startStandInAi({ answer: 'never' });
  t.after(elsewhere.close);
  await assert.rejects(createAi({ baseUrl: `${elsewhere.origin}/elsewhere`, model: 'stand-in' }).chat({ user: 'hello' }), /does not answer the way an AI server does/);
  assert.match((await createAi({ baseUrl: `${elsewhere.origin}/elsewhere`, model: 'stand-in' }).check()).message, /does not answer the way an AI server does/);
});

test('the failures a home server is known for are tried once more, the way its docs say; anything else is not', async () => {
  const sleeps = [];
  const make = (statuses, bodies) =>
    createAi({
      baseUrl: 'http://192.0.2.1:9',
      model: 'stand-in',
      sleep: async (ms) => sleeps.push(ms),
      fetch: async (url, { method }) => {
        if (method !== 'POST') return Response.json({ data: [{ id: 'stand-in' }] });
        const status = statuses.shift();
        return status === 200 ? Response.json({ choices: [{ message: { content: 'Second time lucky.' } }] }) : Response.json({ error: { message: bodies.shift(), code: 'x' } }, { status });
      },
    });
  // The lane was swapped under the request (502): asked again at once.
  assert.equal(await make([502, 200], ['upstream dropped']).chat({ user: 'hello' }), 'Second time lucky.');
  assert.deepEqual(sleeps, []);
  // Something failed to load (503): given twenty seconds first.
  assert.equal(await make([503, 200], ['main-variant failed to load']).chat({ user: 'hello' }), 'Second time lucky.');
  assert.deepEqual(sleeps, [20000]);
  // A polite model that is busy (503 "busy") is not pressed; nor is anything else; and two failures are enough.
  await assert.rejects(make([503, 200], ['busy, try again shortly']).chat({ user: 'hello' }), /answered 503: busy, try again shortly/);
  await assert.rejects(make([500, 200], ['boom']).chat({ user: 'hello' }), /answered 500: boom/);
  await assert.rejects(make([502, 502, 200], ['one', 'two']).chat({ user: 'hello' }), /answered 502: two/);
  assert.deepEqual(sleeps, [20000]);
});

test('an answer that is not JSON gets one more try, asked plainly; then it is given up', async (t) => {
  let asks = 0;
  const standIn = await startStandInAi({ answer: () => (++asks === 1 ? 'Sure, here you go!' : asks === 2 ? '{"name":"Second try"}' : '{"name":"Third"}') });
  t.after(standIn.close);
  const ai = createAi({ baseUrl: standIn.origin, model: 'stand-in' });
  assert.deepEqual(await ai.json({ system: 'JSON only.', user: 'Write one.' }), { name: 'Second try' });
  assert.equal(asks, 2);
  assert.equal(standIn.requests[1].body.temperature, 0.2, 'asked again with the dial turned down');
  assert.match(standIn.requests[1].body.messages.at(-1).content, /Answer with JSON only/);

  const stubborn = await startStandInAi({ answer: 'I would rather explain in prose.' });
  t.after(stubborn.close);
  await assert.rejects(createAi({ baseUrl: stubborn.origin, model: 'stand-in' }).json({ user: 'Write one.' }), /did not answer with usable JSON/);
  assert.equal(stubborn.requests.length, 2, 'asked twice at most');
});

test('a server that does not answer in time is said so, and nothing is sent to a machine that is not there', async () => {
  const hanging = (url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
    });
  await assert.rejects(createAi({ baseUrl: 'http://192.0.2.1:3000', model: 'stand-in', fetch: hanging }).chat({ user: 'hello', timeout: 40 }), /did not answer in time/);

  const refused = () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }));
  const checked = await createAi({ baseUrl: 'http://127.0.0.1:1', model: 'stand-in', fetch: refused }).check();
  assert.equal(checked.state, 'unreachable');
  assert.equal(checked.ok, false);
  assert.match(checked.message, /nothing is listening at that address/);
});
