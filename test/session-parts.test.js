'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { isSafeInternalLink, safeLinks } = require('../src/engine/links');
const { detectChallenge } = require('../src/engine/challenge');
const { siteKey, indexAdtech, classify, createTally, outcomeFor } = require('../src/engine/trackers');
const { recordSession, sessions, sessionsOn, visitsToHostOn, summarize } = require('../src/engine/stats');
const { visitSite, signInPage } = require('../src/engine/session');
const { createRuntime } = require('../src/engine/runtime');
const { localDay } = require('../src/engine/store');
const { tmpDir, writeJson, fixtureCatalog } = require('./helpers');

const PAGE = 'https://www.example.com/news/a-long-read';

test('links: only ordinary same-site reading is followed', () => {
  const yes = (href, rel = '') => isSafeInternalLink(href, rel, PAGE);
  assert.equal(yes('https://www.example.com/news/another-story'), true);
  assert.equal(yes('https://www.example.com/news/a-long-read#later'), false, 'a place on the same page');
  assert.equal(yes('https://www.example.com/news/a-long-read'), false);
  assert.equal(yes('https://other.example.com/story'), false, 'the same company, a different site');
  assert.equal(yes('https://www.example.com.evil.test/story'), false);
  assert.equal(yes('javascript:void(0)'), false);
  assert.equal(yes('mailto:someone@example.com'), false);
  assert.equal(yes('https://user:pass@www.example.com/'), false);
  assert.equal(yes('https://www.example.com/story', 'sponsored nofollow'), false);
  assert.equal(yes('https://www.example.com/story', 'noopener'), true);
});

test('links: anything that looks like an ad, an account, a purchase, a form or a file is left alone', () => {
  for (const href of [
    'https://www.example.com/cart', 'https://www.example.com/checkout-now', 'https://www.example.com/shop/cart/',
    'https://www.example.com/account/settings', 'https://www.example.com/users/login', 'https://www.example.com/sign-in',
    'https://www.example.com/subscribe', 'https://www.example.com/newsletter', 'https://www.example.com/donate',
    'https://www.example.com/ads/banner', 'https://www.example.com/advertising', 'https://www.example.com/sponsored/some-story',
    'https://www.example.com/go/outbound-redirect', 'https://www.example.com/story?utm_source=mail', 'https://www.example.com/partners/offer',
    'https://www.example.com/files/report.pdf', 'https://www.example.com/downloads/tool.zip', 'https://www.example.com/data.csv',
    'https://www.example.com/wp-admin/', 'https://www.example.com/unsubscribe?u=1',
  ]) {
    assert.equal(isSafeInternalLink(href, '', PAGE), false, `${href} should be refused`);
  }
  assert.equal(isSafeInternalLink('https://www.example.com/news/paddington-bear-review', '', PAGE), true, '"ad" inside a word is not an ad');
  assert.equal(isSafeInternalLink('https://www.example.com/news/a%20story%20about%20bread', '', PAGE), true);
  assert.equal(isSafeInternalLink('https://www.example.com/news/%E0%A4%A', '', PAGE), true, 'a broken escape is not a reason to throw');
});

test('links: a list of anchors is narrowed to the ones worth a click', () => {
  const anchors = [
    { attr: '/news/one', href: 'https://www.example.com/news/one', rel: '', target: '', text: 'A long headline with several words' },
    { attr: '/news/one', href: 'https://www.example.com/news/one', rel: '', target: '', text: 'The same story again from the sidebar' },
    { attr: '/news/one#top', href: 'https://www.example.com/news/one#top', rel: '', target: '', text: 'Anchor to the same story' },
    { attr: '/news/two', href: 'https://www.example.com/news/two', rel: '', target: '_blank', text: 'Opens in a new tab behind you' },
    { attr: '/news/three', href: 'https://www.example.com/news/three', rel: '', target: '', text: 'More' },
    { attr: '/news/four', href: 'https://www.example.com/news/four', rel: '', target: '', text: '' },
    { attr: '/cart', href: 'https://www.example.com/cart', rel: '', target: '', text: 'Your basket has three items' },
    { attr: 'https://elsewhere.test/x', href: 'https://elsewhere.test/x', rel: '', target: '', text: 'A long and inviting headline over there' },
    { attr: '/news/five', href: 'https://www.example.com/news/five', rel: 'nofollow', target: '', text: 'A paid placement that says so' },
  ];
  assert.deepEqual(safeLinks(anchors, PAGE).map((a) => a.href), ['https://www.example.com/news/one']);
});

