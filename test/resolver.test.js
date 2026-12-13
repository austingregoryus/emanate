'use strict';
// Looking names up somewhere other than this network's DNS: written into the
// persona profiles alone, off unless chosen, and unable to mark good sites
// down when the resolver is the thing that fails.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applyResolver, RESOLVERS, launchSwitches } = require('../src/engine/browser');
const { DEFAULTS, sanitizeSettings } = require('../src/engine/settings');
const { runSession, failureKind, failureReason, UNRESOLVED_LIMIT } = require('../src/engine/session');
const { createStore } = require('../src/engine/personas');
const { indexAdtech } = require('../src/engine/trackers');
const { readJson } = require('../src/engine/store');
const { createRuntime } = require('../src/engine/runtime');
const { fixtureCatalog, writeJson, tmpDir } = require('./helpers');

// No site is read twice in one session, so five landings need five hosts.
const MORE_HOSTS = ['https://nine.test/a', 'https://ten.test/a', 'https://eleven.test/a', 'https://twelve.test/a'];
const standIn = (extra = []) => fixtureCatalog({ url: (p) => `https://one.test${p}`, urlOn: (host, p) => `https://${host}${p}` }, extra);

const NAME_ERROR = new Error('net::ERR_NAME_NOT_RESOLVED');

test('the resolver choice is written into a persona profile alone, and taken out again', (t) => {
  const dir = tmpDir(t);
  const profile = path.join(dir, 'profiles', 'baker');
  fs.mkdirSync(profile, { recursive: true });
  // Nothing to do while the choice is the network's own DNS and nothing was ever set: no file is touched.
  assert.equal(applyResolver(profile, 'system'), false);
  assert.equal(applyResolver(profile, 'bogus'), false, 'an unknown name is no choice');
  assert.equal(applyResolver(profile, undefined), false);
  assert.deepEqual(fs.readdirSync(profile), []);
  // Chosen: written in the browser's own words for its "Use secure DNS" setting.
  const file = path.join(profile, 'Local State');
  assert.equal(applyResolver(profile, 'quad9'), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { dns_over_https: { mode: 'secure', templates: RESOLVERS.quad9.templates } });
  assert.equal(applyResolver(profile, 'quad9'), false, 'already so: the file is left alone (the browser rewrites it as it runs)');
  // What the browser itself keeps in that file survives a change of resolver.
  fs.writeFileSync(file, JSON.stringify({ dns_over_https: { mode: 'secure', templates: RESOLVERS.quad9.templates }, browser: { enabled_labs_experiments: [] }, user_experience_metrics: { stability: {} } }));
  assert.equal(applyResolver(profile, 'cloudflare'), true);
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(state.dns_over_https.templates, RESOLVERS.cloudflare.templates);
  assert.ok(state.browser && state.user_experience_metrics, 'the rest of the file is kept');
  // Back to the network's DNS: the setting is taken out, not switched to "off".
  assert.equal(applyResolver(profile, 'system'), true);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort(), ['browser', 'user_experience_metrics']);
  assert.equal(applyResolver(profile, 'system'), false);
  // A file the browser left unreadable is replaced, not merged into.
  fs.writeFileSync(file, '{not json');
  assert.equal(applyResolver(profile, 'google'), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).dns_over_https.templates, RESOLVERS.google.templates);
  // Nothing was written anywhere else: not beside the profile, not above it, and no temporary file is left behind.
  assert.deepEqual(fs.readdirSync(path.join(dir, 'profiles')), ['baker']);
  assert.deepEqual(fs.readdirSync(profile), ['Local State']);
  // A folder that does not exist yet is made, the way the launcher makes a persona's.
  assert.equal(applyResolver(path.join(dir, 'profiles', 'new'), 'google'), true);
  for (const r of Object.values(RESOLVERS)) assert.match(r.templates, /^https:\/\/[a-z0-9.-]+\/dns-query$/, 'a public resolver, over HTTPS, by name');
});

test('the choice is a setting like any other, and off by default', (t) => {
  const dir = tmpDir(t);
  assert.equal(DEFAULTS.browser.resolver, 'system');
  assert.equal(sanitizeSettings({ browser: { resolver: 'quad9' } }).values.browser.resolver, 'quad9');
  const bad = sanitizeSettings({ browser: { resolver: 'opendns' } });
  assert.deepEqual(bad.problems.map((p) => p.key), ['browser.resolver']);
  assert.equal(bad.values.browser.resolver, 'system', 'pulled back to the network\'s DNS');
  assert.equal(sanitizeSettings({}).values.browser.resolver, 'system');
  // The engine hands the setting to every browser it starts.
  const catalogPath = writeJson(path.join(dir, 'catalog.json'), fixtureCatalog({ url: (p) => `https://one.test${p}`, urlOn: (host, p) => `https://${host}${p}` }));
  const adtechPath = writeJson(path.join(dir, 'adtech.json'), { entries: [] });
  const runtime = createRuntime({ dataDir: path.join(dir, 'data'), catalogPath, adtechPath });
  assert.equal(runtime.browserOptions().resolver, 'system');
  runtime.settings.patch({ browser: { resolver: 'google' } });
  assert.equal(runtime.browserOptions().resolver, 'google', 'read at each launch, so it applies from the next browser that starts');
  assert.equal(createRuntime({ dataDir: path.join(dir, 'data'), catalogPath, adtechPath }).browserOptions().resolver, 'google', 'and kept');
  // It changes nothing about how the browser is started.
  assert.equal(launchSwitches({ profileDir: 'X', port: 1, channel: 'chrome' }).length, launchSwitches({ profileDir: 'X', port: 1, channel: 'chrome', resolver: 'google' }).length);
});

