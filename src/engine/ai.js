'use strict';
// Talking to a language model the user runs themselves: any server on this
// network that answers the way OpenAI's chat API does (the user's own router,
// Ollama, LM Studio, llama.cpp, vLLM, Open WebUI). It is on this network and
// nowhere else, and nothing is sent to it at all until the user has given
// Emanate its address and a model (and a key, only if the server asks for
// one). The model is only ever asked for words: never for web addresses, and
// never for anything to do.
//
// Two things go with every request, because a home server needs them. A limit
// on the answer: left alone, llama.cpp's server keeps generating until the
// model decides to stop. And thinking switched off: these are reasoning
// models, and for a short answer the thinking costs more than the answer.
//
// "Check the server" never asks for anything to be loaded. Some servers keep
// big models on disk and load one when it is first asked for, which can take a
// minute or disturb whatever else is running; a check only talks to a model
// that is already in memory, and says plainly when the one named is not.

const CHAT_PATHS = ['/v1/chat/completions', '/api/chat/completions'];
const asModels = (list) => (Array.isArray(list) ? list : []).filter((m) => m && typeof m.id === 'string' && m.id).map((m) => ({ id: m.id, name: m.name || m.id }));
const MODEL_PATHS = [
  { path: '/v1/models', take: (data) => asModels(data && data.data) }, // OpenAI's shape: the router, Ollama, LM Studio, llama.cpp, vLLM
  { path: '/api/models', take: (data) => asModels(data && data.data) }, // Open WebUI
  { path: '/api/tags', take: (data) => asModels((Array.isArray(data && data.models) ? data.models : []).map((m) => m && { id: m.model || m.name, name: m.name })) }, // Ollama's own
];
const READY_MS = 20000; // how long to give a server that failed to load something before asking once more
const KEY_TROUBLE = 'the AI server asked for a key, or refused the one it was given';

// "http://host:3000/" -> "http://host:3000"; "host:3000" is accepted as the
// plain local address it is. null when it is not an address at all.
function normalizeBase(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  let text = url.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && /^[\w.-]+:\d+(\/|$)/.test(text)) text = `http://${text}`;
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (/\.(html?|php|json)$/.test(u.pathname)) return null; // a page on the server, not the server
  return u.origin + u.pathname.replace(/\/+$/, '');
}