test('challenge: the interstitials anti-bot services show are recognised', () => {
  const titles = ['Just a moment...', 'Attention Required! | Cloudflare', 'Access Denied', 'Unusual traffic detected', 'Checking your browser before accessing the site', 'Verify you are human', 'Are you a robot?', 'Security Check', 'Pardon Our Interruption', 'CAPTCHA', 'Press & Hold'];
  for (const title of titles) assert.ok(detectChallenge({ title }), `"${title}" should be recognised`);
  assert.equal(detectChallenge({ title: 'Access Denied', bodyText: '' }), 'access-denied');
  assert.equal(detectChallenge({ title: 'Example', bodyText: 'Verify you are human\nBox is loading. Press & Hold to confirm.' }), 'bot-check');
  assert.equal(detectChallenge({ title: 'Example', bodyText: 'x'.repeat(100) + 'Complete the captcha to continue' }), 'captcha');
});

test('challenge: ordinary pages are not mistaken for one', () => {
  const article = `How to choose a bread flour\n${'There is more to flour than protein content, and every baker finds a favourite. '.repeat(60)}`;
  for (const probe of [
    { title: 'Sourdough starter guide | Fixture Journal', bodyText: article },
    { title: 'Why my captcha keeps failing - a help article', bodyText: article },
    { title: 'The attention required to bake well', bodyText: article },
    { title: 'Security check: how to lock down your home network', bodyText: article },
    { title: 'Baking at home', bodyText: '' },
    {},
  ]) {
    assert.equal(detectChallenge(probe), null, JSON.stringify(probe.title));
  }
  // The same words on a short page are a check; buried in a long article they are prose.
  assert.equal(detectChallenge({ title: 'Loading', bodyText: 'This site uses a captcha to protect itself. '.repeat(30) }), null);
});

test('trackers: a site is its registrable domain; a service is matched by host suffix or path', () => {
  assert.equal(siteKey('https://news.bbc.co.uk/story?id=1'), 'bbc.co.uk');
  assert.equal(siteKey('https://www.example.com.au/a'), 'example.com.au');
  assert.equal(siteKey('http://127.0.0.1:8080/x'), '127.0.0.1');
  assert.equal(siteKey('http://localhost/page'), 'localhost');
  assert.equal(siteKey('not a url'), 'not a url');
  const index = indexAdtech([
    { key: 'doubleclick.net', company: 'Google', category: 'advertising' },
    { key: 'google.com/pagead', company: 'Google', category: 'advertising' },
    'nonsense',
    { key: 'metrics.three.test', company: 'Fixture', category: 'analytics' },
  ]);
  assert.equal(classify('https://securepubads.g.doubleclick.net/tag/js/gpt.js', index).key, 'doubleclick.net');
  assert.equal(classify('https://www.google.com/pagead/conv?x=1', index).key, 'google.com/pagead');
  assert.equal(classify('https://www.google.com/search?q=bread', index), null, 'a search page is not an ad request');
  assert.equal(classify('https://notdoubleclick.net/x', index), null);
  assert.equal(classify('https://example.com/doubleclick.net', index), null);
  assert.equal(classify('data:text/plain,hello', index), null);
  assert.equal(classify('https://ads.metrics.three.test/p.gif', index).company, 'Fixture');
});

test('trackers: a tally counts what connected and what was kept from connecting', () => {
  const index = indexAdtech([{ key: 'two.test', company: 'Fixture Ads', category: 'advertising' }, { key: 'three.test', company: 'Fixture Metrics', category: 'analytics' }]);
  const tally = createTally(index, 'http://site.one.test:8000/article');
  tally.note('http://site.one.test:8000/style.css', 'answered');
  tally.note('http://ads.two.test:8000/ad.js', 'answered');
  tally.note('http://ads.two.test:8000/pixel.gif', 'answered');
  tally.note('http://metrics.three.test:8000/p.gif', 'blocked');
  tally.note('http://other.example.net/frame', 'answered');
  tally.note('http://other.example.net/frame2', 'failed');
  const summary = tally.summary();
  assert.equal(summary.site, 'one.test');
  assert.deepEqual(summary.connected, [{ key: 'two.test', company: 'Fixture Ads', category: 'advertising', answered: 2 }]);
  assert.deepEqual(summary.blocked, ['three.test']);
  assert.deepEqual(summary.otherThirdParty, { answered: 1, blocked: 0, failed: 1, aborted: 0 });
  assert.equal(outcomeFor('net::ERR_ABORTED'), 'aborted');
  assert.equal(outcomeFor('net::ERR_NAME_NOT_RESOLVED'), 'blocked');
  assert.equal(outcomeFor('net::ERR_CONNECTION_REFUSED'), 'blocked');
  assert.equal(outcomeFor('net::ERR_BLOCKED_BY_CLIENT'), 'blocked');
  assert.equal(outcomeFor('net::ERR_CONNECTION_RESET'), 'failed', 'a reset could be either side');
  assert.equal(outcomeFor(null), 'failed');
});

