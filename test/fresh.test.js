'use strict';
// Fresh searches, with neither a model nor a browser: what each persona keeps
// in stock, what the model's words are allowed to become, and how a session
// takes from the stock.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createStock, collect, requestFor, nearRepeat, SYSTEM, TARGET, LOW, MOST_KEPT } = require('../src/engine/fresh');
const { createRuntime } = require('../src/engine/runtime');
const { tmpDir, startStandInAi } = require('./helpers');

const BAKER = 'sourdough-baker';
const THREE = ['why is my sourdough starter smelling like acetone', 'how to shape a boule tightly for better crumb', 'best rice flour for dusting bannetons'];

// What the stand-in model answers for a persona: one of the persona's own
// searches again, twelve that pass, and one about something intimate.
const TEMPLATES = [
  (w) => `is ${w} worth it for a complete beginner`,
  (w) => `common mistakes with ${w} and how to avoid them`,
  (w) => `${w} clubs and meets near me this summer`,
  (w) => `how much should I spend on ${w} tools`,
  (w) => `second hand ${w} gear what to look for`,
  (w) => `best books to learn ${w} from scratch`,
  (w) => `${w} in winter what changes outdoors`,
  (w) => `gift ideas for someone who loves ${w}`,
  (w) => `how long before ${w} starts to feel easy`,
  (w) => `storage and shelf life of ${w} supplies`,
  (w) => `my first week with ${w} what surprised me`,
  (w) => `${w} classes nearby prices compared`,
];
const answerFor = (person, templates = TEMPLATES) => JSON.stringify({ searches: [person.searches[0].toUpperCase(), ...templates.map((make) => make(person.id.split('-')[0])), 'an anxiety relief technique that works'] });
const named = (body) => (/The person: "([^"]+)"/.exec(body.messages[1].content) || [])[1];

test('a stock holds what a persona has waiting; a search is typed once and then remembered', (t) => {
  const file = path.join(tmpDir(t), 'fresh-searches.json');
  const stock = createStock({ file });
  assert.equal(stock.count(BAKER), 0, 'a persona with no stock has nothing waiting');
  assert.equal(stock.take(BAKER, 'https://www.allrecipes.com/'), null);
  assert.equal(fs.existsSync(file), false, 'and nothing was written for it');
  assert.deepEqual(stock.counts(), {});

  const added = stock.add(BAKER, THREE, { at: new Date('2026-12-08T12:00:00Z'), model: 'stand-in' });
  assert.deepEqual(added, THREE);
  assert.equal(stock.count(BAKER), 3);
  assert.deepEqual(stock.get(BAKER).made, [{ at: '2026-12-08T12:00:00.000Z', model: 'stand-in', count: 3 }]);
  // The one in stock that suits the page, so that the engine is likely to list the site...
  assert.equal(stock.suits(BAKER, 'https://www.kingarthurbaking.com/recipes/shaping-a-boule'), true);
  assert.equal(stock.take(BAKER, 'https://www.kingarthurbaking.com/recipes/shaping-a-boule'), THREE[1]);
  assert.equal(stock.suits(BAKER, 'https://www.kingarthurbaking.com/recipes/shaping-a-boule'), false, 'it has been typed: none of the others suits the page');
  assert.equal(stock.suits(BAKER, 'https://www.theperfectloaf.com/'), false, 'a front page with no words in common');
  assert.equal(stock.suits('knitter', 'https://www.allrecipes.com/'), false);
  // A page that suits none of them in particular gets the first.
  assert.equal(stock.take(BAKER, 'https://www.nothing-in-common.example/'), THREE[0]);
  assert.equal(stock.count(BAKER), 1);
  assert.deepEqual(stock.get(BAKER).used, [THREE[1], THREE[0]]);
  assert.equal(stock.take('knitter', 'https://www.allrecipes.com/'), null, 'another persona has none');

  // What the app reads back when it starts again.
  const again = createStock({ file });
  assert.equal(again.count(BAKER), 1);
  assert.deepEqual(again.get(BAKER).fresh, [THREE[2]]);
  assert.deepEqual(again.get(BAKER).used, [THREE[1], THREE[0]]);
  assert.equal(path.basename(again.file), 'fresh-searches.json');

  // One already there, or already typed, is not added twice.
  assert.deepEqual(stock.add(BAKER, [THREE[1].toUpperCase(), THREE[0], 'is a banneton worth the money']), ['is a banneton worth the money']);
  // Taken away for good: not waiting any more, and remembered so that the model does not write them again.
  assert.equal(stock.clear(BAKER), 2);
  assert.equal(stock.count(BAKER), 0);
  assert.equal(stock.take(BAKER, 'https://www.allrecipes.com/'), null);
  assert.deepEqual(stock.get(BAKER).used, [THREE[1], THREE[0], THREE[2], 'is a banneton worth the money']);
  assert.equal(stock.clear('knitter'), 0, 'nothing to take away from a persona with no stock');

  // A persona that is gone takes its stock with it.
  stock.forget(BAKER);
  assert.equal(stock.get(BAKER), null);
  assert.deepEqual(stock.counts(), {});
});