// The JSON in a reply, wherever the model put it: bare, in a code fence, or
// with words around it. Thoughts some models write out first are ignored.
function jsonFrom(text) {
  if (typeof text !== 'string') return null;
  let t = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const start = t.search(/[{[]/);
  if (start < 0) return null;
  const body = t.slice(start, t.lastIndexOf(t[start] === '{' ? '}' : ']') + 1);
  for (const candidate of [body, body.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next one */
    }
  }
  return null;
}

function describe(err) {
  if (err && err.name === 'AbortError') return 'the AI server did not answer in time';
  const cause = err && (err.cause || err);
  const code = cause && cause.code;
  if (code === 'ECONNREFUSED') return 'nothing is listening at that address';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'that address has no such machine';
  if (code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'the AI server did not answer';
  return `the AI server could not be reached (${(err && err.message) || err})`;
}

// What a server said when it refused something, in the shapes servers use:
// {"error": {"message", "code"}}, {"detail": "..."} or {"message": "..."}.
function refusalOf(data) {
  const error = data && data.error;
  const message = typeof error === 'string' ? error : (error && error.message) || (data && (typeof data.detail === 'string' ? data.detail : data.message)) || '';
  const code = (error && typeof error === 'object' && error.code) || '';
  return typeof message === 'string' ? { message: message.replace(/\s+/g, ' ').trim(), code: String(code) } : { message: '', code: '' };
}

function createAi(options = {}) {
  const base = options.baseUrl === undefined ? null : normalizeBase(options.baseUrl);
  const key = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const model = typeof options.model === 'string' ? options.model.trim() : '';
  const timeoutMs = options.timeoutMs || 240000; // a small model on busy hardware is slow, a long answer takes a while, and a server may load a model first
  const fetchImpl = options.fetch || ((...args) => fetch(...args));
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  // An address that ends in the API's own version ("/v1", the usual way to
  // name Ollama, LM Studio or llama.cpp) is used as it is; anything else is
  // tried at the two usual places.
  const versioned = Boolean(base && /\/v1$/.test(base));
  const chatPaths = versioned ? ['/chat/completions'] : CHAT_PATHS;
  const modelPaths = versioned ? [{ path: '/models', take: MODEL_PATHS[0].take }] : MODEL_PATHS;
  let chatPath = null; // the address that answered last time
  let modelsPath = null;

  const configured = () => Boolean(base && model);
  const problems = () => {
    const out = [];
    if (!base) out.push(options.baseUrl ? 'that AI address is not usable (it should be the address the server\'s own page is at, such as a computer name or number and a port)' : 'no AI server address is set');
    if (!model) out.push('no model is named');
    return out;
  };

  async function request(pathname, { method = 'GET', body = null, timeout = 20000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const reply = await fetchImpl(base + pathname, {
        method,
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await reply.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        /* a page of HTML, say: reported by status below */
      }
      return { status: reply.status, ok: reply.ok, data };
    } catch (err) {
      throw new Error(describe(err));
    } finally {
      clearTimeout(timer);
    }
  }

  // The models at one kind of address, remembering the one that worked.
  async function fromModels({ all = false } = {}) {
    const paths = modelsPath ? [modelsPath, ...modelPaths.filter((p) => p.path !== modelsPath).map((p) => p.path)] : modelPaths.map((p) => p.path);
    const seen = [];
    for (const [i, pathname] of paths.entries()) {
      const reply = await request(all ? `${pathname}${pathname.includes('?') ? '&' : '?'}all=1` : pathname).catch((err) => {
        if (i === paths.length - 1) throw err;
        return null;
      });
      if (!reply) continue;
      if (reply.status === 401 || reply.status === 403) throw new Error(KEY_TROUBLE);
      seen.push(reply.status);
      const found = reply.ok ? modelPaths.find((p) => p.path === pathname).take(reply.data) : [];
      if (found.length) {
        if (!all) modelsPath = pathname;
        return found;
      }
    }
    throw new Error(seen.length && seen.every((s) => s === 404) ? 'that address does not answer the way an AI server does' : `the AI server offers no models${seen.length ? ` (it answered ${seen[0]} when asked)` : ''}`);
  }

  // The models the server has in memory, and every name it will take. A
  // server that does not know the "all" convention answers the same twice,
  // which is right for it.
  async function catalog() {
    const loaded = await fromModels();
    let every = loaded;
    try {
      const all = await fromModels({ all: true });
      if (all.length >= loaded.length) every = all;
    } catch {
      /* it has one list; that is the list */
    }
    const ready = new Set(loaded.map((m) => m.id));
    return { loaded, every, onDemand: every.filter((m) => !ready.has(m.id)) };
  }

  const models = async () => (await catalog()).loaded;

  // What a model is, as a server that knows Ollama's /api/show describes it:
  // architecture, size, context. The same description under two names is one
  // model with an alias. null when the server cannot say.
  async function fingerprint(id) {
    const reply = await request('/api/show', { method: 'POST', body: { model: id }, timeout: 8000 }).catch(() => null);
    const info = reply && reply.ok && reply.data && typeof reply.data === 'object' ? reply.data.model_info : null;
    if (!info || typeof info !== 'object') return null;
    const facts = Object.keys(info)
      .filter((k) => /architecture|parameter_count|block_count|context_length/.test(k))
      .sort()
      .map((k) => `${k}=${info[k]}`);
    facts.push(`quant=${(reply.data.details && reply.data.details.quantization_level) || ''}`);
    return facts.join(' ');
  }

  // Whether the server can be used: what is ready, and whether the model named
  // is one of them. A model that would have to be loaded is not asked to
  // prove itself, only reported; one that is ready is asked one small
  // question (never a single token: some servers answer those from a
  // different, tiny model, which proves nothing about the one named).
  async function check() {
    if (!base) return { ok: false, state: 'unset', models: [], message: problems()[0] };
    let found;
    try {
      found = await catalog();
    } catch (err) {
      return { ok: false, state: 'unreachable', models: [], message: err.message };
    }
    const ready = found.loaded.map((m) => m.id).join(', ');
    const result = { ok: false, state: 'unnamed', models: found.loaded, others: found.onDemand, message: '' };
    if (!model) {
      result.message = ready ? `the server answered. Ready to use: ${ready}. Now name one.` : 'the server answered, but has no model in memory';
      return result;
    }
    if (found.loaded.some((m) => m.id === model)) result.state = 'loaded';
    else if (found.every.some((m) => m.id === model)) result.state = 'on-demand';
    else {
      result.state = 'unknown';
      result.message = `the server has no model called "${model}". ${ready ? `Ready to use: ${ready}.` : ''}`;
      return result;
    }
    if (result.state === 'on-demand') {
      // Servers keep old names working: it may simply be another name for one that is ready.
      try {
        const own = await fingerprint(model);
        if (own) {
          for (const m of found.loaded) {
            if ((await fingerprint(m.id)) === own) {
              result.state = 'alias';
              result.aliasOf = m.id;
              break;
            }
          }
        }
      } catch {
        /* the server cannot say; it stays "on demand" */
      }
    }
    if (result.state === 'on-demand') {
      result.ok = true;
      result.message = `"${model}" is one this server loads when it is first asked for, so the first answer may take a while, or be refused while the server is busy. Ready now: ${ready}.`;
      return result;
    }
    const started = Date.now();
    try {
      const reply = await chat({ system: 'Answer with one word.', user: 'Say "ready".', temperature: 0, maxTokens: 8, timeout: 60000 });
      result.ms = Date.now() - started;
      result.ok = true;
      result.reply = String(reply).trim().slice(0, 40);
      result.message = `${result.state === 'alias' ? `"${model}" is another name for "${result.aliasOf}", which is` : `"${model}" is`} ready: it answered in ${(result.ms / 1000).toFixed(1)} s.`;
    } catch (err) {
      result.message = `"${model}" is listed as ready, but did not answer: ${err.message}`;
    }
    return result;
  }

  // One question, one answer, as text. Asked twice at most: a server that
  // was swapped or restarted under the request, or that failed to load
  // something, is given one more try after it has had a moment.
  async function chat({ system, user, temperature = 0.8, maxTokens = 1024, timeout, thinking = false }) {
    if (!configured()) throw new Error(problems()[0]);
    const body = {
      model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
      temperature,
      max_tokens: Math.max(2, Number(maxTokens) || 1024),
      stream: false,
      // How thinking is switched off, in the two ways servers read it (they are equivalents).
      ...(thinking ? {} : { reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } }),
    };
    for (const attempt of [1, 2]) {
      const outcome = await send(body, timeout);
      if (outcome.content !== undefined) return outcome.content;
      const { status, message } = outcome;
      if (attempt === 2 || !(status === 502 || (status === 503 && /failed to load/i.test(message)))) throw new Error(`the AI server answered ${status}${message ? `: ${message.slice(0, 200)}` : ''}`);
      if (status === 503) await sleep(READY_MS);
    }
    return undefined;
  }

  // One pass over the addresses a chat request may live at. Resolves to
  // { content } or to the refusal { status, message }; throws only when the
  // server could not be reached at all.
  async function send(body, timeout) {
    const paths = chatPath ? [chatPath, ...chatPaths.filter((p) => p !== chatPath)] : chatPaths;
    let last = null;
    let missing = true; // nothing but "not here" so far
    for (const [i, pathname] of paths.entries()) {
      const reply = await request(pathname, { method: 'POST', body, timeout: timeout || timeoutMs }).catch((err) => {
        if (i === paths.length - 1) throw err;
        last = err;
        return null;
      });
      if (!reply) continue;
      const { message, code } = refusalOf(reply.data);
      // A model the server does not have is said so, in any of the ways servers say it.
      const noModel = reply.status === 404 && (/model_not_found/.test(code) || /model .*not found/i.test(message) || /Valid models:/i.test(message));
      // "Nothing here" is a bare 404, or one that says only "not found". Anything else is the server answering.
      const notHere = reply.status === 404 && !noModel && (!message || /^(404:?\s*)?not found\.?$/i.test(message));
      if (notHere && i < paths.length - 1) {
        chatPath = null; // this server keeps to another address
        continue;
      }
      if (notHere) break;
      missing = false;
      if (reply.status === 401 || reply.status === 403) throw new Error(KEY_TROUBLE);
      if (noModel) {
        const named = message.match(/Valid models:\s*(.+)$/i);
        throw new Error(`the server has no model called "${body.model}"${named ? `. It has: ${named[1].slice(0, 300)}` : ''}`);
      }
      if (!reply.ok) return { status: reply.status, message };
      const content = reply.data && Array.isArray(reply.data.choices) && reply.data.choices[0] && reply.data.choices[0].message && reply.data.choices[0].message.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('the model sent no text back');
      chatPath = pathname;
      return { content };
    }
    if (missing) throw new Error('that address does not answer the way an AI server does');
    throw last || new Error('the AI server could not be reached');
  }

  // One question answered with JSON. The model is asked twice at most: a
  // second time, more plainly, if the first answer holds no usable JSON.
  async function json(ask) {
    const parsed = jsonFrom(await chat(ask));
    if (parsed !== null) return parsed;
    const repaired = jsonFrom(await chat({ ...ask, temperature: 0.2, user: `${ask.user}\n\nAnswer with JSON only: no words before or after it, and no code fence.` }));
    if (repaired !== null) return repaired;
    throw new Error('the model did not answer with usable JSON');
  }

  return { configured, base, model, hasKey: Boolean(key), models, catalog, check, chat, json };
}

module.exports = { createAi, jsonFrom, normalizeBase };
