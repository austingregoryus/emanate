'use strict';
// Live: the real app window, with a stand-in model server on this machine. What
// the window is told about the AI server (never the key), what it can ask of
// it, and what it is refused. No browser is opened and nothing touches the
// web: the only answers the model gives are ones the rules turn down.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electron = require('electron');
const { Tab, sleep } = require('../src/engine/cdp');
const { freePort } = require('../src/engine/browser');
const { startStandInAi } = require('../test/helpers');

const ROOT = path.join(__dirname, '..');
const EXE = typeof electron === 'string' ? electron : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const until = async (what, ms, probe) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await probe();
      if (last) return last;
    } catch {
      /* not there yet */
    }
    await sleep(250);
  }
  throw new Error(`gave up waiting for ${what} (${JSON.stringify(last)})`);
};
const SEARCHES = ['how to inspect a brood frame', 'best veil for beginner beekeepers', 'treating a hive for varroa', 'when to harvest honey', 'winter feeding for bees', 'splitting a hive in spring', 'bee friendly border plants', 'smoker fuel options'];

test('the window sets up an AI server without ever being shown its key, checks it, and is refused what the rules refuse', { timeout: 240000, skip: !fs.existsSync(EXE) && 'Electron is not in place; run: npm run setup-electron' }, async (t) => {
  const ai = await startStandInAi({ answer: JSON.stringify({ name: 'Beekeeper', blurb: 'Keeps two hives.', searches: SEARCHES }) });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-app-ai-'));
  const port = await freePort();
  const app = spawn(EXE, [ROOT, `--remote-debugging-port=${port}`], { cwd: ROOT, env: { ...process.env, EMANATE_DATA_DIR: dataDir }, stdio: 'ignore' });
  app.on('error', () => {});
  let tab = null;
  const problems = [];
  t.after(async () => {
    tab && tab.close();
    if (app.exitCode === null) app.kill();
    await sleep(500);
    await ai.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const target = await until('the window', 40000, async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page' && /index\.html/.test(x.url)));
  tab = await Tab.connect(target.webSocketDebuggerUrl, { port, targetId: target.id });
  tab.connection.on('Runtime.exceptionThrown', (p) => problems.push(p.exceptionDetails && (p.exceptionDetails.exception || {}).description));
  tab.connection.on('Log.entryAdded', (p) => problems.push(`${p.entry.level}: ${p.entry.text}`));
  await tab.connection.send('Runtime.enable');
  await tab.connection.send('Log.enable');
  await until('the page to draw itself', 20000, async () => tab.evaluate(() => Boolean(window.emanate && document.querySelector('.hero'))));

  // Fresh: no AI server, and the window says so rather than hiding it.
  const first = await tab.evaluate(() => window.emanate.state());
  assert.deepEqual(first.settings.ai, { baseUrl: '', apiKey: '', hasKey: false, model: '', freshSearches: false });
  assert.equal(first.forge, null);
  assert.equal(first.forgeRunning, false);
  await tab.evaluate(() => (location.hash = '#/personas'));
  await until('the forge card', 8000, async () => tab.evaluate(() => Boolean(document.querySelector('.forge'))));
  const card = await tab.evaluate(() => ({ text: document.querySelector('.forge').textContent, disabled: document.querySelector('.forge-form button').disabled }));
  assert.match(card.text, /No AI server is set up yet/);
  assert.equal(card.disabled, true, 'nothing can be written until there is one');
  assert.equal(await tab.evaluate(() => document.querySelector('[data-action="forge"], form.forge-form input').disabled), true);

  // The address, a key and a model go in through the page's own fields. The key is saved, and never comes back out.
  const read = () => tab.evaluate(() => window.emanate.state());
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).ai;
  const type = async (field, value) => {
    await tab.evaluate(
      ([name, text]) => {
        const el = document.querySelector(`input[data-setting="ai.${name}"]`);
        el.value = text;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      },
      [field, value],
    );
  };
  await tab.evaluate(() => (location.hash = '#/settings'));
  await until('the AI card', 8000, async () => tab.evaluate(() => Boolean(document.querySelector('input[data-setting="ai.baseUrl"]'))));
  await type('baseUrl', ai.origin);
  await until('the address saved', 10000, async () => (await read()).settings.ai.baseUrl === ai.origin);
  await type('apiKey', 'window-secret');
  await until('the key saved', 10000, async () => (await read()).settings.ai.hasKey === true);
  await type('model', 'stand-in');
  await until('the model saved', 10000, async () => (await read()).settings.ai.model === 'stand-in');
  assert.equal(onDisk().apiKey, 'window-secret', 'it is on disk, where the app keeps its settings');
  assert.equal((await read()).settings.ai.apiKey, '', 'and not in what the window is shown');
  const shown = await tab.evaluate(() => ({ key: document.querySelector('input[data-setting="ai.apiKey"]').value, placeholder: document.querySelector('input[data-setting="ai.apiKey"]').placeholder, note: document.querySelector('[data-action="ai-check"]').closest('label').querySelector('small').textContent }));
  assert.equal(shown.key, '', 'the key field is empty: there is nothing to show');
  assert.match(shown.placeholder, /a key is saved/);
  assert.match(shown.note, /never loads anything/);

  // Leaving the key field empty keeps the one there is; a new one replaces it; forgetting it is a button.
  await type('apiKey', '');
  await sleep(1500); // (the change is on its way; nothing observable flips when a key is kept)
  assert.equal(onDisk().apiKey, 'window-secret', 'an empty field means "keep it"');
  await type('apiKey', 'a-new-one');
  await until('the new key saved', 10000, async () => onDisk().apiKey === 'a-new-one');
  await tab.evaluate(() => document.querySelector('[data-action="ai-clear-key"]').click());
  await until('the key forgotten', 10000, async () => onDisk().apiKey === '');
  assert.equal((await read()).settings.ai.hasKey, false);
  await type('apiKey', 'a-new-one');
  await until('the key back', 10000, async () => onDisk().apiKey === 'a-new-one');
  // Nothing the page invents becomes a setting.
  await tab.evaluate(() => window.emanate.settings({ ai: { apiKey: 'a-new-one', hasKey: 'anything' } }));
  assert.equal('hasKey' in onDisk(), false);
  assert.equal(onDisk().apiKey, 'a-new-one');

  // A check asks the server what it has, and the model named one small question; the key goes as a header.
  const checked = await tab.evaluate(() => window.emanate.checkAi());
  assert.equal(checked.ok, true, checked.message);
  assert.equal(checked.state, 'loaded');
  assert.deepEqual(checked.models.map((m) => m.id), ['stand-in']);
  assert.equal(ai.requests.at(-1).headers.authorization, 'Bearer a-new-one');
  assert.equal(ai.requests.at(-1).body.max_tokens >= 2, true);

  // The Settings page lists what is ready when Check is pressed, and marks the model in use.
  await tab.evaluate(() => document.querySelector('[data-action="ai-check"]').click());
  await until('the models listed', 15000, async () => tab.evaluate(() => document.querySelectorAll('.models .tag').length > 0));
  const chips = await tab.evaluate(() => Array.from(document.querySelectorAll('.models .tag')).map((el) => [el.textContent, el.classList.contains('chosen'), el.dataset.model]));
  assert.deepEqual(chips, [['Stand-in Model', true, 'stand-in']]);
  assert.ok(!(await tab.evaluate(() => document.body.textContent)).includes('a-new-one'), 'the key is nowhere in the page');
  await tab.evaluate(() => window.emanate.settings({ ai: { clearKey: true } }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).ai.apiKey, '');

  // Writing personas: an answer about something intimate is turned down, three times, and nothing is made.
  ai.answerWith(() => JSON.stringify({ name: 'Cancer Survivor', blurb: 'Reads about recovery.', searches: SEARCHES }));
  await tab.evaluate(() => (location.hash = '#/personas'));
  const started = await tab.evaluate(() => window.emanate.forge({ brief: 'x', count: 1, pack: 'everyday' }));
  assert.deepEqual(started, { running: true });
  const done = await until('the forge to finish', 60000, async () => {
    const s = await tab.evaluate(() => window.emanate.state());
    return s.forgeRunning ? false : s;
  });
  assert.equal(done.forgeRunning, false);
  assert.equal(done.forge.created.length, 0);
  assert.equal(done.forge.asked, 3, 'asked three times at most');
  assert.match(done.forge.dropped.at(-1).reason, /about something intimate \(health\)/);
  assert.equal(done.personas.length, 32, 'nothing was added');
  assert.ok(done.log.some((line) => /forge: Cancer Survivor was not used: about something intimate/.test(line)), done.log.slice(-6).join(' | '));
  // (Two checks were made, one from the page's own button, each asking the model one small question.)
  assert.equal(ai.requests.filter((r) => r.path === '/v1/chat/completions').length, 5, 'three for the persona, one for each check');
  await until('the result in the card', 8000, async () => tab.evaluate(() => /Cancer Survivor: not used, about something intimate/.test((document.querySelector('.forge-result') || {}).textContent || '')));

  // While one is being written, a second request is refused; Stop ends it once the model has answered.
  let release = null;
  ai.answerWith(() => new Promise((resolve) => (release = () => resolve(JSON.stringify({ name: 'Cancer Survivor', blurb: 'Reads about recovery.', searches: SEARCHES })))));
  const soFar = ai.requests.length;
  await tab.evaluate(() => window.emanate.forge({ brief: 'y', count: 1 }));
  await until('the model asked', 10000, async () => ai.requests.length > soFar);
  const twice = await tab.evaluate(() => window.emanate.forge({ count: 1 }).then(() => 'started', (err) => String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  assert.equal(twice, 'personas are already being made');
  assert.equal((await tab.evaluate(() => window.emanate.state())).forgeRunning, true);
  await tab.evaluate(() => window.emanate.stop());
  release();
  const stopped = await until('the forge to stop', 30000, async () => {
    const s = await tab.evaluate(() => window.emanate.state());
    return s.forgeRunning ? false : s;
  });
  assert.equal(stopped.forge.stoppedEarly, true);
  assert.equal(stopped.forge.created.length, 0);

  // One of Emanate's own personas cannot be removed.
  const refused = await tab.evaluate(() => window.emanate.site('knitter', 'remove-persona').then(() => 'removed', (err) => String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  assert.match(refused, /is one of Emanate's own personas and cannot be removed/);
  assert.equal((await tab.evaluate(() => window.emanate.state())).personas.length, 32);

  // The window's own page never talked to the AI server: only the app did.
  const asked = [...tab.requests.values()].map((r) => r.url());
  assert.deepEqual(asked.filter((u) => u.startsWith(ai.origin)), []);
  assert.deepEqual(
    asked.filter((u) => !u.startsWith('data:')).filter((u) => !/^file:\/\/\/.*\/src\/ui\/[^?#]+$/.test(u.replace(/\\/g, '/'))),
    [],
    'the window asked for something that is not its own',
  );
  assert.ok(!problems.length, `the window reported problems: ${problems.join(' | ')}`);

  await tab.evaluate(() => window.emanate.quit()).catch(() => {});
  await until('the app to close', 20000, async () => (app.exitCode !== null ? true : false));
});

const ELECTRON_MISSING = !fs.existsSync(EXE) && 'Electron is not in place; run: npm run setup-electron';

test('the window writes fresh searches for the personas that are on, shows them on each card, takes them away, and keeps the automatic top-up off until asked', { timeout: 240000, skip: ELECTRON_MISSING }, async (t) => {
  const ai = await startStandInAi({ answer: '{}' });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-app-fresh-'));
  const port = await freePort();
  const app = spawn(EXE, [ROOT, `--remote-debugging-port=${port}`], { cwd: ROOT, env: { ...process.env, EMANATE_DATA_DIR: dataDir }, stdio: 'ignore' });
  app.on('error', () => {});
  let tab = null;
  const problems = [];
  t.after(async () => {
    tab && tab.close();
    if (app.exitCode === null) app.kill();
    await sleep(500);
    await ai.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const target = await until('the window', 40000, async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page' && /index\.html/.test(x.url)));
  tab = await Tab.connect(target.webSocketDebuggerUrl, { port, targetId: target.id });
  tab.connection.on('Runtime.exceptionThrown', (p) => problems.push(p.exceptionDetails && (p.exceptionDetails.exception || {}).description));
  tab.connection.on('Log.entryAdded', (p) => problems.push(`${p.entry.level}: ${p.entry.text}`));
  await tab.connection.send('Runtime.enable');
  await tab.connection.send('Log.enable');
  await until('the page to draw itself', 20000, async () => tab.evaluate(() => Boolean(window.emanate && document.querySelector('.hero'))));
  const read = () => tab.evaluate(() => window.emanate.state());
  const chats = () => ai.requests.filter((r) => r.path === '/v1/chat/completions').length;
  const stockFile = path.join(dataDir, 'fresh-searches.json');
  const BAKER = 'sourdough-baker';
  const card = () => tab.evaluate((id) => (document.querySelector(`.persona:has(details.sites[data-id="${id}"])`) || {}).textContent || '', BAKER);
  const freshCard = () => tab.evaluate(() => (document.querySelector('form.fresh-form') || { closest: () => ({ textContent: '' }) }).closest('.forge').textContent);

  // Fresh: nothing is waiting for anyone, the switch is off, and nothing can be written without a server.
  const first = await read();
  assert.deepEqual(first.fresh, {});
  assert.equal(first.freshRunning, false);
  assert.equal(first.freshResult, null);
  assert.equal(first.settings.ai.freshSearches, false);
  await tab.evaluate(() => (location.hash = '#/personas'));
  await until('the fresh card', 8000, async () => tab.evaluate(() => Boolean(document.querySelector('form.fresh-form'))));
  assert.equal(await tab.evaluate(() => document.querySelector('form.fresh-form button').disabled), true);
  assert.match(await freshCard(), /No AI server is set up yet/);

  // With a server, typed into the page's own fields as a user would: written
  // for the personas that are on, one request at a time, and only what passes the rules is kept.
  await tab.evaluate(() => (location.hash = '#/settings'));
  await until('the AI card', 8000, async () => tab.evaluate(() => Boolean(document.querySelector('input[data-setting="ai.baseUrl"]'))));
  const type = (field, value) =>
    tab.evaluate(
      ([name, text]) => {
        const el = document.querySelector(`input[data-setting="ai.${name}"]`);
        el.value = text;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      },
      [field, value],
    );
  await type('baseUrl', ai.origin);
  await until('the address saved', 10000, async () => (await read()).settings.ai.baseUrl === ai.origin);
  await type('model', 'stand-in');
  await until('the model saved', 10000, async () => (await read()).settings.ai.model === 'stand-in');
  await tab.evaluate(() => (location.hash = '#/personas'));
  await until('the button enabled', 8000, async () => tab.evaluate(() => document.querySelector('form.fresh-form button').disabled === false));
  assert.equal(/No AI server is set up yet/.test(await freshCard()), false);
  const on = (await read()).personas.filter((p) => p.enabled);
  assert.equal(on.length, 6);
  const three = (w) => [`is ${w} worth it for a complete beginner`, `common mistakes with ${w} and how to avoid them`, `${w} clubs and meets near me this summer`];
  ai.answerWith((body) => JSON.stringify({ searches: [...three(/The person: "([^"]+)"/.exec(body.messages[1].content)[1].split(' ')[0].toLowerCase()), 'an anxiety relief technique'] }));
  await tab.evaluate(() => document.querySelector('form.fresh-form button').click());
  const done = await until('the writing to finish', 60000, async () => {
    const s = await read();
    return s.freshRunning || !s.freshResult ? false : s;
  });
  assert.deepEqual(done.freshResult.written.map((w) => [w.id, w.added, w.stock]), on.map((p) => [p.id, 3, 3]));
  assert.equal(done.freshResult.full.length + done.freshResult.failed.length, 0);
  assert.equal(chats(), on.length, 'one request for each persona that is on, and none for the rest');
  assert.deepEqual(Object.keys(done.fresh).sort(), on.map((p) => p.id).sort());
  assert.equal(JSON.parse(fs.readFileSync(stockFile, 'utf8')).personas[BAKER].fresh.length, 3, 'kept in the data folder');
  assert.match(await freshCard(), /Wrote 18 for Sourdough Baker, Backyard Gardener, Road Cyclist, Home Coffee Enthusiast, Houseplant Parent, Budget Traveler\./);

  // Shown on the card: how many are waiting, and which, once its list is opened.
  assert.match(await card(), /3 fresh in stock/);
  assert.equal((await read()).fresh['pc-builder'], undefined, 'a persona that is off was not written for');
  await tab.evaluate((id) => {
    const d = document.querySelector(`details.sites[data-id="${id}"]`);
    d.open = true;
    d.dispatchEvent(new Event('toggle'));
  }, BAKER);
  await until('the fresh searches listed', 8000, async () => tab.evaluate((id) => document.querySelectorAll(`details.sites[data-id="${id}"] .tag.sage`).length === 3, BAKER));
  for (const q of three('sourdough')) assert.ok((await card()).includes(q), q);

  // Taken away: not waiting any more, remembered so that none is written again.
  await tab.evaluate((id) => document.querySelector(`[data-action="fresh-clear"][data-id="${id}"]`).click(), BAKER);
  await until('taken away', 10000, async () => ((await read()).fresh[BAKER] || {}).fresh.length === 0);
  assert.equal(/fresh in stock/.test(await card()), false);
  assert.equal(JSON.parse(fs.readFileSync(stockFile, 'utf8')).personas[BAKER].used.length, 3);
  assert.equal((await read()).fresh['backyard-gardener'].fresh.length, 3, 'the others are untouched');

  // A second press tops everyone up towards twelve: each is asked for nine more, and a model that only repeats what is there adds nothing.
  ai.answerWith((body) => JSON.stringify({ searches: [...three(/The person: "([^"]+)"/.exec(body.messages[1].content)[1].split(' ')[0].toLowerCase()), 'an anxiety relief technique'] }));
  await tab.evaluate(() => document.querySelector('form.fresh-form button').click());
  const again = await until('the second writing to finish', 60000, async () => {
    const s = await read();
    return s.freshRunning || !s.freshResult || s.freshResult === done.freshResult ? false : s;
  });
  assert.equal(again.freshResult.full.length, 0);
  assert.deepEqual(again.freshResult.written.map((w) => [w.id, w.added, w.stock]), on.map((p) => [p.id, 0, p.id === BAKER ? 0 : 3]));
  assert.equal(chats(), on.length * 2);
  for (const text of ai.requests.filter((r) => r.path === '/v1/chat/completions').slice(-on.length).map((r) => r.body.messages[1].content)) {
    if (/The person: "Sourdough Baker"/.test(text)) assert.match(text, /Typed recently\. Write none of these again[\s\S]*- is sourdough worth it for a complete beginner[\s\S]*Write 12 new searches/, 'the cleared one is asked for a full dozen, and told what not to write again');
    else assert.match(text, /Write 9 new searches/, 'the others for the nine they are short of');
  }
  assert.match(await freshCard(), /Nothing new for Sourdough Baker, Backyard Gardener, Road Cyclist, Home Coffee Enthusiast, Houseplant Parent, Budget Traveler: the model repeated what was there\./);

  // The switch for writing more by itself before a session is off until the user turns it on, and turning it asks nothing.
  await tab.evaluate(() => (location.hash = '#/settings'));
  await until('the switch', 8000, async () => tab.evaluate(() => Boolean(document.querySelector('input[data-setting="ai.freshSearches"]'))));
  assert.equal(await tab.evaluate(() => document.querySelector('input[data-setting="ai.freshSearches"]').checked), false);
  await tab.evaluate(() => document.querySelector('input[data-setting="ai.freshSearches"]').click());
  await until('the switch on', 10000, async () => JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).ai.freshSearches === true);
  await tab.evaluate(() => document.querySelector('input[data-setting="ai.freshSearches"]').click());
  await until('the switch off again', 10000, async () => JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).ai.freshSearches === false);
  assert.equal(chats(), on.length * 2, "no request came of it");

  // The window's own page never talked to the AI server: only the app did.
  const asked = [...tab.requests.values()].map((r) => r.url());
  assert.deepEqual(asked.filter((u) => u.startsWith(ai.origin)), []);
  assert.ok(!problems.length, `the window reported problems: ${problems.join(' | ')}`);

  await tab.evaluate(() => window.emanate.quit()).catch(() => {});
  await until('the app to close', 20000, async () => (app.exitCode !== null ? true : false));
});
