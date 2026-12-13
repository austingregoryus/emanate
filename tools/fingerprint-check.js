'use strict';
// Shows what a page can see about the browser Emanate starts, using exactly
// the launch path the app uses, and fails if that picture gives the game
// away: an "automated" flag, a user agent that disagrees with the browser's
// own client hints, a hidden page, a window that is not a real window.
//   node tools/fingerprint-check.js [--minimized] [--channel chrome|msedge]
//                                    [--position x,y] [--args] [--json]
// --args also prints the switches the browser was really started with.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startFixture, HOST_ARGS } = require('../test/fixture-server');
const { launchPersonaBrowser, profileDirFor, findInstalledChannel } = require('../src/engine/browser');
const { layout } = require('../src/engine/store');
const { sleep } = require('../src/engine/cdp');

// The command line of the browser process started for this profile folder.
function browserCommandLine(profileDir) {
  const script = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileDir.replace(/'/g, "''")}*' -and $_.CommandLine -notlike '*--type=*' } | Select-Object -First 1 -ExpandProperty CommandLine`;
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

function switchesOf(commandLine) {
  return (commandLine.match(/--[^ "]+(("[^"]*")|([^ ]*))*/g) || []).map((s) => s.replace(/--user-data-dir=.*/i, '--user-data-dir=<persona profile>').replace(/--remote-debugging-port=.*/i, '--remote-debugging-port=<random local port>'));
}

function majorVersion(userAgent) {
  return Number((String(userAgent).match(/(?:Chrome|Edg)\/(\d+)/) || [])[1] || 0);
}

function runChecks(fp, channel, atLoad = {}) {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail });
  check('navigator.webdriver is false', fp.webdriver === false, `webdriver = ${fp.webdriver}`);
  check('the user agent is a real, headed browser', /Mozilla\/5\.0/.test(fp.userAgent) && !/Headless/.test(fp.userAgent) && majorVersion(fp.userAgent) > 0, fp.userAgent);
  const ownBrand = channel === 'msedge' || /Edg\//.test(fp.userAgent) ? 'Microsoft Edge' : 'Google Chrome';
  const lowBrand = (fp.brands || []).find((b) => b.brand === ownBrand || b.brand === 'Chromium');
  check('client hints name the same browser version as the user agent', Boolean(lowBrand) && Number(lowBrand.version) === majorVersion(fp.userAgent), `brands = ${JSON.stringify(fp.brands)}`);
  const full = (fp.full && fp.full.fullVersionList) || [];
  const fullOwn = full.find((b) => b.brand === ownBrand);
  check('the full version list agrees too', !full.length || (Boolean(fullOwn) && Number(fullOwn.version.split('.')[0]) === majorVersion(fp.userAgent)), fullOwn ? fullOwn.version : 'not offered by this browser');
  check('the page is visible to the browser', fp.visibility === 'visible', `visibilityState = ${fp.visibility}`);
  check('the window is a real window with a real size', fp.outer[0] > 0 && fp.outer[1] > 0 && fp.inner[0] > 400 && fp.inner[1] > 300, `outer ${fp.outer.join('x')} at ${fp.position.join(',')} once loaded (${atLoad.outer ? atLoad.outer.join('x') : '?'} in the page's own first script); inner ${fp.inner.join('x')}`);
  check('plug-ins are present (headless browsers report none)', fp.plugins > 0, `${fp.plugins} plug-in entries`);
  check('the browser has its normal built-in object (window.chrome)', fp.hasChrome === true, `window.chrome = ${fp.hasChrome}`);
  check('notifications are not force-disabled', fp.notification !== 'denied', `Notification.permission = ${fp.notification}`);
  check('a language and a time zone are reported', fp.languages && fp.languages.length > 0 && Boolean(fp.timezone), `${JSON.stringify(fp.languages)}, ${fp.timezone}`);
  return checks;
}

async function main() {
  const args = process.argv.slice(2);
  const preferred = args.includes('--channel') ? args[args.indexOf('--channel') + 1] : 'auto';
  const found = findInstalledChannel(preferred);
  if (!found) {
    console.error('Neither Google Chrome nor Microsoft Edge was found.');
    process.exit(2);
  }
  const windowMode = args.includes('--minimized') ? 'minimized' : 'normal';
  const position = args.includes('--position') ? args[args.indexOf('--position') + 1] : null;
  // --resolver=quad9 (or cloudflare, google): with a public resolver chosen for the profile.
  const resolver = (args.find((a) => a.startsWith('--resolver=')) || '').slice('--resolver='.length) || undefined;
  const extraArgs = [...HOST_ARGS, ...(position ? [`--window-position=${position}`] : [])];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-fingerprint-'));
  const server = await startFixture();
  const out = { channel: found.channel, windowMode, resolver: resolver || 'system' };
  try {
    const browser = await launchPersonaBrowser(layout(dataDir), 'check', { channel: found.channel, windowMode, extraArgs, resolver, features: args.includes('--plain') ? [] : undefined });
    try {
      if (args.includes('--args')) out.browserSwitches = switchesOf(browserCommandLine(browser.profileDir));
      await browser.page.goto(server.url('/fingerprint'), { timeout: 20000 });
      // The page fills in its details in two steps; give it a moment for the second.
      for (let i = 0; i < 40; i++) {
        const ready = await browser.page.evaluate(() => Boolean(window.__fp && window.__fp.full !== undefined)).catch(() => false);
        if (ready) break;
        await sleep(200);
      }
      out.fingerprint = await browser.page.evaluate(() => window.__fp);
      // The page's own script read the window while the page was still being
      // laid out. Read the same numbers again once it has settled, the way a
      // script that loads after the page would see them.
      await sleep(1200);
      out.later = await browser.page.evaluate(() => ({ outer: [window.outerWidth, window.outerHeight], position: [window.screenX, window.screenY], visibility: document.visibilityState }));
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  out.checks = runChecks({ ...out.fingerprint, ...out.later }, found.channel, out.fingerprint);
  const failed = out.checks.filter((c) => !c.pass);
  for (const c of out.checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}  (${c.detail})`);
  if (out.browserSwitches) console.log(`\nbrowser started with:\n  ${out.browserSwitches.join('\n  ')}`);
  if (args.includes('--json')) console.log(`\n${JSON.stringify(out.fingerprint, null, 1)}`);
  else console.log(`\nscreen ${JSON.stringify(out.fingerprint.screen)}, ${out.fingerprint.hardwareConcurrency} cores, ${out.fingerprint.touchPoints} touch points, ${out.fingerprint.timezone}`);
  console.log(`\n${failed.length ? `${failed.length} check(s) failed` : 'all checks passed'} (${out.channel}, ${windowMode}, names via ${out.resolver})`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(String((err && err.stack) || err));
  process.exit(2);
});
