'use strict';
// Live: the resolver choice, in a real browser started the way the app starts
// it. The stand-in site still loads (its names are mapped by the browser
// itself, before any lookup), and with a public resolver chosen a name this
// network's DNS answers "nowhere" for is reached by that browser alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns').promises;
const { startFixture, HOST_ARGS } = require('../test/fixture-server');
const { launchPersonaBrowser, profileDirFor } = require('../src/engine/browser');
const { layout } = require('../src/engine/store');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// One host a DNS filter that blocks advertising answers "nowhere" for.
const BLOCKED = 'https://sb.scorecardresearch.com/beacon.js';

// What this machine's own resolver says, asked directly the way any program
// would: the network's own servers, not a browser's secure-DNS setting and
// not the hosts file.
async function systemAnswerFor(host) {
  try {
    return (await dns.resolve4(host)).join(',');
  } catch {
    return 'no-answer';
  }
}

// How a "nowhere" answer shows itself in a browser. Windows refuses the
// address. Linux and macOS take 0.0.0.0 for this machine itself, where
// nothing is listening on that port, so the connection is refused.
const blockedByTheFilter = (result) => result === 'net::ERR_ADDRESS_INVALID' || (process.platform !== 'win32' && result === 'net::ERR_CONNECTION_REFUSED');

test('with a public resolver chosen, a persona browser reaches what this network\'s DNS blocks, and nothing else changes', { timeout: 180000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-live-resolver-'));
  const server = await startFixture();
  t.after(async () => {
    await server.close();
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const before = await systemAnswerFor(new URL(BLOCKED).hostname);
  if (before !== '0.0.0.0') {
    t.diagnostic(`this machine's resolver answers "${before}" for the host, so there is no filter here to sidestep; the rest of the test is not meaningful on this network and is skipped.`);
    t.skip('no DNS filter on this network right now');
    return;
  }
  const dirs = layout(dataDir);
  let reads = 0;
  const read = async (options) => {
    const browser = await launchPersonaBrowser(dirs, 'reader', { extraArgs: HOST_ARGS, ...options });
    try {
      const local = await browser.page.goto(server.url('/'), { timeout: 20000 }).then((r) => r.status, (err) => `failed: ${err.message}`);
      // A fresh address each time: the profile remembers what it loaded, and an address it already
      // has needs no lookup at all, resolver or not.
      const blocked = await browser.page.goto(`${BLOCKED}?read=${++reads}`, { timeout: 20000 }).then((r) => `HTTP ${r.status}`, (err) => (err.message.match(/net::ERR_[A-Z_]+/) || ['failed'])[0]);
      return { local, blocked, profileDir: browser.profileDir };
    } finally {
      await browser.close();
      await sleep(800);
    }
  };
  // As it is: the network's DNS, and so the filter.
  const plain = await read({});
  assert.equal(plain.local, 200, 'the stand-in site loads');
  if (!blockedByTheFilter(plain.blocked)) {
    // Seen on 2026-12-08, twice, for a few minutes at a time: a browser with nothing set reaches the
    // host while this machine's own resolver still answers "nowhere" for it. Not this feature's doing,
    // and not something a test can rely on either way, so the test says so and stands down.
    t.diagnostic(`not conclusive on this network right now: a browser with no resolver chosen already reached the host (${plain.blocked}), while the machine's resolver says "${before}".`);
    t.skip('the filter is not applying to browsers right now');
    return;
  }
  assert.equal(fs.existsSync(path.join(plain.profileDir, 'Local State')), true, 'the browser keeps its own settings file there');
  assert.equal('dns_over_https' in JSON.parse(fs.readFileSync(path.join(plain.profileDir, 'Local State'), 'utf8')), false, 'and Emanate put no resolver choice into it');

  // With a public resolver: the same browser, the same network, one setting of its own.
  const own = await read({ resolver: 'quad9' });
  assert.equal(own.local, 200, 'the stand-in site still loads');
  assert.match(own.blocked, /^HTTP \d{3}$/, 'and the blocked host answers');
  assert.equal(JSON.parse(fs.readFileSync(path.join(own.profileDir, 'Local State'), 'utf8')).dns_over_https.templates, 'https://dns.quad9.net/dns-query');

  // Turned off again: back to the network's DNS at once.
  const again = await read({});
  assert.equal(blockedByTheFilter(again.blocked), true);
  assert.equal('dns_over_https' in JSON.parse(fs.readFileSync(path.join(again.profileDir, 'Local State'), 'utf8')), false);

  // Nothing else on the machine was changed: this machine's own resolver still says "nowhere".
  assert.equal(await systemAnswerFor(new URL(BLOCKED).hostname), '0.0.0.0');
  // ...and nothing was written outside Emanate's profile folders.
  assert.deepEqual(fs.readdirSync(dataDir).sort(), ['profiles']);
});
