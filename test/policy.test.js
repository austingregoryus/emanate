'use strict';
// Promises the app makes about itself, checked against its own code so they
// cannot quietly stop being true: the window is cut off from the computer and
// from the network, only the app's own page may ask it for anything, the
// browser a session starts is not disguised, and nothing browses before the
// user says so.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isAppSender } = require('../src/desktop/trust');
const { launchSwitches } = require('../src/engine/browser');
const { DEFAULTS } = require('../src/engine/settings');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const list = (dir) => {
  // Every file under `dir`, named relative to the project, whatever Node's readdir feels like returning.
  const found = [];
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(ROOT, relative), { withFileTypes: true })) {
      const next = path.join(relative, entry.name);
      if (entry.isDirectory()) walk(next);
      else if (/\.(html|css|js)$/.test(entry.name)) found.push(next.split(path.sep).join('/'));
    }
  };
  walk(dir);
  return found;
};

const APP_PAGE = 'file:///C:/Users/someone/AppData/Roaming/Emanate/resources/app.asar/src/ui/index.html';

test('only the app\'s own page, in the app\'s own window, may ask the app for anything', () => {
  const expected = { webContentsId: 7, indexUrl: APP_PAGE };
  const eventFrom = (webContentsId, url, parent) => ({ sender: { id: webContentsId }, senderFrame: { url, parent: parent === undefined ? null : parent } });
  assert.equal(isAppSender(eventFrom(7, APP_PAGE), expected), true);
  assert.equal(isAppSender(eventFrom(7, `${APP_PAGE}#/personas`), expected), true);
  assert.equal(isAppSender(eventFrom(7, `${APP_PAGE}?tab=2`), expected), true);
  // Another window, a frame inside the page, a page that merely starts with the same text, a page from elsewhere.
  assert.equal(isAppSender(eventFrom(8, APP_PAGE), expected), false, 'another web contents');
  assert.equal(isAppSender(eventFrom(7, 'https://example.org/', null), expected), false, 'a page from the web');
  assert.equal(isAppSender(eventFrom(7, 'about:blank', null), expected), false, 'about:blank');
  assert.equal(isAppSender(eventFrom(7, 'file:///C:/Users/someone/Downloads/index.html', null), expected), false, 'a file with the same name somewhere else');
  assert.equal(isAppSender(eventFrom(7, `${APP_PAGE}-elsewhere/x.html`, null), expected), false, 'a path that merely starts the same way');
  assert.equal(isAppSender(eventFrom(7, APP_PAGE, {}), expected), false, 'a frame inside the page');
  assert.equal(isAppSender(eventFrom(7, APP_PAGE.replace('emanate', 'Emanate')), { webContentsId: 7, indexUrl: APP_PAGE }), true, 'the address is compared as given');
  assert.equal(isAppSender(eventFrom(7, undefined, null), expected), false, 'no address');
  assert.equal(isAppSender(eventFrom(7, APP_PAGE), null), false, 'no window open yet');
  assert.equal(isAppSender(null, expected), false);
});

