'use strict';
// Writing personas with a model, with neither a model nor a browser: what the
// model's words are allowed to become, which search results are worth
// opening, and that nothing becomes part of a persona that was not checked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { forge, draftFrom, acceptable, discoverSites, vetSites, intimateTopic, searchOk, topicWordsIn, anchorsOf, sameFamily, SYSTEM, MOST_SITES } = require('../src/engine/forge');
const { keywordsFrom } = require('../src/engine/probe');
const { createStore, MIN_URLS } = require('../src/engine/personas');
const { loadAdtech, indexAdtech } = require('../src/engine/trackers');
const { ENGINES } = require('../src/engine/search');
const { createRuntime, DATA_DIR } = require('../src/engine/runtime');
const { tmpDir, startStandInAi } = require('./helpers');

const index = indexAdtech(loadAdtech(path.join(DATA_DIR, 'adtech-domains.json')));
const sleep = async () => {};
const quiet = () => {};
// A clock that moves forward by itself whenever it is read, so a pause between pages costs no real time.
const ticker = () => {
  let at = Date.parse("2026-12-08T12:00:00Z");
  return () => new Date((at += 1200));
};
const eight = (host = 'a.test') => Array.from({ length: 8 }, (_, i) => `https://${host}/page-${i}`);
const smallCatalog = () => ({
  version: 1,
  personas: [{ id: 'home-baker', name: 'Home Baker', blurb: 'Bakes on weekends.', defaultOn: true, sensitive: false, pack: 'everyday', urls: eight('baking.test'), searches: ['sourdough starter guide', 'baking steel vs stone', 'oval banneton batard'] }],
});
const answer = (...personas) => JSON.stringify({ personas });
const SEARCHES = ['how to inspect a brood frame', 'best veil for beginner beekeepers', 'treating a hive for varroa', 'when to harvest honey', 'winter feeding for bees', 'splitting a hive in spring', 'bee friendly plants for a border', 'smoker fuel options compared', 'building a top bar hive'];
const draft = (extra = {}) => ({ name: 'Beekeeper', blurb: 'Keeps two hives at the end of the garden and reads about bees most evenings.', searches: SEARCHES, ...extra });
const slug = (q) => q.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const plain = (overrides = {}) => ({ id: 'made-one', name: 'Made One', blurb: 'Made for a test.', defaultOn: false, sensitive: false, pack: 'everyday', urls: eight('made.test'), searches: SEARCHES.slice(0, 3), ...overrides });

// A page that answers the way a browser would against stand-in engines: it
// lists whatever `listing` says for the last search, written the way each
// engine writes its results (Bing packs the address behind its own, DuckDuckGo
// wraps it in a redirect), and "loads" any address. A site named dead fails,
// check shows a bot check, away ends up on another site, empty has no title,
// signin asks to sign in.
const kindOf = (url) => (String(url).match(/^https:\/\/(dead|away|check|empty|signin)\d*\.bee\//) || [])[1] || null;
const pack64 = (to) => Buffer.from(to).toString('base64').split('+').join('-').split('/').join('_').replace(/=+$/, '');
function fakePage(listing) {
  let current = '';
  const page = {
    loaded: [],
    mainStatus: 200,
    async goto(url) {
      current = url;
      page.loaded.push(url);
      if (kindOf(url) === 'away') current = `https://somewhere-else.test${new URL(url).pathname}`;
      page.mainStatus = kindOf(url) === 'dead' ? 404 : 200;
      return { status: page.mainStatus, loaded: true };
    },
    async settle() {
      return current;
    },
    async viewport() {
      return { width: 1000, height: 700 };
    },
    async moveMouse() {},
    async wheel() {},
    on() {
      return page;
    },
    off() {
      return page;
    },
    url() {
      return current;
    },
    async evaluate(fn) {
      if (fn.name === 'challengeProbe') return { title: kindOf(current) === 'check' ? 'Just a moment...' : 'Notes on keeping bees', bodyText: kindOf(current) === 'check' ? '' : 'Reading, '.repeat(500) };
      if (fn.name === 'bingResults' || fn.name === 'duckDuckGoResults') {
        const q = new URL(current).searchParams.get('q') || '';
        return listing(q).map(([to, text]) => ({
          attr: fn.name === 'bingResults' ? `https://www.bing.com/ck/a?!&&p=${'ab'.repeat(20)}&ptn=3&u=a1${pack64(to)}&ntb=1` : `//html.duckduckgo.com/l/?uddg=${encodeURIComponent(to)}&rut=${'c'.repeat(32)}`,
          text,
        }));
      }
      if (fn.name === 'signInPage') return kindOf(current) === 'signin' ? 'Sign in' : null; // a page of the signin site asks to sign in; no other does
      if (String(fn).includes('document.title')) return kindOf(current) === 'empty' ? '' : 'Notes on keeping bees';
      return 1;
    },
  };
  return page;
}

// For every search, a dozen readable pages over six sites (two each, with a
// title of their own: two addresses with one title are one article copied),
// then three that must never be opened: an advertisement, a platform, and a
// plain-http page.
const WORTH_OPENING = (q) =>
  Array.from({ length: 6 }, (_, h) => [0, 1].map((n) => [`https://hive${h}.bee/notes/${slug(q)}-${n}`, `Notes from hive ${h}, page ${n}: about ${q}`])).flat().concat([
    ['https://doubleclick.net/r/clk?id=1', 'Sponsored: buy bees'],
    ['https://youtube.com/watch?v=1', 'A video about bees'],
    ['http://plain.example.org/bees', 'An unsecured page'],
  ]);
// The same five readable pages and seven broken ones, whatever the search.
const FIVE_GOOD = [
  ...Array.from({ length: 5 }, (_, h) => [`https://keeper${h}.bee/notes/one`, 'Readable']),
  ...Array.from({ length: 6 }, (_, h) => [`https://dead${h}.bee/notes/one`, 'Gone']),
  ['https://gone7.bee/notes/one', 'Gone too'],
].map(([to, text]) => [to.replace('gone7', 'dead7'), text]);
const candidate = (url, rank) => ({ url, rank, seen: 1, query: 'x', engine: 'bing' });
const bing = [ENGINES.bing];

test('a made persona is never about anything intimate, in who it is or in what it searches for', () => {
  assert.equal(intimateTopic('Keeps two hives and reads about bees.'), null);
  assert.equal(intimateTopic('Follows bike reviews and race news.'), null, 'a sport is not identity');
  assert.equal(intimateTopic('How to get rid of weeds in a lawn'), null, 'a weed is a plant');
  for (const [text, topic] of [
    ['Debt consolidation loans', 'money trouble'],
    ['Anxiety relief techniques', 'health'],
    ['Is a senator up for re-election', 'politics'],
    ['Sunday church bulletin designs', 'religion'],
    ['Dating apps compared', 'sexuality'],
    ['Retirement savings calculators', 'family or age'],
    ['Custom rifle stock carving', 'weapons or harm'],
    ['Wine tasting weekend breaks', 'alcohol, drugs or gambling'],
    ['Green card renewal wait times', 'origin or identity'],
  ])
    assert.equal(intimateTopic(text), topic, text);
  // The written list passes its own screen: every persona, every search.
  const catalog = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'personas.json'), 'utf8'));
  assert.ok(catalog.personas.length >= 32);
  for (const p of catalog.personas) {
    assert.equal(intimateTopic(`${p.name} ${p.blurb}`), null, p.id);
    for (const q of p.searches) assert.equal(intimateTopic(q), null, `${p.id}: ${q}`);
  }
});

