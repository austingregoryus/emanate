'use strict';
// Live: a real browser, started exactly the way the app starts it, reading
// the offline stand-in site. Nothing here touches the real web. It opens a
// real browser window, so it only runs when asked for: `npm run test:live`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixture, HOST_ARGS, AD_ENTRIES } = require('../test/fixture-server');
const { fixtureCatalog, writeJson, tmpDir } = require('../test/helpers');
const { launchPersonaBrowser } = require('../src/engine/browser');
const { layout } = require('../src/engine/store');
const { visitSite } = require('../src/engine/session');
const { indexAdtech } = require('../src/engine/trackers');
const { sanitizeSettings } = require('../src/engine/settings');
const { createRuntime } = require('../src/engine/runtime');
const { sessions } = require('../src/engine/stats');

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A browser on the stand-in site, with everything sped up.
async function openFixture(t) {
  const server = await startFixture();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-live-'));
  const browser = await launchPersonaBrowser(layout(dataDir), 'fixture-baker', { extraArgs: HOST_ARGS });
  t.after(async () => {
    await browser.close().catch(() => {});
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const adtech = indexAdtech([...AD_ENTRIES, { key: 'resolves.invalid', company: 'Never Answers', category: 'advertising' }]);
  const settings = sanitizeSettings({ session: { minDwellSeconds: 1, maxDwellSeconds: 1, minGapSeconds: 0, maxGapSeconds: 0, maxHops: 2 }, search: { enabled: false } }).values;
  const ctx = { random: Math.random, sleep: (ms) => realSleep(Math.min(ms, 250)), now: () => new Date(), log: () => {}, shouldStop: () => false, session: settings.session, searchSettings: settings.search, search: null, adtech, persona: { name: 'Fixture Baker' } };
  return { server, browser, ctx };
}

test('a visit reads the page, follows only safe links and counts the trackers', { timeout: 120000 }, async (t) => {
  const { server, browser, ctx } = await openFixture(t);
  const before = server.requests.length;
  const visit = await visitSite(browser.page, server.url('/'), ctx);
  assert.equal(visit.ok, true, visit.reason);
  assert.equal(visit.via, 'direct');
  const requested = server.requests.slice(before).map((r) => `${r.host}${r.path}`);
  // (The dead link /elsewhere-off-site looks like any other link on the page, so
  // it may well be clicked. What must never happen is its 404 counting as a page read.)
  for (const forbidden of ['/cart', '/files/manual.pdf', '/account/signin', '/article/sponsored-note', 'elsewhere.four.test', 'never-arrives.gif']) {
    if (forbidden === 'never-arrives.gif') continue; // requested on purpose, below
    assert.equal(requested.some((p) => p.includes(forbidden)), false, `${forbidden} should never have been requested`);
  }
  // A typed-in visit: no referrer, the browser's own identity.
  const landing = server.requests.slice(before).find((r) => r.path === '/');
  assert.equal(landing.headers.referer, undefined, 'a direct visit sends no referrer');
  assert.match(landing.headers['user-agent'], /Chrome\/\d+.*Safari/);
  assert.ok(!/Headless/.test(landing.headers['user-agent']));
  assert.match(landing.headers['sec-ch-ua'] || '', /Chromium/);
  // Trackers: two answered, one never reached.
  const connected = visit.trackers.connected.map((c) => c.key);
  assert.ok(connected.includes('two.test') && connected.includes('metrics.three.test'), JSON.stringify(visit.trackers));
  assert.ok(visit.trackers.blocked.includes('resolves.invalid'), JSON.stringify(visit.trackers));
  // At least one further page was reached by a real click, with a genuine referrer.
  const clicked = server.requests.slice(before).filter((r) => r.headers.referer && r.headers.referer.startsWith(server.origin) && !/\.(gif|js)$/.test(r.path));
  assert.ok(clicked.length >= 1, `expected a followed page with a referrer; got ${JSON.stringify(visit.hops)}`);
  for (const hop of visit.hops) {
    assert.equal(new URL(hop).hostname, new URL(server.origin).hostname, 'every followed page stays on the same site');
    assert.notEqual(new URL(hop).pathname, '/elsewhere-off-site', 'a dead link is never counted as a page that was read');
  }
});

test('a bot check is left alone and reported; missing pages are reported with their status', { timeout: 120000 }, async (t) => {
  const { server, browser, ctx } = await openFixture(t);
  const challenge = await visitSite(browser.page, server.url('/challenge'), ctx);
  assert.equal(challenge.ok, false);
  assert.match(challenge.reason, /bot check/);
  const missing = await visitSite(browser.page, server.url('/status/404'), ctx);
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /HTTP 404/);
  const broken = await visitSite(browser.page, server.url('/status/503'), ctx);
  assert.match(broken.reason, /HTTP 503/);
  const gone = await visitSite(browser.page, 'https://does-not-exist.anywhere.invalid/', ctx);
  assert.equal(gone.ok, false);
  assert.match(gone.reason, /no longer exists|could not be reached/);
});

test('a sign-in page is left alone and does not count as reading; an article about signing in is read', { timeout: 120000 }, async (t) => {
  // Seen on the first night of real use: ravelry.com sends a visitor who is not signed in to its sign-in page.
  const { server, browser, ctx } = await openFixture(t);
  const signIn = await visitSite(browser.page, server.url('/account/login'), ctx);
  assert.equal(signIn.ok, false);
  assert.equal(signIn.reason, 'the site asked to sign in first');
  assert.equal(server.requests.filter((r) => r.path === '/account/login' && r.method === 'POST').length, 0, 'nothing was typed into the form, so it was never sent');
  const guide = await visitSite(browser.page, server.url('/router-sign-in'), ctx);
  assert.equal(guide.ok, true, `an article is reading, whatever its title: ${guide.reason}`);
});

test('stopping early ends a visit promptly', { timeout: 60000 }, async (t) => {
  const { server, browser, ctx } = await openFixture(t);
  const started = Date.now();
  const visit = await visitSite(browser.page, server.url('/'), { ...ctx, shouldStop: () => Date.now() - started > 700 });
  assert.equal(visit.ok, true, visit.reason);
  assert.ok(Date.now() - started < 15000, 'the visit did not wind down quickly');
});

test('a whole session runs end to end against several sites and is logged', { timeout: 180000 }, async (t) => {
  const server = await startFixture();
  t.after(() => server.close());
  const dir = tmpDir(t);
  const catalogPath = writeJson(path.join(dir, 'catalog.json'), fixtureCatalog(server));
  const adtechPath = writeJson(path.join(dir, 'adtech.json'), { entries: [...AD_ENTRIES, { key: 'resolves.invalid', company: 'Never Answers', category: 'advertising' }] });
  const dataDir = path.join(dir, 'data');
  const runtime = createRuntime({ dataDir, catalogPath, adtechPath, extraArgs: HOST_ARGS });
  runtime.settings.patch({ session: { minLandings: 3, maxLandings: 3, minDwellSeconds: 1, maxDwellSeconds: 1, minGapSeconds: 0, maxGapSeconds: 0 }, search: { enabled: false } });
  const report = await runtime.session('fixture-baker');
  assert.equal(report.visits.length, 3, JSON.stringify(report));
  assert.equal(report.stoppedEarly, false);
  assert.equal(new Set(report.visits.map((v) => new URL(v.url).hostname)).size, 3, 'one landing per site');
  assert.ok(report.ok >= 2, JSON.stringify(report.visits.map((v) => v.reason)));
  assert.equal(sessions(runtime.dirs.activity).length, 1);
  assert.ok(fs.existsSync(path.join(runtime.dirs.profiles, 'fixture-baker')), 'the persona got a profile folder of its own');
  assert.ok(fs.existsSync(runtime.dirs.personaState), 'what the session learned about each site was saved');
});

test('a dead link is gone back from at once and never counted as a page that was read', { timeout: 180000 }, async (t) => {
  const { server, browser, ctx } = await openFixture(t);
  // Going back is real: from a dead end, the page before it is shown again.
  // (It was not for a long time: the browser was asked for a command it does not have, and stayed on the dead end.)
  await browser.page.goto(server.url('/dead-links'));
  await browser.page.goto(server.url('/status/404'));
  assert.equal(await browser.page.goBack(), true, 'the browser went back');
  assert.equal(await browser.page.evaluate(() => document.querySelectorAll('a[href]').length), 3, 'and the page before the dead end is shown again, whole');
  let reached = 0;
  let bounced = 0;
  // Links are picked at random, so it goes on until both have been seen: the one good link followed, and a dead one gone back from.
  for (let round = 0; round < 12 && !(reached >= 1 && bounced >= 1); round++) {
    const before = server.requests.length;
    const visit = await visitSite(browser.page, server.url('/dead-links'), { ...ctx, session: { ...ctx.session, maxHops: 3 } });
    assert.equal(visit.ok, true, visit.reason);
    for (const hop of visit.hops) assert.ok(!/\/status\/(404|500)/.test(hop), `round ${round}: ${JSON.stringify(visit.hops)}`);
    reached += visit.hops.length;
    bounced += server.requests.slice(before).filter((r) => /\/status\/(404|500)$/.test(r.path) && r.headers.referer).length;
    assert.ok(!/\/status\/(404|500)$/.test(browser.page.url()), `round ${round}: the browser was left on the dead end, ${browser.page.url()}`);
  }
  assert.ok(reached >= 1, 'the one good link on the page was followed');
  assert.ok(bounced >= 1, 'at least one dead link was tried and gone back from');
});