test('a stock file is read as it can be: what is not a search, a persona or a row is left out', (t) => {
  const file = path.join(tmpDir(t), 'fresh-searches.json');
  fs.writeFileSync(file, '{ not json at all');
  assert.deepEqual(createStock({ file }).counts(), {}, 'a torn file reads as empty');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      personas: {
        'sourdough-baker': { fresh: ['a good search one', 42, '', 'a good search two'], used: Array.from({ length: MOST_KEPT + 5 }, (_, i) => `typed search number ${i}`), made: 'junk' },
        'Not An Id': { fresh: ['x'] },
        'bad-row': 'not a row',
      },
    }),
  );
  const stock = createStock({ file });
  assert.deepEqual(stock.get('sourdough-baker').fresh, ['a good search one', 'a good search two']);
  assert.equal(stock.get('sourdough-baker').used.length, MOST_KEPT, 'the most recent ones are kept');
  assert.equal(stock.get('sourdough-baker').used[0], 'typed search number 5');
  assert.deepEqual(stock.get('sourdough-baker').made, []);
  assert.equal(stock.get('Not An Id'), null);
  assert.equal(stock.get('bad-row'), null);
  assert.deepEqual(stock.all()['sourdough-baker'].fresh, ['a good search one', 'a good search two']);
});

test('only words a person could type are kept, each once, and none a rewording of one typed before', () => {
  const known = ['sourdough starter feeding schedule', 'how to shape a boule tightly for better crumb'];
  const answer = JSON.stringify({
    searches: [
      'why is my sourdough starter smelling like acetone',
      'SOURDOUGH STARTER FEEDING SCHEDULE', // typed many times already
      'shaping a boule tightly for a better crumb', // the same search in other words
      'https://www.allrecipes.com/sourdough', // an address
      'anxiety relief techniques for beginners', // about something intimate
      'how to fix gummy crumb in high hydration sourdough', // two words in common with another search: another question
      42,
      'is a banneton worth it',
    ],
  });
  assert.deepEqual(collect(answer, { known }), { searches: ['why is my sourdough starter smelling like acetone', 'how to fix gummy crumb in high hydration sourdough', 'is a banneton worth it'], repeated: 2, refused: 3 });
  assert.deepEqual(collect(answer, { known, limit: 1 }), { searches: ['why is my sourdough starter smelling like acetone'], repeated: 0, refused: 0 }, 'only as many as were asked for');
  assert.deepEqual(collect('["one good search", "another good search"]', {}), { searches: ['one good search', 'another good search'], repeated: 0, refused: 0 }, 'a bare list is taken too');
  for (const junk of ['I cannot help with that.', null, '{"searches": "none"}']) assert.deepEqual(collect(junk, {}), { searches: [], repeated: 0, refused: 0 }, String(junk));
  // The same question in other words is told by its subject words; a new question about the same thing is not.
  assert.equal(nearRepeat('shaping a boule tightly for a better crumb', known), true);
  assert.equal(nearRepeat('best bread flour for high hydration sourdough', ['how to fix gummy crumb in high hydration sourdough']), false);
  assert.equal(nearRepeat('is a banneton worth it', ['is a banneton worth the money']), false, 'too short to tell, and left alone');
  assert.equal(nearRepeat('anything at all', []), false);
});