test('a name the browser could not look up is told apart from a site that is not there', () => {
  assert.equal(failureKind(new Error('net::ERR_NAME_NOT_RESOLVED at https://a.test: net::ERR_NAME_NOT_RESOLVED')), 'name');
  assert.equal(failureKind(new Error('net::ERR_NAME_RESOLUTION_FAILED')), 'name');
  assert.equal(failureKind(new Error('net::ERR_DNS_TIMED_OUT')), 'name');
  assert.equal(failureKind(new Error('net::ERR_ADDRESS_INVALID')), null, 'an answer of "nowhere" is an answer');
  assert.equal(failureKind(new Error('net::ERR_CONNECTION_REFUSED')), null);
  assert.equal(failureKind(Object.assign(new Error('HTTP 503'), { httpStatus: 503 })), null);
  assert.equal(failureKind(null), null);
  assert.equal(failureReason(NAME_ERROR), 'the site no longer exists', 'which is what it looks like to a reader, and is, with the network\'s own DNS');
});

// A browser whose every visit ends the way `fail` says, with nothing else about it.
function browserWhere(fail) {
  return {
    page: {
      on() {},
      off() {},
      async goto(url) {
        const outcome = fail(url);
        if (outcome instanceof Error) throw outcome;
        return { status: outcome };
      },
      url: () => '',
      mainStatus: 0,
    },
    async close() {},
  };
}

async function sessionIn(t, { launch, fail }) {
  const dir = tmpDir(t);
  const catalog = standIn(MORE_HOSTS);
  const stateFile = path.join(dir, 'state.json');
  const store = createStore({ catalog, stateFile });
  const lines = [];
  const report = await runSession(
    {
      store,
      settings: sanitizeSettings({ search: { enabled: false }, session: { minLandings: 5, maxLandings: 5, minGapSeconds: 0, maxGapSeconds: 0 } }).values,
      dirs: { profiles: path.join(dir, 'profiles') },
      adtech: indexAdtech([]),
      launch,
      openBrowser: async () => browserWhere(fail),
      sleep: async () => {},
      now: () => new Date('2026-12-08T12:00:00Z'),
      log: (line) => lines.push(String(line)),
    },
    'fixture-baker',
  );
  const urls = readJson(stateFile, { urls: {} }).urls || {};
  return { report, lines, urls };
}

test('with a public resolver, three names in a row that cannot be looked up end the session and mark nothing down', async (t) => {
  const { report, lines, urls } = await sessionIn(t, { launch: { resolver: 'quad9' }, fail: () => NAME_ERROR });
  assert.equal(report.visits.length, UNRESOLVED_LIMIT);
  assert.equal(report.resolverTrouble, true);
  assert.equal(report.stoppedEarly, true, 'the two sites after them were never asked for');
  assert.equal(report.ok, 0);
  assert.deepEqual(urls, {}, 'no site is marked down for the resolver\'s failure');
  assert.ok(lines.some((line) => /could not be looked up/.test(line)), lines.join('\n'));
});

test('with the network\'s own DNS, the same failures are the sites\', as before', async (t) => {
  const { report, urls } = await sessionIn(t, { launch: {}, fail: () => NAME_ERROR });
  assert.equal(report.visits.length, 5, 'the session carries on: with this network\'s DNS, five sites that are not there is not one fault');
  assert.equal(report.resolverTrouble, undefined);
  assert.equal(Object.keys(urls).length, 5);
  assert.ok(Object.values(urls).every((u) => u.strikes === 1 && u.reason === 'the site no longer exists'));
});

test('one odd name still counts against its site; two or more are put down to the resolver', async (t) => {
  // One name among ordinary failures.
  let seen = 0;
  const one = await sessionIn(t, {
    launch: { resolver: 'quad9' },
    fail: () => (seen++ === 0 ? NAME_ERROR : 503),
  });
  assert.equal(one.report.visits.length, 5);
  assert.equal(one.report.resolverTrouble, undefined);
  const kinds = Object.values(one.urls);
  assert.equal(kinds.filter((u) => u.reason === 'the site no longer exists').length, 1, 'counted against its site');
  assert.equal(kinds.filter((u) => u.reason === 'the site answered with HTTP 503').length, 4);
  // Two names: neither counts, the rest still do.
  seen = 0;
  const two = await sessionIn(t, {
    launch: { resolver: 'cloudflare' },
    fail: () => (seen++ < 2 ? NAME_ERROR : 503),
  });
  assert.equal(two.report.visits.length, 5, 'the session carries on to its other sites');
  assert.equal(Object.values(two.urls).some((u) => u.reason === 'the site no longer exists'), false, 'put down to the resolver');
  assert.equal(Object.values(two.urls).filter((u) => u.reason === 'the site answered with HTTP 503').length, 3);
  assert.ok(two.lines.some((line) => /2 site\(s\) could not be looked up/.test(line)), two.lines.join('\n'));
});