test('stats: sessions are counted per day and per host, and summarised', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'activity.jsonl');
  const visit = (url, ok, trackers) => ({ url, ok, hops: ok ? ['https://www.example.com/more'] : [], trackers });
  const trackers = { connected: [{ key: 'two.test', company: 'F', category: 'advertising', answered: 1 }], blocked: [], otherThirdParty: {} };
  recordSession(file, { personaId: 'a', persona: 'A', endedAt: '2026-12-08T10:00:00', visits: [visit('https://www.example.com/', true, trackers), visit('https://other.example.org/x', false, trackers)] });
  recordSession(file, { personaId: 'b', persona: 'B', endedAt: '2026-12-08T11:00:00', visits: [visit('https://www.example.com/deeper', true, trackers)] });
  recordSession(file, { personaId: 'a', persona: 'A', endedAt: '2026-12-06T11:00:00', visits: [visit('https://third.example.net/', true, trackers)] });
  const today = localDay(new Date('2026-12-08T12:00:00'));
  const summary = summarize(file, { today, days: 7 });
  assert.equal(summary.totals.sessions, 3);
  assert.equal(summary.totals.pages, 6, 'three landings plus the three pages followed from them');
  assert.equal(summary.totals.streak, 1, 'yesterday had no session');
  assert.equal(summary.personas.find((p) => p.personaId === 'a').sessions, 2);
  assert.equal(summary.personas.find((p) => p.personaId === 'b').pages, 2);
  const row = summary.days.find((d) => d.day === today);
  assert.equal(row.sessions, 2);
  assert.equal(row.skipped, 1);
  assert.equal(row.trackersConnected, 3);
  assert.equal(summary.days.length, 7);
  assert.equal(summary.days[0].day < summary.days[6].day, true);
  assert.equal(sessionsOn(file, today), 2);
  assert.equal(visitsToHostOn(file, today, 'www.example.com'), 2);
  assert.equal(visitsToHostOn(file, today, 'missing.example.com'), 0);
  assert.deepEqual(summary.topTrackers, [{ key: 'two.test', company: 'F', category: 'advertising', visits: 4 }]);
  assert.equal(summary.totals.services, 1, 'one distinct service');
  assert.equal(summary.totals.companies, 1, 'from one company');
  assert.equal(summary.totals.viaSearch, 0);
  assert.equal(row.services, 1, 'the service was seen on the pages of this day');
  // A service that answered is named with who is behind it, for the Stats page.
  const viaSearch = { connected: [], blocked: [], otherThirdParty: {} };
  recordSession(file, { personaId: 'a', persona: 'A', endedAt: '2026-12-08T13:00:00', visits: [{ ...visit('https://fourth.example.com/', true, viaSearch), via: 'search', engine: 'bing' }] });
  const again = summarize(file, { today, days: 7 });
  assert.equal(again.totals.viaSearch, 1);
  assert.equal(again.days.find((d) => d.day === today).viaSearch, 1);
  assert.equal(again.totals.services, 1, 'no new service was seen');
});

// A page as the probe in session.js reads it: password fields (shown or not),
// its address and its title.
function pageLike({ passwords = 0, hidden = 0, pathname = '/', title = '' } = {}) {
  const field = (shown) => ({ getClientRects: () => (shown ? [{}] : []) });
  globalThis.document = { querySelectorAll: () => [...Array.from({ length: passwords }, () => field(true)), ...Array.from({ length: hidden }, () => field(false))], title };
  globalThis.window = { location: { pathname } };
}

test('a sign-in page is told by two things together: a place to type a password, and a word for signing in', (t) => {
  const had = { document: globalThis.document, window: globalThis.window };
  t.after(() => {
    globalThis.document = had.document;
    globalThis.window = had.window;
  });
  pageLike({ passwords: 1, pathname: '/account/login', title: 'Sign in' });
  assert.equal(signInPage(), 'Sign in');
  pageLike({ passwords: 1, pathname: '/', title: 'Welcome back: log in to continue' });
  assert.equal(signInPage(), 'Welcome back: log in to continue', 'the word may be in the title alone');
  pageLike({ pathname: '/guides/router-login-explained', title: 'How to log in to your router' });
  assert.equal(signInPage(), null, 'an article about signing in is reading');
  pageLike({ passwords: 1, pathname: '/forum/new-thread', title: 'Start a discussion' });
  assert.equal(signInPage(), null, 'a password field without the word is not enough');
  pageLike({ hidden: 1, pathname: '/account/login', title: 'Sign in' });
  assert.equal(signInPage(), null, 'a password field that is not shown does not count');
});