test('the model is told who the person is, what they searched for already, and how many to write: nothing else', () => {
  const person = { name: 'Sourdough Baker', blurb: 'Keeps a starter on the counter.', searches: ['sourdough starter guide', 'baking steel vs stone'] };
  const asked = requestFor(person, { used: ['why is my sourdough starter runny'], want: 7 });
  assert.match(asked, /The person: "Sourdough Baker"\. Keeps a starter on the counter\./);
  assert.match(asked, /Searched for many times already:\n- sourdough starter guide\n- baking steel vs stone/);
  assert.match(asked, /Typed recently\. Write none of these again, and nothing that only rewords one:\n- why is my sourdough starter runny/);
  assert.match(asked, /Write 7 new searches, all different from each other\.$/);
  assert.equal(asked.includes('Typed recently'), true);
  const first = requestFor(person);
  assert.equal(first.includes('Typed recently'), false, 'nothing to avoid on the first stock');
  assert.match(first, /Write 12 new searches/);
  assert.equal(TARGET, 12);
  assert.equal(LOW, 4);
  assert.match(SYSTEM, /Never anything intimate/);
  assert.match(SYSTEM, /Never write web addresses/);
  assert.match(SYSTEM, /\{"searches":\[/);
});

test('fresh searches are written for the personas that are on, one request at a time, and only what passes the rules is kept', async (t) => {
  const dir = tmpDir(t);
  const lines = [];
  const runtime = createRuntime({ dataDir: dir, log: (line) => lines.push(line), now: () => new Date('2026-12-08T12:00:00Z'), random: () => 0.1 });
  const ai = await startStandInAi({ answer: '{}' });
  t.after(ai.close);
  const chats = () => ai.requests.filter((r) => r.path === '/v1/chat/completions');
  const on = runtime.store.list().filter((p) => p.enabled);
  assert.equal(on.length, 6);

  // Nothing is asked of any model before the server is set, and the switch is off until the user turns it on.
  assert.equal(runtime.settings.get().ai.freshSearches, false);
  await assert.rejects(runtime.writeSearches({}), /No AI server is set/);
  runtime.settings.patch({ ai: { baseUrl: ai.origin, model: 'stand-in' } });
  await assert.rejects(runtime.writeSearches({ persona: 'nobody' }), /unknown persona "nobody"/);

  // The first answer is held back: no second request is made until it has arrived.
  let hold = true;
  let release = null;
  const answering = () => ai.answerWith((body) => answerFor(runtime.store.list().find((p) => p.name === named(body))));
  const holdFirst = () =>
    ai.answerWith((body) => {
      const text = answerFor(runtime.store.list().find((p) => p.name === named(body)));
      if (!hold) return text;
      hold = false;
      return new Promise((resolve) => (release = () => resolve(text)));
    });
  holdFirst();
  const writing = runtime.writeSearches({});
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(chats().length, 1, 'one request at a time');
  release();
  const report = await writing;

  // What was asked, and of whom.
  assert.deepEqual(report.written.map((w) => [w.id, w.added, w.stock]), on.map((p) => [p.id, 12, 12]), JSON.stringify(report));
  assert.deepEqual([report.full, report.failed], [[], []]);
  assert.equal(report.stoppedEarly, false);
  assert.equal(chats().length, on.length, 'one request for each persona that is on');
  const first = chats()[0].body;
  assert.equal(first.model, 'stand-in');
  assert.equal(first.messages[0].content, SYSTEM);
  assert.equal(first.messages[0].role, 'system');
  assert.match(first.messages[1].content, /The person: "Sourdough Baker"\. /);
  for (const q of on[0].searches) assert.ok(first.messages[1].content.includes(`- ${q}`), q);
  assert.equal(first.messages[1].content.includes('Typed recently'), false);
  assert.ok(first.max_tokens >= 2, 'the answer is limited');
  assert.equal(first.reasoning_effort, 'none');
  for (const body of chats().map((r) => r.body)) {
    assert.equal(body.messages[0].content, SYSTEM);
    assert.equal(/The person: "Knitter"/.test(body.messages[1].content), false, 'a persona that is off is not asked for');
  }
  assert.ok(lines.includes('fresh searches: 12 written for Sourdough Baker (12 in stock)'), lines.filter((l) => /fresh/.test(l)).join(' | '));

  // What was kept, where it lives, and what the window is shown.
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'fresh-searches.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved.personas).sort(), on.map((p) => p.id).sort());
  assert.equal(saved.personas[BAKER].fresh.length, 12);
  assert.equal(saved.personas[BAKER].fresh.includes(on[0].searches[0].toUpperCase()), false, 'the one typed many times already was not kept again');
  assert.deepEqual(saved.personas[BAKER].made, [{ at: '2026-12-08T12:00:00.000Z', model: 'stand-in', count: 12 }]);
  assert.deepEqual(runtime.freshState()[BAKER], { fresh: TEMPLATES.map((make) => make('sourdough')), used: 0, made: saved.personas[BAKER].made });
  assert.equal(createRuntime({ dataDir: dir }).stock.count(BAKER), 12, 'the next time the app starts');

  // A session's arrival takes from the stock.
  const target = 'https://www.kingarthurbaking.com/recipes/bread-recipes';
  const pack = (to) => Buffer.from(to).toString('base64').split('+').join('-').split('/').join('_').replace(/=+$/, '');
  const result = `https://www.bing.com/ck/a?!&&p=${'ab'.repeat(20)}&ptn=3&u=a1${pack(target)}&ntb=1`;
  const page = {
    current: '',
    mainDocument: null,
    goto: async (url) => (page.current = url) && { status: 200, loaded: true },
    settle: async () => page.current,
    url: () => page.current,
    evaluate: async (fn) => (fn.name === 'challengeProbe' ? { title: 'bread - Search', bodyText: '1,000 results' } : [{ attr: result, text: 'Bread recipes' }]),
    clickLink: async () => {
      page.current = target;
      page.mainDocument = { url: target, referer: 'https://www.bing.com/', at: Date.now() };
      return true;
    },
  };
  const arrival = await runtime.makeSearch()(page, { persona: runtime.store.get(BAKER), url: target });
  assert.equal(arrival.ok, true, arrival.reason);
  assert.equal(arrival.query, 'is sourdough worth it for a complete beginner', 'a fresh one, not one of the four the persona has always typed');
  assert.equal(runtime.stock.count(BAKER), 11);
  assert.equal(createRuntime({ dataDir: dir }).stock.get(BAKER).used.length, 1, 'and it is remembered as typed');

  // Personas with a full stock are not asked again. The one a session has
  // taken from is asked, and a model that only repeats what is there adds nothing.
  answering();
  const again = await runtime.writeSearches({});
  assert.deepEqual(again.full.map((f) => f.id), on.slice(1).map((p) => p.id), JSON.stringify(again));
  assert.deepEqual(again.written.map((w) => [w.id, w.added, w.stock]), [[BAKER, 0, 11]]);
  assert.equal(chats().length, on.length + 1, 'one request, for the one below twelve');

  // One persona by name, one that is off.
  const knitter = runtime.store.get('knitter');
  ai.answerWith(() => JSON.stringify({ searches: [knitter.searches[0], knitter.searches[1]] }));
  const one = await runtime.writeSearches({ persona: 'knitter' });
  assert.deepEqual(one.written, [{ id: 'knitter', name: knitter.name, added: 0, stock: 0 }]);
  assert.equal(chats().length, on.length + 2);
  assert.equal(chats().at(-1).body.messages[1].content.startsWith(`The person: "${knitter.name}"`), true);
  assert.ok(lines.includes(`fresh searches: nothing new for ${knitter.name}; the model repeated what was there`));

  // A server that refuses: that persona is passed over with the reason, and the others go on.
  const stubborn = await startStandInAi({ refuse: true });
  t.after(stubborn.close);
  runtime.settings.patch({ ai: { baseUrl: stubborn.origin } });
  const failed = await runtime.writeSearches({ persona: 'knitter' });
  assert.deepEqual(failed.written, []);
  assert.equal(failed.failed.length, 1);
  assert.equal(failed.failed[0].id, 'knitter');
  assert.ok(failed.failed[0].reason.length > 0);
  assert.ok(lines.some((line) => line.startsWith(`fresh searches: ${knitter.name} was passed over (`)), lines.slice(-3).join(' | '));
});

test('before a session, a persona running low is given more only with the switch on; a server that fails costs nothing', async (t) => {
  const dir = tmpDir(t);
  const lines = [];
  const runtime = createRuntime({ dataDir: dir, log: (line) => lines.push(line) });
  const ai = await startStandInAi({ answer: '{}' });
  t.after(ai.close);
  const stubborn = await startStandInAi({ refuse: true });
  t.after(stubborn.close);
  const chats = () => ai.requests.filter((r) => r.path === '/v1/chat/completions');
  const knitter = runtime.store.get('knitter');
  ai.answerWith((body) => answerFor(runtime.store.list().find((p) => p.name === named(body))));
  runtime.settings.patch({ ai: { baseUrl: ai.origin, model: 'stand-in' } });

  // The switch off: nothing is asked, however little the persona has.
  assert.equal(await runtime.prepareSession('knitter'), null);
  assert.equal(chats().length, 0);
  runtime.settings.patch({ ai: { freshSearches: true } });
  assert.equal(await runtime.prepareSession('knitter'), 12, 'a persona with nothing in stock is given twelve');
  assert.equal(chats().length, 1);
  assert.equal(chats()[0].body.messages[1].content.startsWith(`The person: "${knitter.name}"`), true);
  assert.ok(lines.includes(`fresh searches: 12 written for ${knitter.name} before the session`), lines.join(' | '));
  assert.equal(await runtime.prepareSession('knitter'), null, 'a full stock needs nothing');
  assert.equal(chats().length, 1);

  // Running low: more are asked for, and the model is told what was typed already.
  for (let i = 0; i < TARGET - LOW + 1; i++) runtime.stock.take('knitter');
  assert.equal(runtime.stock.count('knitter'), LOW - 1);
  assert.equal(await runtime.prepareSession('knitter'), 0, 'asked, but the stand-in only repeated what was typed');
  assert.equal(chats().length, 2);
  const asked = chats()[1].body.messages[1].content;
  assert.match(asked, /Typed recently\. Write none of these again/);
  assert.ok(asked.includes('- is knitter worth it for a complete beginner'), asked);
  assert.ok(lines.includes(`fresh searches: nothing new for ${knitter.name} before the session; the model repeated what was there`), lines.join(' | '));

  // A server that does not answer: said once, and the session goes ahead.
  runtime.settings.patch({ ai: { baseUrl: stubborn.origin } });
  assert.equal(await runtime.prepareSession('pc-builder'), null);
  assert.ok(lines.some((line) => /fresh searches: none could be written for .+; the session uses its own searches/.test(line)), lines.join(' | '));
  // A persona that does not exist, or a server not set: nothing happens.
  assert.equal(await runtime.prepareSession('nobody'), null);
  runtime.settings.patch({ ai: { baseUrl: '' } });
  assert.equal(await runtime.prepareSession('knitter'), null);
});

test('stopping between one persona and the next, taking a stock away, and a persona removed with its stock', async (t) => {
  const dir = tmpDir(t);
  const runtime = createRuntime({ dataDir: dir, log: () => {} });
  const ai = await startStandInAi({ answer: '{}' });
  t.after(ai.close);
  const chats = () => ai.requests.filter((r) => r.path === '/v1/chat/completions');
  runtime.settings.patch({ ai: { baseUrl: ai.origin, model: 'stand-in' } });
  ai.answerWith((body) => answerFor(runtime.store.list().find((p) => p.name === named(body))));
  const on = runtime.store.list().filter((p) => p.enabled);
  const before = chats().length;
  const stopped = await runtime.writeSearches({ shouldStop: () => chats().length - before >= 1 });
  assert.deepEqual(stopped.written.map((w) => w.id), [on[0].id], 'the first was written, and no second was asked');
  assert.equal(stopped.stoppedEarly, true);
  assert.equal(chats().length - before, 1);

  // Taken away: not waiting any more, remembered so that it is not written again.
  assert.throws(() => runtime.clearSearches('nobody'), /unknown persona "nobody"/);
  assert.equal(runtime.clearSearches(on[0].id), 12);
  assert.equal(runtime.stock.count(on[0].id), 0);
  assert.equal(runtime.freshState()[on[0].id].fresh.length, 0);
  assert.equal(runtime.freshState()[on[0].id].used, 12);
  const after = await runtime.writeSearches({ persona: on[0].id });
  assert.equal(after.written[0].added, 0, 'the same twelve are not written again');

  // A persona made with AI takes its stock with it when it is removed.
  runtime.store.addPersona({ id: 'made-one', name: 'Made One', blurb: 'Made for a test.', defaultOn: false, sensitive: false, pack: 'everyday', urls: Array.from({ length: 8 }, (_, i) => `https://made.test/page-${i}`), searches: ['how to glaze a made pot', 'best clay for a first made pot', 'made pot kiln schedule'] });
  runtime.stock.add('made-one', ['a fresh search for a made persona']);
  assert.equal(runtime.stock.count('made-one'), 1);
  runtime.removePersona('made-one');
  assert.equal(runtime.stock.get('made-one'), null);
});