test('only words someone could type are taken as searches', () => {
  assert.equal(searchOk('best veil for beginner beekeepers'), true);
  assert.equal(searchOk('  how to inspect a brood frame  '), true);
  for (const bad of ['bee', '', 'x'.repeat(121), 'https://bees.example.org/forum', 'see www.beeks.org for more', 'go to bees.example.com now', 'site:forum.beeks.org varroa', 'filetype:pdf hive diseases', 'a\nb c d', 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen', 42]) {
    assert.equal(searchOk(bad), false, JSON.stringify(bad));
  }
});

test("the model's answer becomes drafts, or is dropped with a reason", () => {
  const good = draftFrom(answer(draft()), { existing: [{ id: 'home-baker', name: 'Home Baker', blurb: '' }] });
  assert.deepEqual(good.dropped, []);
  assert.deepEqual(good.personas, [{ id: 'beekeeper', name: 'Beekeeper', blurb: draft().blurb, defaultOn: false, sensitive: false, pack: 'everyday', urls: [], searches: SEARCHES }]);
  assert.equal(good.personas[0].pack, 'everyday');

  // Words around the JSON, a code fence, a single object rather than a list: all read.
  assert.equal(draftFrom('```json\n' + JSON.stringify(draft()) + '\n```').personas[0].id, 'beekeeper');
  assert.equal(draftFrom('{"profiles": [' + JSON.stringify(draft()) + ']}').personas.length, 1);
  assert.equal(draftFrom('```json\n' + JSON.stringify(draft()) + '\n```', { pack: 'high-value' }).personas[0].pack, 'high-value');

  // An id is the name made safe for a file; a taken id gets a number.
  const numbered = draftFrom(answer(draft({ name: 'Beekeeper!' }), draft({ name: '2nd Beekeeper' })), { existing: [{ id: 'beekeeper', name: 'Other', blurb: '' }] });
  assert.deepEqual(numbered.personas.map((p) => [p.id, p.name]), [
    ['beekeeper-2', 'Beekeeper!'],
    ['2nd-beekeeper', '2nd Beekeeper'],
  ]);
  assert.deepEqual(numbered.dropped, []);
  // A name that is already taken is refused, by the list or by the answer itself.
  const twice = draftFrom(answer(draft(), draft()));
  assert.equal(twice.personas.length, 1);
  assert.match(twice.dropped[0].reason, /already has that name/);
  assert.equal(draftFrom(answer(draft()), { existing: [{ id: 'x', name: 'beekeeper', blurb: '' }] }).personas.length, 0, 'whatever the case of the name');

  const mixed = draftFrom(
    answer(
      draft({ name: 'Cancer Survivor' }),
      { name: 'Investor', blurb: 'Reads fund factsheets at lunch.', searches: [...SEARCHES.slice(0, 4), 'debt consolidation loans near me', 'www.stocks.org', 'https://charts.example.org', 'best index funds for beginners', 'how to read a balance sheet', 'dividend etf vs growth etf', 'roth ira contribution limits', 'best index funds for beginners', 'roth ira contribution limits'] },
      { name: 'No Description', blurb: '', searches: SEARCHES },
      draft({ name: 'Too Few', searches: SEARCHES.slice(0, 3) }),
      { name: '123', blurb: 'Only digits in the name.', searches: SEARCHES },
      'not a persona',
    ),
  );
  assert.deepEqual(
    mixed.dropped.map((d) => `${d.name}: ${d.reason}`),
    ['Cancer Survivor: about something intimate (health)', 'No Description: no name or no description', 'Too Few: only 3 usable searches (8 needed)'],
  );
  assert.deepEqual(
    mixed.personas.map((p) => p.name),
    ['Investor', '123'],
  );
  const investor = mixed.personas[0];
  // The two intimate searches were dropped on their own; the rest stayed, each once, and no address got in.
  assert.equal(investor.searches.length, 8);
  assert.ok(!investor.searches.some((q) => /debt|www\.|https?:/.test(q)), investor.searches.join(' | '));
  assert.equal(investor.searches.filter((q) => q === 'best index funds for beginners').length, 1);
  assert.match(mixed.personas[1].id, /^[a-z0-9-]+$/, 'a name that is only digits still makes an id');

  assert.deepEqual(draftFrom('I cannot help with that.'), { personas: [], dropped: [{ name: null, reason: 'the answer held no persona' }] });
  assert.deepEqual(draftFrom(null), { personas: [], dropped: [{ name: null, reason: 'the answer held no persona' }] });
  // No more than twenty searches are kept, however many the model wrote.
  assert.equal(draftFrom(answer(draft({ searches: Array.from({ length: 40 }, (_, i) => `question number ${i} about bees and hives`) }))).personas[0].searches.length, 20);
  // A search that is about something intimate costs its persona only if too few are left.
  const nearly = draftFrom(answer(draft({ searches: [...SEARCHES.slice(0, 7), 'anxiety relief techniques'] })));
  assert.match(nearly.dropped[0].reason, /only 7 usable searches \(8 needed, 1 were about something intimate\)/);
  // A model that hands back the example from its instructions has not written a persona (the box's own 2B did this).
  const copied = draftFrom(answer({ name: 'Ham Radio Operator', blurb: 'Loves radio.', searches: ['how to study for the technician license exam', 'end fed half wave antenna build', ...SEARCHES] }));
  assert.equal(copied.personas.length, 0);
  assert.match(copied.dropped[0].reason, /copied the example from its instructions; a larger model writes better ones/);
  // One search in common with the example is nothing.
  assert.equal(draftFrom(answer(draft({ searches: [...SEARCHES, 'end fed half wave antenna build'] }))).personas.length, 1);
});

test('a draft that cannot be used gets the model asked again, told why; three answers is the most', async (t) => {
  const store = createStore({ catalog: smallCatalog(), stateFile: path.join(tmpDir(t), 'personas.json') });
  // The first answer is about beer, the second repeats a name that exists, the third is fine.
  const answers = [answer(draft({ name: 'Homebrewer', blurb: 'Brews beer in the garage.' })), answer(draft({ name: 'Home Baker', blurb: 'Bakes on weekends, differently.' })), answer(draft({ name: 'Falconer' }))];
  const asked = [];
  const ai = { model: 'stand-in', chat: async (ask) => (asked.push(ask), answers.shift()) };
  const log = [];
  const report = await forge({ ai, store, open: null, index, random: () => 0.1, sleep, now: ticker(), log: (line) => log.push(line) });
  assert.equal(report.asked, 3);
  assert.equal(report.drafted, 1);
  assert.deepEqual(report.dropped, []);
  assert.deepEqual(report.skipped.map((s) => `${s.name}: ${s.reason}`), ['Falconer: Emanate could not find Google Chrome or Microsoft Edge to look for sites with']);
  assert.match(asked[1].user, /"Homebrewer" could not be used: about something intimate \(alcohol, drugs or gambling\)\. Write about a different subject entirely\./);
  assert.match(asked[2].user, /"Home Baker" could not be used: a persona already has that name\. Keep to the subject, and write it under a name of its own\./);
  assert.equal(asked[0].user.includes('could not be used'), false, 'the first ask carries no correction');
  assert.ok(log.some((line) => /Homebrewer could not be used: about something intimate.*; asking again/.test(line)), log.join('\n'));

  // Three refusals: the last one is what the report says, and the model is asked no more.
  let n = 0;
  const stubborn = { model: 'stand-in', chat: async () => (n++, answer(draft({ name: 'Wine Writer', blurb: 'Reviews wine.' }))) };
  const thrice = await forge({ ai: stubborn, store, open: null, index, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(n, 3);
  assert.equal(thrice.asked, 3);
  assert.deepEqual(thrice.dropped.map((d) => `${d.name}: ${d.reason}`), ['Wine Writer: about something intimate (alcohol, drugs or gambling)']);
  assert.equal(store.list().filter((p) => p.custom).length, 0);

  // A brief that is about something intimate is refused before the model is asked anything.
  let askedForBrief = 0;
  const counted = { model: 'stand-in', chat: async () => (askedForBrief++, answer(draft())) };
  const refused = await forge({ ai: counted, store, open: null, index, brief: 'someone with cancer', random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(askedForBrief, 0);
  assert.equal(refused.asked, 0);
  assert.deepEqual(refused.dropped.map((d) => d.reason), ['the brief is about something intimate (health), and a persona is never about those. Try an ordinary interest instead']);
});

test('an answer that is not about the brief is turned down and asked for again; several personas all follow the one brief', async (t) => {
  // Seen on the box: asked for two people who restore vintage bicycles, it wrote a restorer and then a collector of porcelain dolls.
  const brief = 'someone who restores vintage bicycles';
  const dolls = draft({
    name: 'Porcelain Doll Collector',
    blurb: 'Collects porcelain dolls and reads about their makers.',
    searches: ['porcelain doll value guide', 'how to clean porcelain dolls', 'antique doll marks identification', 'best display cabinet for dolls', 'restringing an antique doll', 'doll wig replacement tutorial', 'bisque doll hair care', 'famous german doll makers', 'porcelain doll repair near me'],
  });
  const frames = draft({ name: 'Frame Builder', blurb: 'Builds and resprays old bicycle frames in a shed.', searches: ['how to respray a steel bicycle frame', 'frame alignment cold setting explained', 'where to buy reynolds 531 tubing', 'brazing vs lugged frame construction', 'repainting a frame with rattle cans', 'how to measure bike frame size', 'chrome plating old bicycle parts', 'second hand frame worth it'] });
  assert.deepEqual(draftFrom(answer(dolls), { brief }).dropped.map((d) => d.reason), ['it is not about the brief']);
  assert.equal(draftFrom(answer(frames), { brief }).personas.length, 1, '"bicycles" covers "bicycle"');
  assert.equal(draftFrom(answer(draft()), { brief: 'beekeeping' }).personas.length, 1, '"beekeeping" covers "beekeeper"');
  assert.equal(draftFrom(answer(draft({ name: 'Beekeeper' })), { brief }).personas.length, 0, 'a beekeeper does not restore bicycles');
  assert.equal(draftFrom(answer(dolls), { brief, last: true }).personas[0].offBrief, true, 'the last answer is taken as it is, and said to be off the brief');
  assert.equal('offBrief' in draftFrom(answer(frames), { brief }).personas[0], false);
  assert.equal(draftFrom(answer(dolls), { brief: 'DIY' }).personas.length, 1, 'a brief with no long word in it cannot be checked against, and is not');

  const store = createStore({ catalog: smallCatalog(), stateFile: path.join(tmpDir(t), 'personas.json') });
  const answers = [answer(dolls), answer(frames)];
  const asked = [];
  const report = await forge({ ai: { model: 'stand-in', chat: async (ask) => (asked.push(ask), answers.shift()) }, store, open: null, index, brief, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(report.asked, 2, 'turned down once, asked again');
  assert.match(asked[1].user, /"Porcelain Doll Collector" could not be used: it is not about the brief\. Follow the brief this time\./);
  assert.equal(report.dryRun, false);
  assert.equal(report.drafted, 1);

  // Still something else on the last try: it is taken, and said so wherever it is shown.
  let tries = 0;
  const stubborn = { model: 'stand-in', chat: async () => (tries++, answer(dolls)) };
  const kept = await forge({ ai: stubborn, store, open: null, index, brief, dryRun: true, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(kept.asked, 3);
  assert.equal(kept.drafts[0].name, 'Porcelain Doll Collector');
  assert.equal(kept.drafts[0].offBrief, true);

  // Two with a brief: both are told to follow it, each from an angle of its own.
  const two = [];
  const both = await forge({ ai: { model: 'stand-in', chat: async (ask) => (two.push(ask), answer(two.length === 1 ? draft({ name: 'Vintage Bicycle Restorer' }) : frames)) }, store, open: null, index, brief, count: 2, dryRun: true, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.deepEqual(both.drafts.map((d) => d.name), ['Vintage Bicycle Restorer', 'Frame Builder']);
  for (const { user } of two) {
    assert.match(user, /The brief: "someone who restores vintage bicycles"\. Follow it, giving this profile an angle of its own, unless/);
    assert.equal(user.includes('on a subject clearly different'), false);
  }
  assert.match(two[0].user, /It must not repeat any of these profiles: a name of its own, and searches of its own \(one of them may have been written for this same brief: take a different angle on it\):\n- Home Baker: Bakes on weekends\./);
  assert.match(two[1].user, /- Vintage Bicycle Restorer: Keeps two hives/, 'the second is told about the first');
  // Without a brief, each takes a subject of its own.
  const free = [];
  await forge({ ai: { model: 'stand-in', chat: async (ask) => (free.push(ask), answer(draft({ name: `Hobbyist ${free.length}` }))) }, store, open: null, index, count: 2, dryRun: true, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.match(free[0].user, /Write profile number 1 of 2, on a subject clearly different from the others\./);
  assert.match(free[0].user, /It must be clearly different from every one of these profiles \(a different subject, not a variation on one of them\):/);
  assert.match(free[1].user, /- Hobbyist 1: Keeps two hives/);
});

test('a search result is worth opening only if it is a clean page of a site nobody reads yet', () => {
  const owned = new Set(['taken.bee']);
  const taken = (url) => url === 'https://mine.bee/already';
  const ok = (url, options = {}) => acceptable(url, { index, owned, taken, ...options });
  assert.equal(ok('https://bees.bee/guide/varroa'), true);
  assert.equal(ok('https://www.bees.bee/'), true);
  assert.equal(ok('https://shop.example.co.uk/tools'), true, 'a two-part ending is one site');
  for (const bad of [
    'http://bees.bee/guide',
    'https://127.0.0.1/guide',
    'https://192.168.1.5:8080/admin',
    'https://[::1]/',
    'https://localhost/',
    'https://printer.local/status',
    'https://intranet.internal/',
    'https://bees.example/',
    'https://example.bee/',
    'https://hive.bee/guide.zip',
    'https://hive.bee/manual.pdf',
    'https://hive.bee/login?next=/guide',
    'https://hive.bee/cart',
    'https://hive.bee/checkout',
    'https://hive.bee/guide?sponsored=1',
    'https://www.taken.bee/anything',
    'https://mine.bee/already',
    'https://youtube.com/watch?v=1',
    'https://youtu.be/1',
    'https://www.reddit.com/r/bees/',
    'https://amzn.to/2frozen',
    'https://news.google.com/read/x',
    'https://bit.ly/bees',
    'https://www.amazon.com/dp/1',
    'https://doubleclick.net/r/clk?id=1',
    'https://www.google-analytics.com/analytics.js',
    'https://bees.click/top',
    'https://www.merriam-webster.com/dictionary/best',
    'https://www.dictionary.com/browse/moss',
    'https://thesaurus.com/browse/glass',
    'https://en.wiktionary.org/wiki/terrarium',
    `https://hive.bee/?${'q=1&'.repeat(50)}`,
    'not a url',
  ])
    assert.equal(ok(bad), false, bad);
  // The stand-in sites the tests use are "inside the machine" too, unless a test says otherwise.
  assert.equal(ok('https://site.one.test:1234/found/x'), false);
  assert.equal(ok('https://site.one.test:1234/found/x', { allowLocal: true }), true);
  assert.equal(acceptable('https://hive.bee/guide', {}), true, 'nothing to check against is fine');
});

test('the words a made persona keeps searching for stand in for hand-picked ones', () => {
  const words = keywordsFrom(['best veil for beginner beekeepers', 'bee suit vs jacket for beginners', 'how to inspect a brood frame', 'brood frame inspection guide']);
  assert.equal(words[0], 'brood', 'the word that appears most often comes first');
  for (const word of ['brood', 'frame', 'inspection', 'veil']) assert.ok(words.includes(word), words.join(' '));
  for (const plain of ['best', 'for', 'with', 'guide', 'how']) assert.ok(!words.includes(plain), words.join(' '));
  assert.deepEqual(keywordsFrom([]), []);
  assert.deepEqual(keywordsFrom(null), []);
  // Sixty different words of four letters; only sixteen are kept.
  const made = Array.from({ length: 60 }, (_, i) => `note about ${['a', 'b', 'c'][i % 3]}${['m', 'n', 'o', 'p'][Math.floor(i / 3) % 4]}${['r', 's', 't', 'u', 'v'][Math.floor(i / 12) % 5]}q and more`);
  assert.equal(new Set(made).size, 60);
  assert.equal(keywordsFrom(made).length, 16, 'at most sixteen');
  assert.equal(keywordsFrom(made).includes('about'), false);
});

test('the search engines are asked in turn; what several searches agreed on comes first; an engine that objects is left alone', async () => {
  const log = [];
  // Every search lists one page they all share, then four of its own.
  const shared = fakePage((q) => [['https://shared.bee/one', 'The same page every time'], ...WORTH_OPENING(q).slice(0, 4)]);
  const found = await discoverSites(shared, { queries: SEARCHES.slice(0, 3), engines: [ENGINES.bing, ENGINES.duckduckgo], index, owned: new Set(), taken: () => false, log: (line) => log.push(line), random: () => 0.1, sleep, now: ticker(), limit: 45 });
  assert.equal(found.searches, 3, 'one engine had enough for each search; the other was left in peace');
  assert.equal(found.candidates.length, 13);
  // First what every search agreed on; then the pages that hold most of their search's words
  // (three in "how to inspect a brood frame", two in "treating a hive for varroa", one in
  // "best veil for beginner beekeepers"); within those, by where the engine listed them.
  assert.deepEqual(
    found.candidates.map((c) => [c.seen, c.shared, c.rank, new URL(c.url).hostname]),
    [
      [3, 0, 0, 'shared.bee'],
      [1, 3, 1, 'hive0.bee'],
      [1, 3, 2, 'hive0.bee'],
      [1, 3, 3, 'hive1.bee'],
      [1, 3, 4, 'hive1.bee'],
      [1, 2, 1, 'hive0.bee'],
      [1, 2, 2, 'hive0.bee'],
      [1, 2, 3, 'hive1.bee'],
      [1, 2, 4, 'hive1.bee'],
      [1, 1, 1, 'hive0.bee'],
      [1, 1, 2, 'hive0.bee'],
      [1, 1, 3, 'hive1.bee'],
      [1, 1, 4, 'hive1.bee'],
    ],
  );
  assert.equal(found.declined.length, 0);
  assert.equal(shared.loaded.length, 3, 'three results pages were opened, and nothing else');

  // Enough is enough: a search stops once the limit of candidates is reached.
  const full = await discoverPages();
  assert.equal(full.searches, 4);
  assert.equal(full.candidates.length, 45);

  // Whatever the order, an engine that shows a bot check is asked once and then left alone.
  const check = fakePage(() => []);
  const read = check.evaluate;
  let bingReads = 0;
  check.evaluate = async (fn) => {
    if (fn.name === 'challengeProbe') return { title: 'Just a moment...', bodyText: '' };
    if (fn.name === 'bingResults') bingReads++;
    return read(fn);
  };
  const objected = await discoverSites(check, { queries: ['a search', 'another search', 'a third'], engines: [ENGINES.bing, ENGINES.duckduckgo], index, owned: new Set(), taken: () => false, log: (line) => log.push(line), random: () => 0.1, sleep, now: ticker(), limit: 45 });
  assert.deepEqual([...objected.declined].sort(), ['bing', 'duckduckgo']);
  assert.equal(bingReads, 0, 'the results were never read behind the check');
  assert.equal(objected.searches, 2, 'once each, then no more');
  // ...and one that simply cannot be read costs a line in the log, not the run.
  const touchy = fakePage(() => []);
  const readToo = touchy.evaluate;
  touchy.evaluate = async (fn) => {
    if (fn.name === 'bingResults') throw new Error('the page closed first');
    return readToo(fn);
  };
  const unreadable = await discoverSites(touchy, { queries: ['a search', 'another search'], engines: bing, index, owned: new Set(), taken: () => false, log: (line) => log.push(line), random: () => 0.1, sleep, now: ticker(), limit: 45 });
  assert.equal(unreadable.searches, 2);
  assert.equal(unreadable.candidates.length, 0);
  assert.deepEqual(unreadable.declined, []);
  assert.ok(log.some((line) => /Bing could not be read \(the visit failed \(the page closed first\)\)/.test(line)), log.join('\n'));

  async function discoverPages() {
    return discoverSites(fakePage(WORTH_OPENING), { queries: SEARCHES, engines: bing, index, owned: new Set(), taken: () => false, log: quiet, random: () => 0.1, sleep, now: ticker(), limit: 45 });
  }
});

test('pages are opened one by one and only the readable ones are kept; the browser is closed afterwards', async () => {
  const candidates = [
    'https://dead0.bee/notes/x-1', // HTTP 404
    'https://dead1.bee/notes/x-1', // HTTP 404
    'https://away2.bee/notes/x-0', // lands on another site
    'https://check3.bee/notes/x-0', // a bot check
    'https://empty4.bee/notes/x-1', // no title
    'https://hive0.bee/notes/x-0',
    'https://hive1.bee/notes/x-0',
    'https://hive2.bee/notes/x-1',
    'https://hive3.bee/notes/x-1',
    'https://hive4.bee/notes/x-0',
    'https://hive5.bee/notes/x-0',
    'https://hive5.bee/notes/x-1',
    'https://signin9.bee/notes/x-0', // asks to sign in
  ].map(candidate);
  let opened = 0;
  let closed = 0;
  const notes = [];
  const vetted = await vetSites(
    async () => (opened++, { page: fakePage(WORTH_OPENING), close: async () => void closed++ }),
    candidates,
    { index, draft: draft(), log: (line) => notes.push(line), shouldStop: () => false, random: () => 0.1, sleep, now: ticker() },
  );
  assert.deepEqual(
    vetted.kept.map((k) => k.url),
    candidates.slice(5, -1).map((c) => c.url),
  );
  assert.ok(vetted.kept.every((k) => k.title === 'Notes on keeping bees' && k.reason === null && k.engine === 'bing'));
  assert.deepEqual(
    Object.fromEntries(vetted.dropped.map((d) => [d.url, d.reason])),
    {
      'https://dead0.bee/notes/x-1': 'the site answered with HTTP 404',
      'https://dead1.bee/notes/x-1': 'the site answered with HTTP 404',
      'https://away2.bee/notes/x-0': 'sent to another site',
      'https://check3.bee/notes/x-0': 'the site showed a bot check (bot-check)',
      'https://empty4.bee/notes/x-1': 'no title',
      'https://signin9.bee/notes/x-0': 'the site asked to sign in first',
    },
  );
  assert.equal(vetted.opened, 13);
  assert.equal(opened, 1);
  assert.equal(closed, 1, 'the browser is closed when the checking is done');
  assert.equal(notes.length, 13, 'one line per page');
});

test('a result that is off the subject is opened only when too little else could be read', async () => {
  // What the searches are about: long enough to mean something, and not a word every search has.
  assert.deepEqual(topicWordsIn(['best moss for terrarium flooring', 'how to build a terrarium in a jar step by step', 'springtail cleanup crew']), ['terrarium', 'flooring', 'springtail', 'cleanup']);
  assert.deepEqual(topicWordsIn([]), []);
  // Seen on the real web: a search for "best moss for terrariums" had listed the dictionary entry for "best".
  assert.equal(acceptable('https://www.merriam-webster.com/dictionary/best', {}), false, 'a dictionary entry is never a candidate');

  const stray = ['https://plainnotes.bee/best', 'BEST | English meaning']; // nothing about bees in its address or its title
  const listing = (q, own) => [...WORTH_OPENING(q).slice(0, own), stray];
  const vet = async (own) => {
    const page = fakePage((q) => listing(q, own));
    const found = await discoverSites(page, { queries: ['how to inspect a brood frame'], engines: bing, index, owned: new Set(), taken: () => false, log: quiet, random: () => 0.1, sleep, now: ticker(), limit: 45 });
    assert.equal(found.offTopic, 1);
    assert.equal(found.candidates.at(-1).url, stray[0], 'it is ranked after everything on the subject');
    const vetted = await vetSites(async () => ({ page, close: async () => {} }), found.candidates, { index, draft: draft(), log: quiet, shouldStop: () => false, random: () => 0.1, sleep, now: ticker() });
    return { vetted, loaded: page.loaded.slice(1) }; // (the first load is the results page)
  };
  // Six pages on the subject is too few for a persona: the stray one is opened, last.
  const few = await vet(6);
  assert.equal(few.vetted.kept.length, 7);
  assert.equal(few.vetted.kept.at(-1).url, stray[0]);
  assert.equal(few.loaded.at(-1), stray[0]);
  // Twelve is plenty: it is not opened at all.
  const plenty = await vet(12);
  assert.equal(plenty.vetted.kept.length, 12);
  assert.equal(plenty.loaded.includes(stray[0]), false);
  // A page several different searches agree on is on the subject whatever its address says.
  const agreed = fakePage((q) => [stray, ...WORTH_OPENING(q).slice(0, 4)]);
  const several = await discoverSites(agreed, { queries: SEARCHES.slice(0, 3), engines: bing, index, owned: new Set(), taken: () => false, log: quiet, random: () => 0.1, sleep, now: ticker(), limit: 45 });
  assert.equal(several.candidates[0].url, stray[0]);
  assert.equal(several.offTopic, 0);
});

test('among pages on the subject, those that hold more of it come first; then pages written for search engines; a copy of another page is left for last', async () => {
  // Seen on the box: a bicycle restorer's searches had listed a page of thrift shops (it shared "vintage")
  // and a "2026 complete step-by-step guide", ahead of plainer pages that were wholly on the subject.
  const full = ['https://cyclingnotes.bee/how-to-inspect-a-brood-frame', 'How to inspect a brood frame'];
  const thin = ['https://thrift.bee/chicagos-best-brood-and-thrift-shops', "Chicago's best brood and thrift shops"];
  const loud = ['https://cyclingarchives.bee/how-to-inspect-a-brood-frame-2026-complete-step-by-step-guide', 'How to Inspect a Brood Frame: 2026 Complete Step-by-Step Guide'];
  const find = async (listing) => discoverSites(fakePage(() => listing), { queries: ['how to inspect a brood frame'], engines: [ENGINES.bing], index, owned: new Set(), taken: () => false, log: quiet, random: () => 0.1, sleep, now: ticker(), limit: 45 });
  const names = (found) => found.candidates.map((c) => new URL(c.url).hostname);
  const ranked = await find([loud, thin, full]);
  assert.deepEqual(names(ranked), ['cyclingnotes.bee', 'cyclingarchives.bee', 'thrift.bee']);
  assert.deepEqual(ranked.candidates.map((c) => c.shared), [3, 3, 1]);
  assert.equal(ranked.offTopic, 0, 'a page that shares one word may still be on the subject: it is only opened later');
  // The same title under a second address is the same article: opened only if too little else could be read.
  const copy = ['https://parkingday.bee/copied', full[1]];
  assert.deepEqual(names(await find([full, copy])), ['cyclingnotes.bee', 'parkingday.bee']);
  assert.equal((await find([full, copy])).offTopic, 1);
  assert.equal((await find([full, ['https://other.bee/another', 'How to inspect a brood frame with a different ending altogether']])).offTopic, 0, 'a title that only starts the same way is another article');
});

test('where the persona\'s own name fits enough of the pages, a page that holds none of its words is opened last', async () => {
  // Seen on the box: a "French Bicycle Connoisseur" whose searches were about identifying and valuing
  // was given pages on antique prints and costume jewelry, which are identified and valued too.
  const bicycles = Array.from({ length: 9 }, (_, h) => [`https://shop${h}.bee/french-bicycle/hub-${h}`, `Overhauling a French bicycle hub, part ${h}`]);
  const others = [
    ['https://prints.bee/identify-vintage-prints-value', 'How to identify vintage prints and value them'],
    ['https://jewelry.bee/unsigned-vintage-jewelry', 'Identifying unsigned vintage jewelry'],
  ];
  const page = fakePage(() => [...others, ...bicycles]);
  const queries = ['how to identify vintage things and their value', 'french bicycle hub overhaul guide'];
  const find = (anchors) => discoverSites(page, { queries, engines: [ENGINES.bing], index, owned: new Set(), taken: () => false, log: quiet, random: () => 0.1, sleep, now: ticker(), limit: 45, anchors });
  const hosts = (found) => found.candidates.map((c) => new URL(c.url).hostname);
  const named = await find(['french', 'bicycle', 'connoisseur']);
  assert.equal(named.offTopic, 2);
  assert.deepEqual(hosts(named).slice(-2).sort(), ['jewelry.bee', 'prints.bee'], 'both share words with the searches, and neither with the name');
  assert.ok(named.candidates.slice(0, 9).every((c) => c.named));
  // A name that fits none of the pages is no anchor: a "Beekeeper" is not left with nothing because no page says "beeke".
  const none = await find(['connoisseur']);
  assert.equal(none.offTopic, 0);
  assert.deepEqual(hosts(none).filter((h) => h === 'jewelry.bee' || h === 'prints.bee').sort(), ['jewelry.bee', 'prints.bee'], 'they share words with the searches, so they are candidates like any other');
  // Too few named pages to make a persona of: the rule stands back.
  const few = await discoverSites(fakePage(() => [...others, ...bicycles.slice(0, 5)]), { queries, engines: [ENGINES.bing], index, owned: new Set(), taken: () => false, log: quiet, random: () => 0.1, sleep, now: ticker(), limit: 45, anchors: ['french', 'bicycle'] });
  assert.equal(few.offTopic, 0);
  // What counts as the same word.
  assert.deepEqual(anchorsOf({ name: 'Vintage Bicycle Restorer' }, ''), ['vintage', 'bicycle', 'restorer']);
  assert.deepEqual(anchorsOf({ name: 'Weekend Maker' }, 'sourdough bread'), ['weekend', 'maker', 'sourdough', 'bread']);
  for (const [a, b] of [['restores', 'restoration'], ['hike', 'hiking'], ['beekeeping', 'beekeeper'], ['bake', 'baking'], ['bicycles', 'bicycle']]) assert.equal(sameFamily(a, b), true, `${a} / ${b}`);
  for (const [a, b] of [['restores', 'restringing'], ['vintage', 'clothing'], ['bike', 'bicycle']]) assert.equal(sameFamily(a, b), false, `${a} / ${b}`);
});

test('a run asks the model once per persona, opens only what the engines listed, and keeps only what could be read', async (t) => {
  const dir = tmpDir(t);
  const stateFile = path.join(dir, 'personas.json');
  const store = createStore({ catalog: smallCatalog(), stateFile });
  const asked = [];
  const ai = { model: 'stand-in', chat: async (ask) => (asked.push(ask), answer(draft())) };
  const pages = [];
  let browsers = 0;
  const open = async () => {
    browsers++;
    const page = fakePage(WORTH_OPENING);
    pages.push(page);
    return { page, close: async () => {} };
  };
  const log = [];
  const report = await forge({ ai, store, open, index, brief: '  beekeeping  ', log: (line) => log.push(line), random: () => 0.1, sleep, now: ticker() });

  // The model was told what it is for, what exists already, and the brief, and nothing else.
  assert.equal(asked.length, 1);
  assert.equal(asked[0].system, SYSTEM);
  assert.match(asked[0].system, /Never write web addresses/);
  assert.match(asked[0].user, /The brief: "beekeeping"\./);
  assert.match(asked[0].user, /- Home Baker: Bakes on weekends\./);
  assert.ok(!/forge|\.js|http|beekeeper/i.test(asked[0].user.replace('beekeeping', '')), 'no file, no address and no hint of the answer goes to the model');

  assert.equal(report.drafted, 1);
  assert.equal(report.created.length, 1);
  assert.equal(report.created[0].name, 'Beekeeper');
  assert.equal(report.created[0].sites.length, 12);
  assert.deepEqual(report.created[0].sites.map((u) => new URL(u).hostname).sort(), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5].map((h) => `hive${h}.bee`), 'no site more than twice');
  assert.equal(report.opened, 12, 'the twelve that were kept are all that were opened');
  assert.equal(report.searches, 4, 'a dozen pages per search: four searches were enough');
  assert.equal(report.stoppedEarly, false);
  assert.equal(report.model, 'stand-in');
  const loaded = pages.flatMap((p) => p.loaded);
  assert.ok(!loaded.some((u) => /doubleclick|youtube|plain\.example/.test(u)), 'the advertisement, the platform and the plain page were never opened');
  assert.equal(loaded.length, 4 + 12);
  assert.ok(log.some((line) => /made Beekeeper: 12 sites, 9 searches\. It is switched off\./.test(line)), log.join('\n'));

  // It is in the list with everything a written persona has, and it is off.
  const listed = store.list().find((p) => p.custom);
  assert.equal(listed.id, 'beekeeper');
  assert.equal(listed.enabled, false);
  assert.equal(listed.made.model, 'stand-in');
  assert.equal(listed.made.brief, 'beekeeping');
  assert.equal(listed.made.opened, 12);
  assert.deepEqual(listed.searches, SEARCHES);
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(saved.custom.length, 1);
  assert.equal(saved.custom[0].defaultOn, false);
  assert.equal(saved.custom[0].sensitive, false);
  assert.equal(saved.enabled.beekeeper, false);
  assert.equal(browsers, 2, 'one browser to look for sites, one to check them');
  assert.equal(store.owns(report.created[0].sites[0]), true);

  // A model that offers a name already taken adds nothing; with no browser, that is said too.
  const again = await forge({ ai, store, open: null, index, brief: 'x', random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.deepEqual(again.created, []);
  assert.deepEqual(again.dropped.map((d) => `${d.name}: ${d.reason}`), ['Beekeeper: a persona already has that name']);
  const falconer = { model: 'stand-in', chat: async () => answer(draft({ name: 'Falconer' })) };
  const noBrowser = await forge({ ai: falconer, store, open: null, index, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.deepEqual(noBrowser.skipped.map((s) => `${s.name}: ${s.reason}`), ['Falconer: Emanate could not find Google Chrome or Microsoft Edge to look for sites with']);
});

test('several personas are made in one run, each told about the ones before, and no two of them share a site', async (t) => {
  const store = createStore({ catalog: smallCatalog(), stateFile: path.join(tmpDir(t), 'personas.json') });
  const asked = [];
  // The third keeps offering a name that is taken: asked again, twice, then given up on.
  const names = ['Beekeeper', 'Falconer', 'Beekeeper', 'Beekeeper', 'Beekeeper'];
  const ai = { model: 'stand-in', chat: async (ask) => (asked.push(ask), answer(draft({ name: names.shift() }))) };
  const report = await forge({ ai, store, open: async () => ({ page: fakePage(WORTH_OPENING), close: async () => {} }), index, count: 3, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(asked.length, 5);
  assert.equal(report.asked, 5);
  assert.match(asked[1].user, /- Beekeeper: Keeps two hives/, 'the second is told about the first');
  assert.match(asked[2].user, /- Falconer: Keeps two hives/, 'the third about both');
  assert.match(asked[3].user, /"Beekeeper" could not be used: a persona already has that name\./, 'and then why its answer was no good');
  assert.deepEqual(report.dropped.map((d) => `${d.name}: ${d.reason}`), ['Beekeeper: a persona already has that name']);
  // The stand-in engines list pages on the same six sites for every search, so the second finds only sites taken.
  assert.deepEqual(report.created.map((c) => c.name), ['Beekeeper']);
  assert.deepEqual(report.skipped.map((s) => `${s.name}: ${s.reason}`), ['Falconer: only 0 of 8 sites passed the check (0 opened, 0 did not)']);
  assert.equal(report.requested, 3);
  assert.equal(report.drafted, 2);
  assert.equal(store.list().filter((p) => p.custom).length, 1);
  assert.equal(store.all().filter((p) => p.made).length, 1);
});

test('a draft whose searches do not lead to enough readable pages is not made, and nothing of it is kept', async (t) => {
  const dir = tmpDir(t);
  const store = createStore({ catalog: smallCatalog(), stateFile: path.join(dir, 'personas.json') });
  const ai = { model: 'stand-in', chat: async () => answer(draft()) };
  const report = await forge({ ai, store, open: async () => ({ page: fakePage(() => FIVE_GOOD), close: async () => {} }), index, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.deepEqual(report.created, []);
  assert.deepEqual(report.skipped.map((s) => s.reason), ['only 5 of 8 sites passed the check (12 opened, 7 did not)']);
  assert.equal(report.opened, 12);
  assert.equal(store.list().filter((p) => p.custom).length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'personas.json')), false, 'nothing was written to the persona state');
});

test('a dry run writes the people and starts no browser; a model that fails is reported, not thrown; stopping stops', async (t) => {
  const store = createStore({ catalog: smallCatalog(), stateFile: path.join(tmpDir(t), 'personas.json') });
  let browsers = 0;
  const open = async () => void browsers++;
  const dry = await forge({ ai: { model: 'stand-in', chat: async () => '```json\n' + answer(draft()) + '\n```' }, store, open, index, dryRun: true, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(browsers, 0);
  assert.deepEqual(dry.drafts.map((d) => [d.id, d.name, d.searches.length]), [['beekeeper', 'Beekeeper', SEARCHES.length]]);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.opened, 0);
  assert.equal(store.list().filter((p) => p.custom).length, 0);

  const failing = await forge({ ai: { model: 'stand-in', chat: async () => { throw new Error('the AI server did not answer in time'); } }, store, open, index, count: 3, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.deepEqual(failing.dropped, [{ name: null, reason: 'the AI server did not answer in time' }]);
  assert.equal(failing.drafted, 0);

  const refused = await forge({ ai: { model: 'stand-in', chat: async () => answer(draft({ name: 'Cancer Survivor', blurb: 'Reads about recovery.' })) }, store, open, index, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.deepEqual(refused.dropped.map((d) => `${d.name}: ${d.reason}`), ['Cancer Survivor: about something intimate (health)']);
  assert.equal(browsers, 0, 'no browser was started for a draft that was refused');

  // Stopping between the model and the sites: the draft is left alone and nothing is opened.
  let stop = false;
  const early = await forge({ ai: { model: 'stand-in', chat: async () => { stop = true; return answer(draft()); } }, store, open, index, count: 2, shouldStop: () => stop, random: () => 0.1, sleep, now: ticker(), log: quiet });
  assert.equal(early.drafted, 1);
  assert.equal(early.stoppedEarly, true);
  assert.deepEqual(early.skipped.map((s) => s.reason), ['stopped before its sites were looked for']);
  assert.equal(browsers, 0);

  // Stopping part-way through the checks: what was checked is reported as too few, and kept nowhere.
  let opens = 0;
  let loads = 0;
  let checking = false;
  const midway = await forge({
    ai: { model: 'stand-in', chat: async () => answer(draft()) },
    store,
    index,
    shouldStop: () => checking && loads >= 3,
    random: () => 0.1,
    sleep,
    log: quiet,
    open: async () => {
      // The first browser looks for sites; the second (and any after a dead page) checks them.
      const checkingBrowser = ++opens >= 2;
      const page = fakePage(WORTH_OPENING);
      const go = page.goto;
      page.goto = async (url) => {
        if (checkingBrowser) {
          checking = true;
          loads++;
        }
        return go(url);
      };
      return { page, close: async () => {} };
    },
  });
  assert.equal(midway.created.length, 0);
  assert.match(midway.skipped[0].reason, /stopped early: only 3 of 8 sites had been checked/);
  assert.equal(midway.stoppedEarly, true);
  assert.equal(midway.opened, 3);
  assert.equal(store.list().filter((p) => p.custom).length, 0);
});

test('made personas live in the persona state under the same rules as the written ones', (t) => {
  const dir = tmpDir(t);
  const stateFile = path.join(dir, 'personas.json');
  const store = createStore({ catalog: smallCatalog(), stateFile });
  assert.equal(store.owns('https://baking.test/page-0'), true);
  assert.equal(store.owns('https://made.test/page-0'), false);

  assert.throws(() => store.addPersona(plain({ urls: eight('made.test').slice(0, 7) })), /urls: at least 8 needed/);
  assert.throws(() => store.addPersona(plain({ urls: [...eight('made.test').slice(0, 7), 'https://baking.test/page-0'] })), /already belongs to "home-baker"/);
  assert.throws(() => store.addPersona(plain({ urls: [...eight('made.test').slice(0, 7), 'http://plain.test/'] })), /must use https/);
  assert.throws(() => store.addPersona(plain({ userAgent: 'x' })), /may not describe a browser/);
  assert.throws(() => store.addPersona(plain({ id: 'home-baker' })), /duplicate "home-baker"/);
  assert.throws(() => store.addPersona(plain({ pack: 'deluxe' })), /must be one of/);
  assert.throws(() => store.addPersona(null), /not a persona/);
  assert.equal(fs.existsSync(stateFile), false, 'nothing was saved by a refused persona');

  const made = store.addPersona(plain({ defaultOn: true, sensitive: true }));
  assert.equal(made.defaultOn, false, 'whatever it arrived as, it is off');
  assert.equal(made.sensitive, false);
  assert.equal(store.isEnabled('made-one'), false);
  assert.equal(store.owns('https://made.test/page-0'), true);
  const listed = store.list().find((p) => p.id === 'made-one');
  assert.equal(listed.custom, true);
  assert.equal(listed.pack, 'everyday');
  assert.equal(store.get('made-one').name, 'Made One');
  assert.equal(store.all().length, 2);
  assert.throws(() => store.addPersona(plain()), /"made-one" was already made/);
  // It behaves like any other: switched on, given a site, sites picked for a session.
  store.setEnabled('made-one', true);
  store.addUrl('made-one', 'https://extra.test/guide');
  assert.throws(() => store.addUrl('made-one', 'https://baking.test/page-1'), /already belongs to another persona/);
  assert.throws(() => store.addUrl('home-baker', 'https://made.test/page-1'), /already belongs to another persona/);
  store.pickSessionUrls('made-one', { minLandings: 3, maxLandings: 3 });
  store.recordOutcome('made-one', 'https://extra.test/guide', false, 'HTTP 500');
  store.recordOutcome('home-baker', 'https://baking.test/page-0', false, 'HTTP 500');

  // All of it is still there next time.
  const again = createStore({ catalog: smallCatalog(), stateFile });
  assert.equal(again.isEnabled('made-one'), true);
  assert.deepEqual(again.list().find((p) => p.id === 'made-one').urls.map((u) => u.url).length, 9);
  assert.equal(again.list().find((p) => p.id === 'made-one').urls.find((u) => u.url === 'https://extra.test/guide').strikes, 1);

  // Taking it away takes its site history with it, and only its.
  again.removePersona('made-one');
  assert.equal(again.get('made-one'), null);
  assert.equal(again.owns('https://made.test/page-0'), false);
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(saved.custom.length, 0);
  assert.equal(saved.urls['https://extra.test/guide'], undefined);
  assert.equal(saved.urls['https://baking.test/page-0'].strikes, 1, "the written persona's own site history is untouched");
  assert.throws(() => again.removePersona('home-baker'), /is one of Emanate's own personas/);
  assert.throws(() => again.removePersona('no-such-persona'), /is one of Emanate's own personas/);

  // Starting over forgets what was learned, and keeps what was made.
  const third = createStore({ catalog: smallCatalog(), stateFile });
  third.addPersona(plain({ id: 'kept-one', urls: eight('kept.test') }));
  third.setEnabled('kept-one', true);
  third.forgetLearning();
  const fourth = createStore({ catalog: smallCatalog(), stateFile });
  assert.equal(fourth.get('kept-one').name, 'Made One');
  assert.equal(fourth.isEnabled('kept-one'), false, 'off, like everything else after a fresh start');

  // A made persona that has gone wrong on disk is left out, quietly, and the rest still load.
  const broken = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  broken.custom.push(plain({ id: 'broken-one', urls: ['https://a.test/1'] }), plain({ id: 'clashing-one', urls: eight('kept.test') }));
  fs.writeFileSync(stateFile, JSON.stringify(broken));
  const fifth = createStore({ catalog: smallCatalog(), stateFile });
  assert.deepEqual(fifth.all().map((p) => p.id), ['home-baker', 'kept-one']);
  assert.equal(fifth.save === undefined, true, 'nothing outside the store can write the file');
});

test('the runtime refuses to make personas until the AI server is set, keeps one thing using the browser at a time, and takes a made persona away with its profile', async (t) => {
  const dir = tmpDir(t);
  const runtime = createRuntime({ dataDir: dir, log: quiet, random: () => 0.1, sleep, now: ticker() });
  await assert.rejects(runtime.forge({ brief: 'x' }), /No AI server is set/);
  runtime.settings.patch({ ai: { baseUrl: 'http://192.0.2.1:9' } });
  await assert.rejects(runtime.forge({ brief: 'x', dryRun: true }), /No model is named/);
  runtime.settings.patch({ ai: { model: 'stand-in' } });
  assert.equal(runtime.hasAiKey(), false);
  await assert.rejects(runtime.forge({ brief: 'x', dryRun: true, pack: 'deluxe' }), /The pack must be "everyday" or "high-value", not "deluxe"\./);

  // The key may come from the environment instead of the settings file.
  const standIn = await startStandInAi({ key: 'from-env', answer: answer(draft()) });
  t.after(standIn.close);
  process.env.EMANATE_AI_KEY = 'from-env';
  t.after(() => delete process.env.EMANATE_AI_KEY);
  runtime.settings.patch({ ai: { baseUrl: standIn.origin } });
  assert.equal(runtime.hasAiKey(), true);
  assert.equal(runtime.settings.get().ai.apiKey, '', 'and is not in the settings');
  const checked = await runtime.checkAi();
  assert.equal(checked.ok, true);
  assert.equal(checked.state, 'loaded');
  assert.match(checked.message, /"stand-in" is ready: it answered in \d+\.\d s\./);
  assert.equal(standIn.requests[0].headers.authorization, 'Bearer from-env');
  // (The stand-in answers every question with a persona, even the check's.)

  // While personas are being made, nothing else may use the browser.
  let release = null;
  standIn.answerWith(() => new Promise((resolve) => (release = () => resolve(answer(draft())))));
  const run = runtime.forge({ brief: 'x', dryRun: true });
  // (The runtime looks for the browser before it starts, so give it a moment to get as far as the model.)
  for (let waited = 0; release === null && waited < 10000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(release !== null, true, 'the model has been asked');
  assert.equal(runtime.isBusy(), true);
  await assert.rejects(runtime.forge({ brief: 'y', dryRun: true }), /already being made/);
  await assert.rejects(runtime.runEffectProbe(), /personas are being made/);
  await assert.rejects(runtime.runPriceCheck(), /personas are being made/);
  assert.throws(() => runtime.removePersona('knitter'), /wait until nothing is running/);
  release();
  assert.equal((await run).drafted, 1);
  assert.equal(runtime.isBusy(), false);

  // A made persona is removed with its profile; one of Emanate's own is not removed at all.
  runtime.store.addPersona(plain({ made: { at: new Date().toISOString(), brief: '', model: 'stand-in' } }));
  fs.mkdirSync(path.join(dir, 'profiles', 'made-one'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'profiles', 'knitter'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'profiles', 'made-one', 'history'), 'x');
  const interests = runtime.probeConfig().interests['made-one'];
  assert.deepEqual(interests.domains, ['made.test']);
  for (const word of ['brood', 'beekeepers']) assert.ok(interests.keywords.includes(word), interests.keywords.join(' '));
  runtime.removePersona('made-one');
  assert.equal(runtime.store.get('made-one'), null);
  assert.equal(fs.existsSync(path.join(dir, 'profiles', 'made-one')), false, 'its browser profile went with it');
  assert.equal(fs.existsSync(path.join(dir, 'profiles', 'knitter')), true, 'and nothing else did');
  assert.throws(() => runtime.removePersona('knitter'), /is one of Emanate's own personas and cannot be removed/);
  assert.throws(() => runtime.removePersona('no-such-persona'), /unknown persona "no-such-persona"/);
  assert.equal(MIN_URLS, 8);
  assert.equal(MOST_SITES, 14);
});
