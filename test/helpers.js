'use strict';
// Shared by the tests: a throwaway data folder per test, and a persona list
// pointing at the stand-in site.

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ARTICLES, OTHER_SITES } = require('./fixture-server');

// A line of the process list that is Chrome or Edge: the program is the first word, and on macOS it is a path with spaces in it.
const IS_BROWSER = /^(?:\S*\/)?(?:chrome|google-chrome(?:-stable)?|msedge|microsoft-edge(?:-stable)?)(?:\s|$)|\/(?:Google Chrome|Microsoft Edge)\.app\/Contents\/MacOS\/\S+(?:\s|$)/;

// The command lines of every Chrome and Edge process running now, whoever
// started it. Windows is asked through its own process list, the other
// systems through ps. Null when the list could not be read.
function browserCommandLines() {
  try {
    if (process.platform === 'win32') {
      const script = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | Select-Object -ExpandProperty CommandLine";
      return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    }
    return execFileSync('ps', ['-axo', 'args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').map((line) => line.trim()).filter((line) => IS_BROWSER.test(line));
  } catch {
    return null;
  }
}

// A fresh empty folder, removed again when the test ends.
function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 1));
  return file;
}

// One persona whose sites are pages of the stand-in server, spread over
// three of its host names so it reads like a real list. extraUrls lets a
// test add pages that fail on purpose.
function fixtureCatalog(server, extraUrls = []) {
  const [second, third] = OTHER_SITES;
  const urls = [
    server.url('/'),
    ...ARTICLES.slice(0, 4).map(([slug]) => server.url('/' + slug)),
    server.urlOn(second, '/' + ARTICLES[0][0]),
    server.urlOn(second, '/echo'),
    server.urlOn(second, '/' + ARTICLES[4][0]),
    server.urlOn(third, '/' + ARTICLES[1][0]),
    server.urlOn(third, '/' + ARTICLES[2][0]),
    server.urlOn(third, '/' + ARTICLES[3][0]),
    ...extraUrls,
  ];
  return {
    version: 1,
    personas: [
      {
        id: 'fixture-baker',
        name: 'Fixture Baker',
        blurb: 'Reads a small publication about home baking.',
        defaultOn: true,
        sensitive: false,
        pack: 'everyday',
        urls,
        searches: ['sourdough starter guide', 'baking steel vs stone', 'oval banneton batard'],
      },
    ],
  };
}

function shuffle(sequence) {
  const values = [...sequence];
  return () => (values.length ? values.shift() : 0.5);
}

// A stand-in for the user's own model server (Open WebUI's shape, which is
// also OpenAI's): it lists models, answers chat requests with whatever the
// test says, and keeps every request it was sent, headers included, so that a
// test can see exactly what went over the wire.
async function startStandInAi({ models = [{ id: 'stand-in', name: 'Stand-in Model' }], answer = '{}', key = null, refuse = false, status = 200, shape = 'openwebui' } = {}) {
  const requests = [];
  let reply = answer;
  let table = null; // exact paths answered as a router would (see serve)
  // Which addresses each kind of server answers: Open WebUI keeps to both of
  // the usual chat ones, OpenAI-style servers (LM Studio, llama.cpp, vLLM) to
  // the ones under /v1, Ollama to its own list of models and the /v1 chat.
  const modelPaths = { openwebui: ['/api/models', '/v1/models'], openai: ['/v1/models'], ollama: ['/api/tags'], 'webui-only': ['/api/models'] }[shape];
  const chatPaths = { openwebui: ['/api/chat/completions', '/v1/chat/completions'], openai: ['/v1/chat/completions'], ollama: ['/v1/chat/completions'], 'webui-only': ['/api/chat/completions'] }[shape];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        /* recorded as it was */
      }
      const record = { method: req.method, path: req.url, headers: req.headers, body, text };
      requests.push(record);
      const send = (code, value) => {
        if (res.writableEnded) return;
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const shown = Boolean(table && typeof table[req.url] === 'function');
      if (shown) return send(200, table[req.url]({ body }));
      const modeled = modelPaths.map((p) => [p, `${p}?all=1`]).flat().includes(req.url);
      const chatted = chatPaths.includes(req.url);
      if (!modeled && !chatted) return send(404, { detail: 'Not Found' });
      if (key !== null && req.headers.authorization !== `Bearer ${key}`) return send(401, { detail: 'Not authenticated' });
      if (modeled) return send(200, { data: models, models: models.map((m) => ({ name: m.name || m.id, model: m.id })) });
      if (refuse) return send(403, { detail: 'Forbidden' });
      // An answer may be held back by the test: a function that returns a promise is waited for.
      const content = typeof reply === 'function' ? reply(body) : reply;
      const settled = content && typeof content.then === 'function' ? await content : content;
      return send(status, status === 200 ? { choices: [{ message: { role: 'assistant', content: settled } }] } : { detail: settled });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    answerWith: (next) => (reply = next),
    // Answers particular paths exactly as given (a router describing its models, say); chat goes on as before.
    serve: (paths) => (table = paths),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

module.exports = { tmpDir, writeJson, fixtureCatalog, shuffle, startStandInAi, browserCommandLines };