// A tab that answers as a page would, and remembers what it was asked.
function tabShowing(url, answers) {
  const asked = [];
  return {
    asked,
    on() {},
    off() {},
    async goto() {
      return { status: 200 };
    },
    url: () => url,
    mainStatus: 200,
    async evaluate(fn) {
      asked.push(fn.name);
      return answers[fn.name] ? answers[fn.name]() : null;
    },
  };
}

test('a visit that lands on a sign-in page is left at once: nothing is read, and it does not count as reading', async () => {
  // Seen on the first night: ravelry.com sends a visitor who is not signed in to /account/login, and the visit was counted as a page read.
  const page = tabShowing('https://www.ravelry.com/account/login', {
    challengeProbe: () => ({ title: 'Sign in', bodyText: 'Email  Password  Keep me signed in' }),
    signInPage: () => 'Sign in',
    anchorList: () => [{ attr: '/', text: 'Home' }],
  });
  const ctx = { random: () => 0.5, sleep: async () => {}, now: () => new Date(), log: () => {}, shouldStop: () => false, session: { minDwellSeconds: 5, maxDwellSeconds: 5, maxHops: 2 }, searchSettings: { enabled: false }, search: null, adtech: indexAdtech([]), persona: { name: 'Knitter', searches: [] } };
  const visit = await visitSite(page, 'https://www.ravelry.com/', ctx);
  assert.equal(visit.ok, false);
  assert.equal(visit.reason, 'the site asked to sign in first');
  assert.equal(visit.finalUrl, 'https://www.ravelry.com/account/login');
  assert.deepEqual(page.asked, ['challengeProbe', 'signInPage'], 'looked at twice and left: no time was spent on it, and nothing was looked for to click');
});

test('links are read only on the site the visit landed on, even when a click leads away and the browser cannot go back', async () => {
  let current = 'https://www.example.com/news/a-long-read';
  let listings = 0;
  const page = {
    on() {},
    off() {},
    async goto() {
      return { status: 200 };
    },
    url: () => current,
    mainStatus: 200,
    async evaluate(fn) {
      if (fn.name === 'challengeProbe') return { title: 'A long read', bodyText: 'Text' };
      if (fn.name === 'signInPage') return null;
      // The landing page has one ordinary-looking link. It turns out to send the reader to another site.
      listings++;
      return [{ attr: '/guide/part-two', href: current + '/guide/part-two', rel: '', target: '', text: 'A guide to something else entirely' }];
    },
    async settle() {
      return current;
    },
    async viewport() {
      return { width: 800, height: 600 };
    },
    async moveMouse() {},
    async wheel() {},
    async clickLink() {
      current = 'https://somewhere-else.test/landing';
      return true;
    },
    async goBack() {
      return false; // it could not
    },
  };
  const ctx = { random: () => 0.5, sleep: async () => {}, now: () => new Date(), log: () => {}, shouldStop: () => false, session: { minDwellSeconds: 0, maxDwellSeconds: 0, maxHops: 2 }, searchSettings: { enabled: false }, search: null, adtech: indexAdtech([]), persona: { name: 'Reader', searches: [] } };
  const visit = await visitSite(page, 'https://www.example.com/news/a-long-read', ctx);
  assert.equal(visit.ok, true);
  assert.deepEqual(visit.hops, [], 'the other site is not reading');
  assert.equal(listings, 1, 'its links were never looked at');
});

test('a session with no page left that it may read today is said in the log, and is not kept as activity', async (t) => {
  const dir = tmpDir(t);
  const lines = [];
  const standIn = { url: (p) => `https://one.test${p}`, urlOn: (host, p) => `https://${host}${p}` };
  const runtime = createRuntime({
    dataDir: path.join(dir, 'data'),
    catalogPath: writeJson(path.join(dir, 'catalog.json'), fixtureCatalog(standIn)),
    adtechPath: writeJson(path.join(dir, 'adtech.json'), { entries: [] }),
    channel: { channel: 'chrome' }, // named, not looked for: no browser is started either way
    log: (line) => lines.push(String(line)),
    openBrowser: async () => {
      throw new Error('no browser should have been started');
    },
  });
  const report = await runtime.session('fixture-baker', { hostAllowed: () => false });
  assert.equal(report.note, 'no sites available for this persona today');
  assert.equal(report.visits.length, 0);
  assert.ok(lines.includes('Fixture Baker: no sites available for this persona today'), lines.join('\n'));
  assert.deepEqual(sessions(runtime.dirs.activity), [], 'nothing was added to the activity log');
  assert.equal(sessionsOn(runtime.dirs.activity, localDay()), 0, 'so it uses none of the day\'s budget');
});
