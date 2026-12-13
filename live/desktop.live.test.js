'use strict';
// Live: the real app, started the way it starts, driven through its own
// window. It checks that the window is really cut off (the page made only
// local requests), that the app's own page can ask it for things and they
// happen, and that a session run from the window runs the same engine the
// command line runs. The one session here is a real one: it opens a real
// browser and reads real sites, briefly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const electron = require('electron');
const { Tab, sleep } = require('../src/engine/cdp');
const { freePort } = require('../src/engine/browser');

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

// Browsers started for profiles in this test's data folder, and no others.
function browsersLeftAt(dataDir) {
  const script = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${dataDir.replace(/'/g, "''")}*' } | Measure-Object | Select-Object -ExpandProperty Count`;
  try {
    return Number(execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()) || 0;
  } catch {
    return -1;
  }
}

test('the app opens, listens only to its own page, and runs a session from the window', { timeout: 480000, skip: !fs.existsSync(EXE) && 'Electron is not in place; run: npm run setup-electron' }, async () => {
  assert.ok(fs.existsSync(EXE), `Electron is not in place (${EXE}); run: npm run setup-electron`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-app-'));
  const port = await freePort();
  const app = spawn(EXE, [ROOT, `--remote-debugging-port=${port}`], { cwd: ROOT, env: { ...process.env, EMANATE_DATA_DIR: dataDir }, stdio: 'ignore' });
  app.on('error', () => {});
  let tab = null;
  const problems = [];
  try {
    const target = await until('the window', 40000, async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url)));
    tab = await Tab.connect(target.webSocketDebuggerUrl, { port, targetId: target.id });
    // Anything the page reports about itself.
    tab.connection.on('Runtime.exceptionThrown', (p) => problems.push(p.exceptionDetails && (p.exceptionDetails.exception || {}).description));
    tab.connection.on('Log.entryAdded', (p) => problems.push(`${p.entry.level}: ${p.entry.text}`));
    await tab.connection.send('Runtime.enable');
    await tab.connection.send('Log.enable');
    await until('the page to draw itself', 20000, async () => (await tab.evaluate(() => Boolean(window.emanate && document.querySelectorAll('.nav-item').length === 7 && document.querySelector('.hero'))) ? true : false));

    // Fresh, the app does nothing on its own.
    const first = await tab.evaluate(() => window.emanate.state());
    assert.equal(first.settings.background.enabled, false);
    assert.equal(first.scheduler.state, 'off');
    assert.equal(first.personas.length, 32);
    assert.equal(first.log.some((line) => /Background mode is off/.test(line)), true);
    assert.match(await tab.evaluate(() => document.querySelector('.hero h2').textContent), /Background mode is off/);

    // A setting out of range is pulled back, an unknown one dropped, a good one kept.
    const changed = await tab.evaluate(() => window.emanate.settings({ background: { idleMinutes: 9 }, search: { arrivalFraction: 5 }, bogus: { x: 1 } }));
    assert.equal(changed.settings.background.idleMinutes, 9);
    assert.deepEqual(changed.problems.map((p) => p.key), ['search.arrivalFraction']);
    assert.equal('bogus' in changed.settings, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).background.idleMinutes, 9, 'saved where it was said to be');

    // The switch in the window's own page turns background mode on, and off again.
    await tab.evaluate(() => document.querySelector('#switch-card .switch').click());
    await until('background mode on', 8000, async () => (await tab.evaluate(() => window.emanate.state())).settings.background.enabled);
    const on = await tab.evaluate(() => window.emanate.state());
    assert.ok(['waiting', 'scheduled'].includes(on.scheduler.state), on.scheduler.state);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).background.enabled, true);
    await tab.evaluate(() => document.querySelector('#switch-card .switch').click());
    await until('background mode off again', 8000, async () => (await tab.evaluate(() => window.emanate.state())).scheduler.state === 'off');

    // Personas switch from the window.
    const listed = await tab.evaluate(() => window.emanate.persona('knitter', true));
    assert.equal(listed.find((p) => p.id === 'knitter').enabled, true);
    await tab.evaluate(() => window.emanate.persona('knitter', false));

    // One short real session, asked for from the window.
    await tab.evaluate(() => window.emanate.settings({ session: { minLandings: 2, maxLandings: 2, minDwellSeconds: 1, maxDwellSeconds: 2, minGapSeconds: 1, maxGapSeconds: 2, maxHops: 1 }, search: { enabled: true, arrivalFraction: 1 } }));
    const started = await tab.evaluate(() => window.emanate.run('sourdough-baker'));
    assert.equal(started.state, 'running');
    assert.equal(started.running.reason, 'manual');
    await until('the hero to show the session', 5000, async () => /Reading as Sourdough Baker/.test(await tab.evaluate(() => document.querySelector('.hero h2').textContent)) ? true : false);
    const done = await until('the session to finish', 240000, async () => {
      const s = await tab.evaluate(() => window.emanate.state());
      return s.scheduler.state === 'running' ? false : s;
    });
    assert.equal(done.stats.totals.sessions, 1, JSON.stringify(done.stats.totals));
    assert.ok(done.stats.totals.pages >= 1, JSON.stringify(done.stats.totals));
    assert.equal(done.scheduler.lastOutcome.ok, true, JSON.stringify(done.scheduler.lastOutcome));
    const lines = fs.readFileSync(path.join(dataDir, 'activity.jsonl'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 1, 'one session in the log');
    const report = JSON.parse(lines[0]);
    assert.equal(report.personaId, 'sourdough-baker');
    // It is a session asked for by hand, with the computer in use, and it runs whole.
    // (Every such session used to be wound down after its first page: "the computer is in use".)
    assert.equal(report.stoppedEarly, false, `the session was wound down: ${JSON.stringify(report.visits.map((v) => [v.url, v.ok, v.reason]))}`);
    assert.equal(report.visits.length, 2, 'it went to both pages it was asked for');
    console.log('    the session, as logged: ' + report.visits.map((v) => `${new URL(v.url).hostname.replace(/^www\./, '')}: ${v.ok ? `${1 + v.hops.length} page(s)${v.via === 'search' ? ` via ${v.engine}` : ''}, ${v.trackers.connected.length} ad services` : v.reason}`).join(' | '));
    assert.ok(fs.existsSync(path.join(dataDir, 'profiles', 'sourdough-baker')), 'the persona got a profile folder of its own');

    // Everything the window's page ever asked for was one of its own files.
    const asked = [...tab.requests.values()].map((r) => r.url()).filter((u) => !u.startsWith('data:'));
    const outside = asked.filter((u) => !/^file:\/\/\/.*\/src\/ui\/[^?#]+$/.test(u.replace(/\\/g, '/')));
    assert.deepEqual(outside, [], 'the window asked for something that is not its own');
    // ...and what it did load is in place: the style sheet, and the type face that ships with the app.
    const loaded = await tab.evaluate(() => ({ sheets: document.styleSheets.length, rules: Array.from(document.styleSheets[0] ? document.styleSheets[0].cssRules : []).some((r) => r.cssText.includes('Public Sans')), font: document.fonts.check('14px "Public Sans"') }));
    assert.ok(loaded.sheets >= 1 && loaded.rules, `the style sheet: ${JSON.stringify(loaded)}`);
    assert.equal(loaded.font, true, 'the bundled type face is in use');
    assert.ok(!problems.length, `the window reported problems: ${problems.join(' | ')}`);

    // Quitting from the window closes the app and leaves no browser behind.
    // (The answer never arrives: the window that would answer is the thing being closed.)
    await tab.evaluate(() => window.emanate.quit()).catch(() => {});
    await until('the app to close', 20000, async () => (app.exitCode !== null ? true : false));
    assert.equal(await browsersLeftAt(dataDir), 0, 'a browser was left running');
  } finally {
    tab && tab.close();
    if (app.exitCode === null) app.kill();
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
