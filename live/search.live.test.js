'use strict';
// Live: a real browser, started exactly the way the app starts it, reading
// the offline stand-in site and arriving through stand-in search pages that
// are laid out like the real ones (an advertisement first, then ordinary
// results, Bing-style links that open a second tab, DuckDuckGo-style links
// that stay in the same tab). Nothing here touches the real web.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixture, HOST_ARGS, AD_ENTRIES, ARTICLES, SEARCH_ENGINES } = require('../test/fixture-server');
const { fixtureCatalog, writeJson, tmpDir } = require('../test/helpers');
const { launchPersonaBrowser } = require('../src/engine/browser');
const { layout } = require('../src/engine/store');
const { createSearch } = require('../src/engine/search');
const { visitSite } = require('../src/engine/session');
const { indexAdtech } = require('../src/engine/trackers');
const { createRuntime } = require('../src/engine/runtime');
const { createStock } = require('../src/engine/fresh');
const { sessions } = require('../src/engine/stats');

const BAKER = { name: 'Sourdough Baker', searches: ['sourdough starter feeding schedule'] };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(t) {
  const server = await startFixture();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-live-search-'));
  const browser = await launchPersonaBrowser(layout(dataDir), 'searcher', { extraArgs: HOST_ARGS });
  t.after(async () => {
    await browser.close().catch(() => {});
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const notes = [];
  const searchFor = (engines) => createSearch({ engines, overrides: SEARCH_ENGINES.overrides(server.port), random: () => 0.1, log: (line) => notes.push(line) });
  return { server, browser, notes, searchFor };
}

const requested = (server, pathname) => server.requests.filter((r) => r.path === pathname);
const openTabs = async (browser) => (await (await fetch(`http://127.0.0.1:${browser.port}/json/list`)).json()).filter((t) => t.type === 'page');

test('a Bing-style result opens the site in a second tab and the request carries the search as referrer', { timeout: 120000 }, async (t) => {
  const { server, browser, searchFor, notes } = await open(t);
  const firstTab = browser.page;
  const arrival = await searchFor(['bing'])(firstTab, { persona: BAKER, url: server.url('/'), pages: browser });
  assert.equal(arrival.ok, true, `${arrival.reason} ${notes.join(' ')}`);
  assert.equal(arrival.engine, 'bing');
  assert.match(arrival.url, /^https:\/\/site\.one\.test:\d+\/article\/a-sourdough-starter-guide$/);
  // What the site itself received: the page was asked for with the search page as referrer.
  const landing = requested(server, '/article/a-sourdough-starter-guide')[0];
  assert.equal(landing.headers.referer, `https://engine.seven.test:${server.port}/`);
  // The advertisement at the top of the results was never touched.
  assert.equal(requested(server, '/aclick').length, 0);
  // Reading continues in the tab the click opened; the results page is closed.
  assert.notEqual(browser.page, firstTab);
  assert.equal(browser.page.url(), arrival.url);
  assert.equal((await openTabs(browser)).length, 1, 'one tab is left open');
  // ...and that tab is a fully working one: it shows the page and loaded what
  // the page asks for, and a visit reads on from there.
  assert.equal(await browser.page.evaluate(() => document.title), ARTICLES[0][1]);
  assert.ok(requested(server, '/pixel.gif').length >= 1, 'the page in the second tab loaded its resources');
  const adtech = indexAdtech([...AD_ENTRIES, { key: 'resolves.invalid', company: 'Never Answers', category: 'advertising' }]);
  const ctx = { random: () => 0.5, sleep, now: () => new Date(), log: () => {}, shouldStop: () => false, session: { minDwellSeconds: 0, maxDwellSeconds: 0, maxHops: 1 }, adtech, persona: BAKER, pages: browser, search: null, searchSettings: { enabled: false } };
  const visit = await visitSite(browser.page, arrival.url, ctx);
  assert.equal(visit.ok, true, visit.reason);
  assert.ok(visit.trackers.connected.some((c) => c.key === 'two.test'), `trackers counted in the second tab: ${JSON.stringify(visit.trackers)}`);
  assert.equal((await openTabs(browser)).length, 1, 'still one tab: following a link stays in it');
});

test('a DuckDuckGo-style result opens in the same tab, with the search as referrer', { timeout: 120000 }, async (t) => {
  const { server, browser, searchFor } = await open(t);
  const firstTab = browser.page;
  const arrival = await searchFor(['duckduckgo'])(firstTab, { persona: BAKER, url: server.url('/'), pages: browser });
  assert.equal(arrival.ok, true, arrival.reason);
  assert.equal(arrival.engine, 'duckduckgo');
  assert.equal(browser.page, firstTab);
  assert.equal(requested(server, '/article/a-sourdough-starter-guide')[0].headers.referer, `https://search.seven.test:${server.port}/`);
  assert.equal(requested(server, '/aclick').length, 0);
});

test('an arrival asks the engine for a search from the persona\'s stock, the one that suits the page; with the stock empty, the persona\'s own', { timeout: 120000 }, async (t) => {
  const { server, browser } = await open(t);
  const stock = createStock({ file: path.join(tmpDir(t), 'fresh-searches.json') });
  // The stand-in engines answer only the persona's own topics, so both say "sourdough".
  const FRESH = ['why is my sourdough starter smelling like acetone', 'how to shape a sourdough boule tightly'];
  stock.add('sourdough-baker', FRESH);
  const persona = { ...BAKER, id: 'sourdough-baker' };
  const search = createSearch({ engines: ['bing'], overrides: SEARCH_ENGINES.overrides(server.port), random: () => 0.1, take: (who, url) => stock.take(who.id, url) });
  const asked = () => server.requests.filter((r) => r.path === '/search').map((r) => decodeURIComponent((r.query || '').replace('?q=', '')));

  // "sourdough" and "starter" are in the page's address: that is the search that suits it best.
  const first = await search(browser.page, { persona, url: server.url('/article/a-sourdough-starter-guide'), pages: browser });
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.query, FRESH[0]);
  assert.deepEqual(asked(), [FRESH[0]], 'the engine was asked that one, and it found the site at once');
  assert.equal(stock.count('sourdough-baker'), 1, 'typed once: it is out of the stock');
  // A page that suits neither in particular gets the one that comes first.
  const second = await search(browser.page, { persona, url: server.url('/'), pages: browser });
  assert.equal(second.ok, true, second.reason);
  assert.equal(second.query, FRESH[1]);
  const third = await search(browser.page, { persona, url: server.url('/'), pages: browser });
  assert.equal(third.ok, true, third.reason);
  assert.equal(third.query, BAKER.searches[0], 'the stock is empty: the persona\'s own search, as before');
  assert.deepEqual(asked(), [...FRESH, BAKER.searches[0]]);
  assert.deepEqual(stock.get('sourdough-baker').used, FRESH);
  assert.equal(requested(server, '/aclick').length, 0);
});

test('an engine that shows a bot check is left alone; the visit goes through the other engine', { timeout: 120000 }, async (t) => {
  const { server, browser, searchFor, notes } = await open(t);
  const search = searchFor(['bing', 'duckduckgo']);
  const arrival = await search(browser.page, { persona: { name: 'Sourdough Baker', searches: ['sourdough check'] }, url: server.url('/'), pages: browser });
  assert.equal(arrival.ok, true, arrival.reason);
  assert.equal(arrival.engine, 'duckduckgo');
  assert.equal(requested(server, '/search').length, 1, 'the first engine was asked once');
  assert.ok(notes.some((line) => /asked for a check/.test(line)));
  const again = await search(browser.page, { persona: { name: 'Sourdough Baker', searches: ['sourdough check'] }, url: server.url('/'), pages: browser });
  assert.equal(requested(server, '/search').length, 1, 'and not again in the same session');
  assert.equal(again.ok, true, again.reason);
});

test('a whole session arrives through searches where there is a result and goes direct otherwise', { timeout: 180000 }, async (t) => {
  const server = await startFixture();
  t.after(() => server.close());
  const dir = tmpDir(t);
  const catalogPath = writeJson(path.join(dir, 'catalog.json'), fixtureCatalog(server));
  const adtechPath = writeJson(path.join(dir, 'adtech.json'), { entries: AD_ENTRIES });
  const lines = [];
  const runtime = createRuntime({ dataDir: path.join(dir, 'data'), catalogPath, adtechPath, log: (line) => lines.push(line), extraArgs: HOST_ARGS, searchEngines: ['bing', 'duckduckgo'], searchOverrides: SEARCH_ENGINES.overrides(server.port) });
  runtime.settings.patch({ session: { minLandings: 3, maxLandings: 3, minDwellSeconds: 0, maxDwellSeconds: 0, minGapSeconds: 0, maxGapSeconds: 0, maxHops: 0 }, search: { enabled: true, arrivalFraction: 1 } });
  const report = await runtime.session('fixture-baker');
  assert.equal(report.visits.length, 3, 'one landing per site in the stand-in list');
  assert.ok(report.visits.every((v) => v.ok), JSON.stringify(report.visits.map((v) => v.reason)));
  // The stand-in engines list results only for the stand-in site itself: every
  // visit to it arrives through a search, every other visit goes direct.
  const toSite = report.visits.filter((v) => /site\.one\.test/.test(v.url));
  assert.equal(toSite.length, 1);
  const throughSearch = report.visits.filter((v) => v.via === 'search');
  assert.deepEqual(throughSearch.map((v) => v.url), toSite.map((v) => v.url), JSON.stringify(report.visits.map((v) => [v.url, v.via, v.searchNote])));
  for (const visit of throughSearch) {
    assert.match(visit.landedUrl, /\/article\/a-sourdough-starter-guide$/);
    assert.ok(visit.engine);
  }
  for (const visit of report.visits.filter((v) => v.via === 'direct')) assert.match(visit.searchNote, /no ordinary result/, 'nothing led to that site');
  // Only the stand-in site's article was ever reached through a search, and never an advertisement.
  assert.equal(requested(server, '/aclick').length, 0);
  assert.equal((await sessions(runtime.dirs.activity))[0].visits.filter((v) => v.via === 'search').length, throughSearch.length);

  // With fresh searches in stock, a session types them in place of the
  // persona's own, one for each arrival attempt (the stand-in engines answer
  // only the persona's own topics, so both say "sourdough"). Each is typed
  // once: what was typed is out of the stock and remembered; the rest waits.
  const FRESH = ['how to shape a sourdough boule tightly', 'why is my sourdough starter smelling like acetone'];
  runtime.stock.add('fixture-baker', FRESH);
  const before = requested(server, '/search').length;
  const stocked = await runtime.session('fixture-baker');
  const arrival = stocked.visits.find((v) => v.via === 'search');
  assert.ok(arrival, JSON.stringify(stocked.visits.map((v) => [v.url, v.via, v.searchNote])));
  const asked = (q) => `?q=${encodeURIComponent(q)}`;
  const after = requested(server, '/search').slice(before).map((r) => r.query);
  assert.ok(after.includes(asked(arrival.query)), 'the engine was asked the query the site was reached through');
  const kept = runtime.stock.get('fixture-baker');
  for (const q of FRESH) assert.equal(after.filter((x) => x === asked(q)).length, kept.used.includes(q) ? 1 : 0, `${q}: typed once, and only if it is remembered`);
  assert.deepEqual([kept.fresh.length + kept.used.length, new Set([...kept.fresh, ...kept.used]).size], [2, 2], 'each one is either waiting or typed');
  // While any were waiting the arrival came through one of them; once the stock had run out in the session, through the persona's own search.
  if (kept.fresh.length) assert.ok(FRESH.includes(arrival.query), `${arrival.query}, with ${kept.fresh.length} still waiting`);
  else assert.ok([...FRESH, ...runtime.store.get('fixture-baker').searches].includes(arrival.query), arrival.query);
  // The log names every search that was typed, for every visit of both
  // sessions: the one clicked through, and any typed before it. (Checked
  // visit by visit against what each visit recorded, so that it does not
  // depend on which order the dice put the queries in.)
  const quoted = (list) => list.map((q) => `"${String(q).slice(0, 70)}"`).join(', ');
  const typedBefore = [];
  for (const run of [report, stocked]) {
    for (const v of run.visits) {
      if (!(v.searched || []).length) continue;
      const others = v.searched.filter((q) => q !== v.query);
      const said = v.via === 'search' ? `arrived through ${v.engine} for "${String(v.query).slice(0, 70)}"${others.length ? ` after ${quoted(others)}` : ''}` : `after searching for ${quoted(v.searched)}`;
      const how = v.ok ? `read, then ${v.hops.length} more page(s), ${said}` : `skipped, ${v.reason} (${said})`;
      assert.ok(lines.some((line) => line.endsWith(`: ${how}`)), `for ${v.url}, the log does not say "${how}":\n${lines.join('\n')}`);
      typedBefore.push(others.length);
    }
  }
  assert.ok(lines.some((line) => /arrived through bing for "/.test(line)), lines.join('\n'));
  assert.ok(typedBefore.some((n) => n > 0), `a visit typed a search that did not get it there first:\n${lines.join('\n')}`);
});
