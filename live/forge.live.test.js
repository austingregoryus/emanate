'use strict';
// Live: a real browser, started the way the app starts it, reading the offline
// stand-in site and the stand-in search pages, with a stand-in model server on
// this machine. The whole of making a persona, end to end: the model writes
// the person, the engines list pages, every page is opened and checked, and
// only what passes is kept. Nothing here touches the real web.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixture, HOST_ARGS, SEARCH_ENGINES, SITE } = require('../test/fixture-server');
const { startStandInAi } = require('../test/helpers');
const { createRuntime } = require('../src/engine/runtime');
const { SYSTEM } = require('../src/engine/forge');

// "many" makes the stand-in engines list a dozen pages of their own for a search.
const SEARCHES = ['sourdough starter feeding schedule many', 'baking steel vs stone many', 'oval banneton batard many', 'how to score sourdough many', 'rye flour starter many', 'dutch oven bread baking many', 'autolyse vs stretch and fold many', 'cold retard dough many'];
const PERSON = { name: 'Fixture Fermenter', blurb: 'Keeps a starter going and reads about bread at night.', searches: SEARCHES };

async function open(t, aiAnswer, { key = 'stand-in-key' } = {}) {
  const server = await startFixture();
  const ai = await startStandInAi({ answer: JSON.stringify(PERSON), key });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-live-forge-'));
  const lines = [];
  const runtime = createRuntime({
    dataDir,
    log: (line) => lines.push(line),
    windowMode: 'minimized',
    extraArgs: HOST_ARGS,
    allowLocal: true,
    searchOverrides: SEARCH_ENGINES.overrides(server.port),
    random: () => 0.1,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 120))),
  });
  ai.answerWith(aiAnswer);
  runtime.settings.patch({ ai: { baseUrl: ai.origin, model: 'stand-in', apiKey: key } });
  t.after(async () => {
    await ai.close();
    await server.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { server, ai, runtime, dataDir, lines };
}

const pathname = (url) => new URL(url).pathname;

test('a persona is made end to end: the model writes the person, the engines list pages, and only pages that load cleanly are kept', { timeout: 300000 }, async (t) => {
  const { server, ai, runtime, dataDir, lines } = await open(t, () => JSON.stringify(PERSON));
  const report = await runtime.forge({ brief: 'bread', count: 1 });
  console.log(
    '    ' +
      lines
        .filter((line) => /forge:/.test(line))
        .map((line) => line.replace(/^\s*forge: /, ''))
        .slice(0, 22)
        .join('\n    '),
  );

  // What went to the model: the rules, the brief, the personas there already are, and nothing about files or addresses.
  const posted = ai.requests.filter((r) => r.path === '/v1/chat/completions');
  assert.equal(posted.length, 1, 'the model was asked once');
  const body = posted[0].body;
  assert.equal(body.model, 'stand-in');
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[0].content, SYSTEM);
  assert.match(body.messages[1].content, /The brief: "bread"\./);
  assert.match(body.messages[1].content, /- Sourdough Baker: /);
  assert.ok(body.max_tokens >= 2, 'the answer is limited');
  assert.equal(body.reasoning_effort, 'none', 'and it is not left thinking first');
  assert.equal(body.stream, false);
  assert.equal(posted[0].headers.authorization, 'Bearer stand-in-key', 'a key that was given is sent as a header');

  // What came back: a persona, off, made only of pages that were opened and could be read.
  assert.equal(report.created.length, 1, JSON.stringify({ skipped: report.skipped, dropped: report.dropped }));
  const made = report.created[0];
  assert.equal(made.name, 'Fixture Fermenter');
  assert.ok(made.sites.length >= 8 && made.sites.length <= 14, `${made.sites.length} sites`);
  assert.equal(report.opened, made.sites.length + made.droppedSites);
  const hosts = made.sites.map((u) => new URL(u).hostname);
  assert.ok(new Set(hosts).size >= 4, 'pages of its own on several sites');
  assert.ok(made.sites.every((u) => String(server.port) === new URL(u).port), 'every one is a page of the stand-in');
  for (const url of made.sites) assert.ok(server.requests.some((r) => r.path === pathname(url) && r.headers.host === new URL(url).host), `${url} was opened`);
  assert.equal(server.requests.filter((r) => r.path === '/aclick').length, 0, 'the advertisement on the results page was never touched');
  assert.equal(server.requests.filter((r) => r.path === '/cart' || r.path === '/checkout').length, 0);

  const listed = runtime.store.list().find((p) => p.custom);
  assert.equal(listed.id, 'fixture-fermenter');
  assert.equal(listed.enabled, false, 'it starts switched off');
  assert.equal(listed.pack, 'everyday');
  assert.deepEqual(listed.searches, SEARCHES);
  assert.equal(listed.made.model, 'stand-in');
  assert.equal(listed.made.brief, 'bread');
  assert.deepEqual(runtime.store.all().length, 33, 'beside the written ones');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'personas.json'), 'utf8')).custom.length, 1, 'and saved');
  assert.equal(runtime.isBusy(), false);

  // The effect check knows what it is interested in, and it goes away with its profile when removed.
  const interest = runtime.probeConfig().interests['fixture-fermenter'];
  assert.ok(interest.keywords.includes('sourdough'), interest.keywords.join(' '));
  fs.mkdirSync(path.join(dataDir, 'profiles', 'fixture-fermenter'), { recursive: true });
  runtime.removePersona('fixture-fermenter');
  assert.equal(runtime.store.get('fixture-fermenter'), null);
  assert.equal(fs.existsSync(path.join(dataDir, 'profiles', 'fixture-fermenter')), false);
  assert.equal(fs.readdirSync(path.join(os.tmpdir())).filter((name) => name.startsWith('emanate-forge-')).length, 0, 'the throwaway profile used to look for sites was taken away');
});

test('a persona whose searches lead to nothing readable is not made, and nothing of it is kept', { timeout: 180000 }, async (t) => {
  const { runtime } = await open(t, () => JSON.stringify({ name: 'Fixture Nobody', blurb: 'Reads about a topic the stand-in engines have nothing on.', searches: ['obscure topic one', 'obscure topic two', 'obscure topic three', 'obscure topic four', 'obscure topic five', 'obscure topic six', 'obscure topic seven', 'obscure topic eight'] }));
  const report = await runtime.forge({ count: 1 });
  assert.deepEqual(report.created, []);
  assert.match(report.skipped[0].reason, /only 0 of 8 sites passed the check \(0 opened, 0 did not\)/);
  assert.equal(runtime.store.list().filter((p) => p.custom).length, 0);
  assert.equal(runtime.isBusy(), false);
});