test('the bridge hands the page a fixed, small set of functions and nothing else', () => {
  const preload = read('src/desktop/preload.js');
  const exposed = [...preload.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]).sort();
  assert.deepEqual(exposed, ['checkAi', 'forge', 'onLog', 'onState', 'openDataFolder', 'persona', 'quit', 'resetAll', 'run', 'runEffectProbe', 'runPriceCheck', 'settings', 'site', 'state', 'stop', 'writeSearches'].sort());
  assert.match(preload, /exposeInMainWorld\('emanate', Object\.freeze\(\{/);
  for (const forbidden of ['sendSync', 'ipcRenderer.send', 'require(\'node:', 'process.', 'exposeInMainWorld(\'require', 'contextBridge.executeInMainWorld']) assert.ok(!preload.includes(forbidden), forbidden);
  // Every channel the page can reach is one the app answers.
  const channels = [...preload.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]);
  const main = read('src/desktop/main.js');
  for (const channel of channels) assert.ok(new RegExp(`^\\s{4}(?:'${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'|${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}):`, 'm').test(main), `no handler for ${channel}`);
  // Nothing goes from the app to the page except state and log lines.
  // (preload.js listens through one helper, used for exactly these two.)
  assert.match(preload, /function channel\(name\) \{[\s\S]*?ipcRenderer\.on\(name, handler\)/);
  assert.deepEqual([...preload.matchAll(/channel\('([^']+)'\)/g)].map((m) => m[1]).sort(), ['log', 'state']);
  for (const event of preload.matchAll(/ipcRenderer\.on\(([^,)]+),/g)) assert.equal(event[1], 'name', 'listens only through the helper');
});

test('the window and the command line choose the next persona through the one shared chooser, and keep no table of their own', () => {
  // The window once kept one, and compared a time with the text it was written as: it never moved on, and after one round every scheduled session fell to the same persona.
  for (const file of ['src/desktop/main.js', 'src/engine/cli.js']) {
    const text = read(file);
    assert.match(text, /personaChooser\(\{/, `${file} builds its chooser with personaChooser`);
    assert.doesNotMatch(text, /lastRunAt|choosePersona\(\{ personas/, `${file} decides on no basis of its own`);
  }
});

test('the window and the command line both schedule the effect check through the one shared set of limits', () => {
  // The limits were once written out in each place, under a name the scheduler does not read, so the check was never held to twice a day.
  for (const file of ['src/desktop/main.js', 'src/engine/cli.js']) {
    const text = read(file);
    assert.match(text, /settings: \(\) => probeSchedule\(runtime\.settings\.get\(\)\)/, `${file} schedules the effect check with probeSchedule`);
    // The six-hour spacing is kept from that moment: a scheduler not told it would space nothing.
    assert.match(text, /lastRunStartedAt: \(\) => runtime\.probeLastStartedAt\(\)/, `${file} tells the scheduler when the last run began`);
    assert.ok(!/dailyBudget:/.test(text), `${file} sets no limit of its own`);
  }
});

test('the window is isolated: no Node, sandboxed, no new windows, no permissions, a strict content policy', () => {
  const main = read('src/desktop/main.js');
  for (const line of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webviewTag: false']) assert.ok(main.includes(line), line);
  assert.match(main, /setWindowOpenHandler\(\(\) => \{[\s\S]*?return \{ action: 'deny' \}/);
  assert.match(main, /setPermissionRequestHandler\([\s\S]*?callback\(false\)/);
  assert.match(main, /setPermissionCheckHandler\(\(\) => false\)/);
  assert.match(main, /will-attach-webview', \(event\) => event\.preventDefault\(\)/);
  const csp = (main.match(/const CONTENT_SECURITY_POLICY = \[([\s\S]*?)\]\.join/) || [])[1];
  assert.ok(csp, 'the policy is set');
  for (const part of ["default-src 'self'", "connect-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]) assert.ok(csp.includes(part), part);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp), 'nothing unsafe is allowed');
  // Anything the window asks for that is not a local file is cancelled.
  assert.match(main, /onBeforeRequest\([\s\S]*?callback\(\{ cancel: !local \}\)/);
  // Every message is checked for where it came from.
  assert.match(main, /if \(!isAppSender\(event, expected\)\) \{[\s\S]*?throw new Error\('refused'\)/);
});

test("the app's own process fetches nothing of the browser engine's: the spell checker's dictionary is looked for on this machine", () => {
  // On Linux, Chromium fetched its dictionary from Google's download servers the moment the window's first page was made: with the checker off, and past the request filter above, which sees only what the page asks for. The audit on Linux showed it; the one on Windows never had, as Windows uses the system's own checker.
  const main = read('src/desktop/main.js');
  const told = main.indexOf('ses.setSpellCheckerDictionaryDownloadURL(`${pathToFileURL(');
  assert.ok(told > 0, "the dictionary is looked for in a folder of the app's own");
  assert.ok(main.indexOf('createWindow();', told) > told, 'and that is said before the first page is made');
  assert.match(main, /ses\.setSpellCheckerEnabled\(false\)/);
});

test('the page loads nothing from anywhere and runs no inline code', () => {
  const files = list('src/ui');
  assert.ok(files.includes('src/ui/index.html'), 'the page is there');
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const where = path.relative(ROOT, file);
    // Strip comments before looking: explaining what is not allowed is allowed.
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert.ok(!/https?:\/\//.test(code), `${where}: names an address on the network`);
    for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'import(', 'navigator.clipboard', 'document.cookie', 'eval(', 'new Function(']) {
      assert.ok(!code.includes(forbidden), `${where}: ${forbidden}`);
    }
    assert.ok(!/\son\w+="|javascript:/i.test(code), `${where}: an inline event handler`);
    if (!file.endsWith('.css')) assert.ok(!/style="/.test(code), `${where}: an inline style`);
    if (file.endsWith('.js')) assert.ok(!/<script|<style|<iframe|<link|<img|<webview/i.test(code.replace(/<\/?(svg|circle|path|i|b|span|div|a|p|pre|input|select|option|button|label|details|summary|ol|li|article|h1|h2|h3|table|thead|tbody|tr|th|td|form)\b/g, '')), `${where}: embeds something that loads`);
  }
  // Every file the page refers to is one of its own, and exists.
  const html = fs.readFileSync(path.join(ROOT, 'src/ui/index.html'), 'utf8');
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'self';[^"]*connect-src 'none'/);
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !r.startsWith('#'));
  for (const ref of refs) assert.ok(fs.existsSync(path.join(ROOT, 'src/ui', ref)), `${ref} exists`);
  const css = read('src/ui/app.css');
  for (const [, url] of css.matchAll(/url\("([^"]+)"\)/g)) {
    assert.ok(!/^[a-z]+:/i.test(url), `the stylesheet names ${url}`);
    assert.ok(fs.existsSync(path.join(ROOT, 'src/ui', url)), `${url} exists`);
  }
  assert.match(html, /<script src="app\.js"><\/script>/);
  assert.ok(!/<script>[^<]/.test(html), 'no inline script');
  // The type face ships with its open licence.
  assert.ok(fs.existsSync(path.join(ROOT, 'src/ui/fonts/OFL.txt')));
});

test('the browser a session starts is the installed one, undisguised', () => {
  const engine = list('src/engine').map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
  // Nothing that would change what a page can see, or that test tools switch on.
  for (const forbidden of ['setUserAgentOverride', 'setExtraHTTPHeaders', 'addScriptToEvaluateOnNewDocument', 'Emulation.', ' setUserAgent', 'setRequestInterception', 'addBinding', '--user-agent', '--disable-blink-features', '--no-sandbox', '--headless', '--enable-automation', '--ignore-certificate-errors', '--disable-web-security', '--lang=', '--user-data-dir=\'\'']) {
    assert.ok(!engine.includes(forbidden), forbidden);
  }
  // A navigation never carries a hand-written referrer.
  for (const [, params] of engine.matchAll(/Page\.navigate', \{([^}]*)\}/g)) assert.ok(!/referrer/i.test(params), params);
  const switches = launchSwitches({ profileDir: 'X', port: 1, channel: 'chrome' });
  for (const allowed of ['--user-data-dir=X', '--remote-debugging-port=1', '--no-first-run', '--no-default-browser-check', '--window-size=1280,800']) assert.ok(switches.includes(allowed), allowed);
  // One more on every system: the browser's own features that are switched off. On Windows the one that would let a window laid over the page stop it loading; everywhere the one that would have the browser look for devices to cast to on the local network and connect to them.
  const disabled = (switches.find((s) => s.startsWith('--disable-features=')) || '').replace('--disable-features=', '').split(',');
  assert.deepEqual(disabled, [...(process.platform === 'win32' ? ['CalculateNativeWinOcclusion'] : []), 'MediaRouter']);
  assert.equal(switches.filter((s) => s.startsWith('--')).length, 6, `only the switches Emanate needs: ${switches.join(' ')}`);
  // The real browser profile is never read or written: only the program is looked for there.
  const browser = read('src/engine/browser.js');
  assert.ok(browser.includes("'Google', 'Chrome', 'Application', 'chrome.exe'"));
  assert.ok(!/User Data|Default['"]/m.test(browser), 'never names the real profile');
  // The one file Emanate ever writes inside a browser profile is the resolver
  // choice, for a persona, in the folder Emanate made for that persona, and
  // only when a resolver is chosen (test/resolver.test.js).
  assert.equal((browser.match(/Local State/g) || []).length, 1, '"Local State" is named once, as the file that choice goes into');
  assert.ok(!/writeFileSync|appendFileSync|renameSync|createWriteStream|rmSync|unlinkSync/.test(browser), 'and the browser code has no way to write or delete a file of its own');
  assert.equal((browser.match(/applyResolver\(/g) || []).length, 2, 'defined once, called once');
  assert.ok(browser.includes('applyResolver(profileDir, options.resolver)'), 'called on the persona folder it made for the purpose');
  // The one thing taken out of a profile is its cache, before its browser
  // starts: one function, in cache.js, that names two folders under a persona
  // of Emanate's own and nothing else (test/cache.test.js). The browser code
  // only calls it, with the profiles folder and the persona.
  assert.equal((browser.match(/emptyCache\(/g) || []).length, 1, 'emptyCache is called once');
  assert.ok(browser.includes('emptyCache(dirs, personaId)'), 'with the profiles folder and the persona, never a path chosen elsewhere');
  assert.ok(browser.indexOf('emptyCache(dirs, personaId)') < browser.indexOf('child = spawn('), 'before the browser starts, while the one before it is shut');
  const cache = read('src/engine/cache.js');
  assert.deepEqual([...cache.matchAll(/path\.join\('Default', '([^']+)'\)/g)].map((m) => m[1]), ['Cache', 'Code Cache']);
  assert.equal((cache.match(/rmSync\(/g) || []).length, 1, 'one way to delete, and it is given those folders only');
  assert.equal(DEFAULTS.background.enabled, false, 'nothing browses on its own by default');
  assert.equal(DEFAULTS.browser.resolver, 'system', "and the personas use this network's DNS unless the user chooses otherwise");
});
