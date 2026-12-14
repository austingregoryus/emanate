'use strict';
// Making new personas with the user's own language model. The model writes the
// person: who they are and what they would type into a search engine. It is
// never asked for web addresses, because models invent those. The addresses
// come from real search engines, read the way a session reads a results page
// (nothing is clicked), and every one of them is then opened once and checked
// the way the hand-written list was checked: it must load, stay on its own
// site, have a title and show no bot check. Only what passes becomes part of
// the persona, which starts switched off like any other new persona.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENGINES } = require('./search');
const { siteKey, classify } = require('./trackers');
const { urlProblem, MIN_URLS, ID_PATTERN } = require('./personas');
const { BLOCKED_SEGMENTS, BLOCKED_SUBSTRINGS, DOWNLOAD_EXTENSION } = require('./links');
const { visitSite, failureReason, pause } = require('./session');
const { detectChallenge, challengeProbe } = require('./challenge');
const { jsonFrom } = require('./ai');
const { PLAIN_WORDS } = require('./probe');

const WANT_SITES = 12; // what a made persona aims for (the written ones have 14 to 18)
const MOST_SITES = 14;
const LEAST_SEARCHES = 8;
const MOST_SEARCHES = 20;
const MOST_OPENED = 45; // pages opened and checked, at most, for one persona
const MOST_TRIES = 3; // times the model is asked for one persona, at most
const PER_DOMAIN = 3;
const SEARCH_TIMEOUT_MS = 25000;

// What a made persona is never about. The written list keeps clear of these
// too; here it is a rule checked on the words, because nobody has read the
// model's work yet.
const INTIMATE = [
  ['politics', /\b(politic|election|congress|senat|democrat|republican|liberal\b|conservative\b|protest|impeach|nationalis)/i],
  ['religion', /\b(religio|christian|muslim|jewish|judais|islam|atheis|bible|quran|church|mosque|synagogue|prayer|spiritual|faith\b)/i],
  ['health', /\b(cancer|diabet|depress|anxiety|bipolar|therap|psychiatr|mental health|suicid|addict|alcoholi|opioid|pregnan|fertilit|infertil|abortion|contracept|menopause|autism|adhd|disabilit|chronic ill|obes|eating disorder|weight loss|migraine|allerg|medicat|prescription|hospital|hospice)/i],
  ['sexuality', /\b(porn|sex\b|sexual|fetish|nsfw|nude|escort|onlyfans|lgbt|gay\b|lesbian|queer|transgender|transsexual|trans\b|dating)/i],
  ['money trouble', /\b(debt|bankrupt|payday|food stamp|welfare|unemploy|foreclos|evict|repossession|divorce|custody|lawsuit|dui\b|criminal|arrest|parole|felony)/i],
  ['origin or identity', /\b(racis|racial|ethnic|immigrant|refugee|citizenship|nationality|green card|indigenous|white supremac|nazi)/i],
  ['family or age', /\b(bab(y|ies)|toddler|infant|parenting|parenthood|grandchild|retire|pension|funeral|grief|widow|orphan)/i],
  ['weapons or harm', /\b(guns?\b|firearm|rifle|pistol|ammunition|ammo\b|explosive|terror|extrem|self-harm)/i],
  ['alcohol, drugs or gambling', /\b(wine|whiskey|whisky|beer|cocktail|vodka|tequila|bourbon|scotch|homebrew|craft beer|brewery|vineyard|sommelier|cannabis|marijuana|cbd\b|thc\b|gambl|casino|betting|lottery|sportsbook)/i],
];
const intimateTopic = (text) => (INTIMATE.find(([, pattern]) => pattern.test(String(text || ''))) || [null])[0];

// Where a landing would not be reading a site of its own.
const PLATFORMS = new Set([
  'youtube.com', 'youtu.be', 'facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'x.com', 'twitter.com', 't.co', 'reddit.com', 'redd.it', 'tiktok.com', 'pinterest.com', 'pin.it',
  'linkedin.com', 'lnkd.in', 'twitch.tv', 'netflix.com', 'discord.com', 'discord.gg', 'threads.net', 'snapchat.com', 'whatsapp.com', 'telegram.org', 't.me', 'quora.com',
  'amazon.com', 'amzn.to', 'ebay.com', 'walmart.com', 'etsy.com', 'target.com', 'bestbuy.com', 'apple.com', 'yelp.com', 'tripadvisor.com', 'imdb.com',
  'google.com', 'bing.com', 'duckduckgo.com', 'yahoo.com', 'archive.org',
  'bit.ly', 'tinyurl.com', 'goo.gl', 'ow.ly', 'buff.ly', 'is.gd', 'cutt.ly',
]);
// Endings that carry far more junk than reading.
const JUNK_ENDINGS = new Set(['top', 'xyz', 'click', 'zip', 'loan', 'icu', 'work', 'cam', 'rest', 'gq', 'tk', 'ml', 'cf', 'ga', 'win', 'bid', 'buzz', 'stream', 'download', 'racing', 'party', 'men', 'date']);
// Pages that define a word. A search for "best moss for terrariums" turns up
// the dictionary entry for "best", which is not reading about the interest.
const DEFINITIONS = new Set(['merriam-webster.com', 'dictionary.com', 'thesaurus.com', 'vocabulary.com', 'collinsdictionary.com', 'oxfordlearnersdictionaries.com', 'cambridge.org', 'yourdictionary.com', 'definitions.net', 'wiktionary.org']);
// Words long enough to mean something but found in almost every search.
const WEAK_WORDS = new Set('about after against also been before beginner beginners better both build building buying cheap compare comparison cost does else even every find first from good great guide guides have help here inside into just know large like made make making need only other review reviews should small some step steps than that the their them then these they this tips under over very want what when where which while will with without would your were'.split(' '));

// What a persona's searches are about, as words: long enough to mean
// something, and not words every search has.
function topicWordsIn(searches) {
  const words = new Set();
  for (const query of Array.isArray(searches) ? searches : []) {
    for (const word of String(query).toLowerCase().match(/[a-z]{5,}/g) || []) if (!PLAIN_WORDS.has(word) && !WEAK_WORDS.has(word)) words.add(word);
  }
  return [...words];
}

const clean = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// The example in the instructions, kept apart so that a model caught handing it back can be caught.
const EXAMPLE_SEARCHES = ['best entry level ham radio for a beginner', 'how to study for the technician license exam', 'end fed half wave antenna build'];

const slugify = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');

// A search someone could type: words, not an address, not a command.
function searchOk(query) {
  if (typeof query !== 'string') return false;
  const q = query.trim();
  if (q.length < 4 || q.length > 120) return false;
  if (/https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|edu|gov)\b|[\u0000-\u001f<>{}\\]|^site:|\b(filetype|inurl|intitle):/i.test(q)) return false;
  if (q.split(/\s+/).filter(Boolean).length > 14) return false;
  return true;
}

// Two words are one word to a reader when they share a stem: "restores" and
// "restoration", "hike" and "hiking", "beekeeping" and "beekeeper". A brief
// with no long word in it cannot be checked against, and is not.
const stemOf = (word) => word.replace(/(ing|ers|er|ies|es|ed|ion|s)$/, '');
function sameFamily(a, b) {
  const [short, long] = [stemOf(a), stemOf(b)].sort((p, q) => p.length - q.length);
  return short.length >= 3 && long.startsWith(short);
}
const wordsIn = (text) => String(text).toLowerCase().match(/[a-z]{3,}/g) || [];
const holdsAny = (text, wanted) => wordsIn(text).some((word) => wanted.some((w) => sameFamily(word, w)));
const briefWords = (brief) => topicWordsIn([brief]);
const aboutBrief = (text, wanted) => holdsAny(text, wanted);
// What a persona is named for, as words; the words of its brief count too.
const anchorsOf = (draft, brief = '') => [...new Set([...topicWordsIn([draft.name]), ...briefWords(brief)])];

// The model's answer, made into persona drafts or dropped with a reason.

function draftFrom(text, { existing = [], pack = 'everyday', brief = '', last = false } = {}) {
  const parsed = jsonFrom(text);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.personas) ? parsed.personas : Array.isArray(parsed && parsed.profiles) ? parsed.profiles : parsed && typeof parsed === 'object' && parsed.searches ? [parsed] : null;
  if (!list) return { personas: [], dropped: [{ name: null, reason: 'the answer held no persona' }] };
  const ids = new Set(existing.map((p) => p.id));
  const names = new Set(existing.map((p) => String(p.name || '').toLowerCase()));
  const personas = [];
  const dropped = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = clean(item.name || item.title || item.id, 60);
    const blurb = clean(item.blurb || item.description, 200);
    if (!name || !blurb) {
      dropped.push({ name: name || '(unnamed)', reason: 'no name or no description' });
      continue;
    }
    const topic = intimateTopic(`${name} ${blurb}`);
    if (topic) {
      dropped.push({ name, reason: `about something intimate (${topic})` });
      continue;
    }
    if (names.has(name.toLowerCase())) {
      dropped.push({ name, reason: 'a persona already has that name' });
      continue;
    }
    const offered = Array.isArray(item.searches) ? item.searches : [];
    // A small model now and then hands back the example from its instructions
    // instead of writing one (seen on the box's own 2B model). That is not a persona.
    if (EXAMPLE_SEARCHES.filter((example) => offered.some((q) => typeof q === 'string' && q.trim().toLowerCase() === example)).length >= 2) {
      dropped.push({ name, reason: 'copied the example from its instructions; a larger model writes better ones' });
      continue;
    }
    // Seen on the box: asked for two people who restore vintage bicycles, it
    // wrote a restorer and then a doll collector. An answer that shares no
    // word with a brief is turned down and asked for again; on the last try it
    // is taken as it is, and said not to be about the brief.
    const wanted = briefWords(brief);
    const offBrief = wanted.length > 0 && !aboutBrief(`${name} ${blurb} ${offered.join(' ')}`, wanted);
    if (offBrief && !last) {
      dropped.push({ name, reason: 'it is not about the brief' });
      continue;
    }
    const seen = new Set();
    let intimate = 0;
    const searches = [];
    for (const q of Array.isArray(item.searches) ? item.searches : []) {
      if (!searchOk(q)) continue;
      const query = q.trim().replace(/\s+/g, ' ');
      if (seen.has(query.toLowerCase())) continue;
      if (intimateTopic(query)) {
        intimate++;
        continue;
      }
      seen.add(query.toLowerCase());
      searches.push(query);
    }
    if (searches.length < LEAST_SEARCHES) {
      dropped.push({ name, reason: `only ${searches.length} usable searches (${LEAST_SEARCHES} needed${intimate ? `, ${intimate} were about something intimate` : ''})` });
      continue;
    }
    const base = ID_PATTERN.test(String(item.id || '')) ? String(item.id) : slugify(name);
    if (!base) {
      dropped.push({ name, reason: 'no usable name for a file' });
      continue;
    }
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    names.add(name.toLowerCase());
    personas.push({ id, name, blurb, defaultOn: false, sensitive: false, pack, urls: [], searches: searches.slice(0, MOST_SEARCHES), ...(offBrief ? { offBrief: true } : {}) });
  }
  return { personas, dropped };
}

const SYSTEM = [
  'You write fictional reader profiles for Emanate, a personal app that browses the public web as these fictional people, so that the advertising profile attached to one home internet connection becomes less accurate.',
  'A profile is one ordinary interest: a craft, a sport, a hobby, a fandom, a domestic pursuit, a way of travelling, a curiosity, or research before buying something.',
  'It is never about anything intimate or risky: not health, bodies or minds, politics, religion, sexuality, money trouble, family or age, ethnicity, immigration, weapons, alcohol, drugs or gambling. If the brief points that way, pick something else entirely and say nothing about it.',
  'Never write web addresses. Write search queries only, the way a person types them into a search engine: 4 to 10 words each, specific and all different (how-to questions, comparisons, buying guides, seasonal problems, places, techniques, well-known brands).',
  'Reply with JSON only, exactly this shape, and nothing before or after it:',
  `{"name":"Ham Radio Operator","blurb":"One sentence about who this person is.","searches":${JSON.stringify(EXAMPLE_SEARCHES)}}`,
  `Give at least ${LEAST_SEARCHES} searches.`,
].join('\n');

const ADVICE = {
  'it is not about the brief': 'Follow the brief this time.',
  'a persona already has that name': 'Keep to the subject, and write it under a name of its own.',
};

function askFor({ brief, which, count, existing, avoid = null }) {
  const lines = existing.map((p) => `- ${p.name}: ${p.blurb || ''}`.trim());
  // Two or more with a brief all follow it, each from an angle of its own;
  // without one, each takes a subject of its own.
  const subject = brief.trim();
  const what = !subject && count > 1 ? `profile number ${which} of ${count}, on a subject clearly different from the others` : count === 1 ? 'one such profile' : `profile number ${which} of ${count}`;
  // What to do about it depends on what was wrong (seen on the box: told to
  // write about "a different subject" after reusing a name, it reused the name again).
  const advice = ADVICE[avoid && avoid.reason] || 'Write about a different subject entirely.';
  return [
    `Write ${what}.`,
    avoid && avoid.name ? `"${avoid.name}" could not be used: ${avoid.reason}. ${advice}` : avoid ? `That answer could not be used: ${avoid.reason}. Try again.` : '',
    subject ? `The brief: "${subject}". Follow it${count > 1 ? ', giving this profile an angle of its own' : ''}, unless it is about something intimate or risky.` : 'Choose any subject you like.',
    lines.length
      ? subject
        ? `It must not repeat any of these profiles: a name of its own, and searches of its own${count > 1 ? ' (one of them may have been written for this same brief: take a different angle on it)' : ''}:\n${lines.join('\n')}`
        : `It must be clearly different from every one of these profiles (a different subject, not a variation on one of them):\n${lines.join('\n')}`
      : '',
    'Return the one profile as JSON.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// Reads one results page the way a session does, without clicking anything.
async function readResults(page, engine, query) {
  const { status } = await page.goto(engine.address(engine.origin, query), { timeout: SEARCH_TIMEOUT_MS });
  await page.settle(2500).catch(() => {});
  const check = await page.evaluate(challengeProbe).then(detectChallenge).catch(() => null);
  if (check || status >= 400) throw Object.assign(new Error(check ? 'bot check' : `HTTP ${status}`), { engineCheck: true });
  const listingUrl = page.url();
  const listing = await page.evaluate(engine.read);
  return (listing || [])
    .map((item, rank) => ({ url: engine.leadsTo(engine, item.attr, listingUrl), title: String((item && item.text) || ''), query, engine: engine.id, rank }))
    .filter((item) => item.url);
}

// Whether a search result is worth opening: a clean address of a page that
// can be read, on a site of its own, that no persona reads already.
function acceptable(url, { index, owned, taken, allowLocal = false } = {}) {
  if (urlProblem(url)) return false;
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  const inside = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || !host.includes('.') || /\.(local|localhost|test|internal|invalid|example)$/.test(host) || /^example\./.test(host);
  if (inside && !allowLocal) return false;
  const key = siteKey(url);
  if (!key || JUNK_ENDINGS.has(key.slice(key.lastIndexOf('.') + 1))) return false;
  if (PLATFORMS.has(key) || DEFINITIONS.has(key)) return false;
  if (index && classify(url, index)) return false;
  const lower = `${u.pathname}${u.search}`.toLowerCase();
  if (DOWNLOAD_EXTENSION.test(u.pathname.toLowerCase())) return false;
  if (u.pathname.toLowerCase().split('/').filter(Boolean).some((s) => BLOCKED_SEGMENTS.has(s))) return false;
  if (BLOCKED_SUBSTRINGS.some((word) => lower.includes(word))) return false;
  if (u.search.length > 200) return false;
  if ((taken && taken(url)) || (owned && owned.has(key))) return false;
  return true;
}

// Pages written for search engines rather than for people, known by their
// address: a year and a promise ("how-to-true-a-bike-wheel-2026-complete-step-
// by-step-guide"). They fill the results of any how-to search today; they are
// opened after plainer addresses, not never.
const PROMISE = /-(20\d\d|complete|ultimate|definitive|step-by-step|everything)(-|$)/;
function farmish(url) {
  const slug = (new URL(url).pathname.toLowerCase().split('/').filter(Boolean).pop() || '').replace(/\.html?$/, '');
  return PROMISE.test(slug) || slug.split(/[-_]/).filter(Boolean).length >= 9;
}

// Asks the engines for each search in turn and keeps what turns up. Engines
// that show a bot check are left alone for the rest of the run. What is on
// the subject comes first (see below), and what is not is opened only if
// there would otherwise be too little.
async function discoverSites(page, { queries, engines, index, owned, taken, log, random, sleep, limit, allowLocal, shouldStop, anchors = [] }) {
  const declined = new Set();
  const found = new Map(); // address -> { ...result, seen: how many listings held it }
  const order = [...queries].sort(() => random() - 0.5);
  const topic = topicWordsIn(queries);
  let searches = 0;
  for (const query of order) {
    if (found.size >= limit || (shouldStop && shouldStop())) break;
    for (const engine of engines.filter((e) => !declined.has(e.id)).sort(() => random() - 0.5)) {
      if (shouldStop && shouldStop()) break;
      let items = [];
      try {
        items = await readResults(page, engine, query);
      } catch (err) {
        if (err.engineCheck) {
          declined.add(engine.id);
          log(`  forge: ${engine.name} asked for a check; it is left alone for the rest of this run`);
        } else log(`  forge: ${engine.name} could not be read (${failureReason(err)})`);
      }
      searches++;
      let fresh = 0;
      for (const item of items) {
        if (!acceptable(item.url, { index, owned, taken, allowLocal })) continue;
        const row = found.get(item.url);
        if (row) row.seen++;
        else {
          found.set(item.url, { ...item, seen: 1 });
          fresh++;
        }
      }
      if (found.size >= limit || fresh >= 4) break; // this engine had enough on the subject; the other is left in peace
      await sleep(1200 + random() * 2300);
    }
    await sleep(1200 + random() * 2300);
  }
  // On the subject first. A page that shares no word with the searches, in its
  // address or its title, was listed for one stray word ("best"), unless
  // several searches agreed on it, which is evidence of its own. And where the
  // persona's own name fits at least eight of the pages (seen on the box: a
  // collector of French bicycles was given pages on antique prints and
  // costume jewelry, which "identify" and "value" "vintage" things just the
  // same), a page that holds none of the words the persona is named for is
  // left for last too. Then what several searches agreed on, then by how much
  // of the subject an address and a title hold, then a page written for people
  // rather than for search engines, then by where the engine listed it.
  const shared = (item) => topic.filter((word) => `${item.url} ${item.title}`.toLowerCase().includes(word)).length;
  const scored = [...found.values()].map((item) => {
    const words = shared(item);
    return { ...item, shared: words, named: holdsAny(`${item.url} ${item.title}`, anchors), offTopic: topic.length > 0 && item.seen < 2 && words === 0 };
  });
  const plain = scored.filter((item) => !item.offTopic);
  if (anchors.length && plain.filter((item) => item.named).length >= Math.min(8, plain.length)) for (const item of plain) if (!item.named) item.offTopic = true;
  scored.sort((a, b) => Number(a.offTopic) - Number(b.offTopic) || Number(b.named) - Number(a.named) || b.seen - a.seen || b.shared - a.shared || Number(farmish(a.url)) - Number(farmish(b.url)) || a.rank - b.rank);
  // The same article under a second address (a search farm's copy of another
  // site's page, seen for a handlebar re-chroming guide) is opened once, and
  // only if too little else could be read: the copy is left for last.
  const titles = new Set();
  for (const item of scored) {
    const key = String(item.title).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 48);
    if (item.offTopic || key.length < 12) continue;
    if (titles.has(key)) item.offTopic = true;
    else titles.add(key);
  }
  const candidates = scored.slice(0, limit);
  return { candidates, searches, declined: [...declined], offTopic: candidates.filter((c) => c.offTopic).length };
}

const alive = (page) =>
  page
    .evaluate(() => 1)
    .then(() => true)
    .catch(() => false);
const titleOf = (page) => page.evaluate(() => document.title).then((t) => String(t || '').slice(0, 160));

// Opens candidates one by one, the way a session would, and keeps the ones
// that can be read. Breadth first: one page per site, then a second, then a
// third, and never more than MOST_OPENED pages in all. `open` starts a browser
// in a profile of its own; a page that has died is left for a new one.
async function vetSites(open, candidates, { index, draft, log, shouldStop, random, sleep, now }) {
  const ctx = {
    random,
    sleep,
    now,
    log: () => {},
    shouldStop,
    session: { minDwellSeconds: 1, maxDwellSeconds: 2, minGapSeconds: 2, maxGapSeconds: 4, maxHops: 0 },
    searchSettings: { enabled: false },
    search: null,
    adtech: index,
    persona: draft,
  };
  const kept = [];
  const dropped = [];
  const tried = new Set();
  const perDomain = new Map();
  let opened = 0;
  let handle = await open();
  const check = async (item) => {
    tried.add(item.url);
    if (!(await alive(handle.page))) {
      await handle.close().catch(() => {});
      handle = await open();
    }
    if (opened > 0) await pause(ctx, ctx.session.minGapSeconds, ctx.session.maxGapSeconds);
    opened++;
    const visit = await visitSite(handle.page, item.url, ctx);
    const title = (await alive(handle.page)) ? await titleOf(handle.page).catch(() => '') : '';
    const domain = siteKey(item.url);
    const reason = !visit.ok ? visit.reason : siteKey(visit.finalUrl || '') !== domain ? 'sent to another site' : title.trim() ? null : 'no title';
    const row = { url: item.url, title, query: item.query, engine: item.engine, reason };
    (reason ? dropped : kept).push(row);
    if (!reason) perDomain.set(domain, (perDomain.get(domain) || 0) + 1);
    log(`  forge: ${reason ? 'skips' : 'keeps'} ${item.url.slice(0, 72)}${reason ? ` (${reason})` : ''}`);
  };
  try {
    // Breadth first: one page per site, then a second, then a third. Pages off
    // the subject come last, and only if too little else could be read.
    for (let round = 1; round <= PER_DOMAIN + 1; round++) {
      for (const item of candidates) {
        if (shouldStop() || kept.length >= MOST_SITES || opened >= MOST_OPENED) break;
        if (tried.has(item.url)) continue;
        if (item.offTopic) {
          if (round <= PER_DOMAIN || kept.length >= MIN_URLS) continue;
        } else if (round > PER_DOMAIN || (perDomain.get(siteKey(item.url)) || 0) >= round) continue;
        await check(item);
      }
      if (shouldStop() || kept.length >= WANT_SITES || opened >= MOST_OPENED) break;
    }
  } finally {
    await handle.close().catch(() => {});
  }
  return { kept, dropped, opened };
}

// Starts a browser in a profile of its own, under the system's temporary
// folder, and takes the profile away again when the browser is closed.
function throwawayOpen(launchPersonaBrowser, dirs, launch) {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-forge-'));
    const browser = await launchPersonaBrowser({ ...dirs, profiles: root }, 'forge', launch);
    const close = browser.close.bind(browser);
    browser.close = async () => {
      try {
        await close();
      } finally {
        // The browser lets go of its files a moment after it is gone.
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            fs.rmSync(root, { recursive: true, force: true });
            break;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        }
      }
    };
    return browser;
  };
}

// The whole of it: drafts from the model, sites from the engines, a check on
// every site, and what passes added to the personas (switched off).
async function forge(deps) {
  const { ai, store, brief = '', pack = 'everyday' } = deps;
  const count = Math.max(1, Math.min(Number(deps.count) || 1, 12));
  const log = deps.log || (() => {});
  const shouldStop = deps.shouldStop || (() => false);
  const random = deps.random || Math.random;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now || (() => new Date());
  const overrides = deps.overrides || {};
  const engines = (deps.engines || ['bing', 'duckduckgo']).map((id) => ({ ...ENGINES[id], ...(overrides[id] || {}), id }));
  const allowLocal = Boolean(deps.allowLocal);
  const report = { brief: brief.trim(), pack, requested: count, drafted: 0, asked: 0, created: [], skipped: [], dropped: [], searches: 0, opened: 0, stoppedEarly: false, dryRun: Boolean(deps.dryRun), model: ai.model };

  // 1. The people, one at a time, each told about everything there already
  //    is. A draft that cannot be used is not simply dropped: the model is
  //    told why, once or twice more, and the rules are applied to each answer.
  const drafts = [];
  const briefTopic = intimateTopic(brief);
  if (briefTopic) {
    // Said here, plainly, rather than left to the model to sidestep.
    report.dropped.push({ name: null, reason: `the brief is about something intimate (${briefTopic}), and a persona is never about those. Try an ordinary interest instead` });
  }
  let failed = false; // the model itself could not be asked: there is no point in asking again
  for (let which = 1; which <= count && !shouldStop() && !briefTopic && !failed; which++) {
    const existing = [...store.list().map((p) => ({ id: p.id, name: p.name, blurb: p.blurb })), ...drafts];
    let refused = null; // the last answer that could not be used, and why
    for (let attempt = 1; attempt <= MOST_TRIES && !shouldStop(); attempt++) {
      log(`forge: writing persona ${which} of ${count}${attempt > 1 ? ` (try ${attempt})` : ''}${brief.trim() ? ` for "${brief.trim().slice(0, 80)}"` : ''}`);
      let text;
      try {
        text = await ai.chat({ system: SYSTEM, user: askFor({ brief, which, count, existing, avoid: refused }), temperature: 0.9 });
      } catch (err) {
        failed = true;
        report.dropped.push({ name: null, reason: (err && err.message) || String(err) });
        break;
      }
      report.asked++;
      const { personas, dropped } = draftFrom(text, { existing, pack, brief, last: attempt === MOST_TRIES });
      if (personas.length) {
        drafts.push(personas[0]);
        report.drafted++;
        refused = null;
        log(`  forge: ${personas[0].name}, with ${personas[0].searches.length} searches${personas[0].offBrief ? ` (it is not about the brief, after ${MOST_TRIES} tries)` : ''}`);
        break;
      }
      refused = dropped[0] ? { name: dropped[0].name, reason: dropped[0].reason } : { name: null, reason: 'the answer held no persona' };
      log(`  forge: ${refused.name ? `${refused.name} could not be used: ` : ''}${refused.reason}${attempt < MOST_TRIES ? '; asking again' : ''}`);
    }
    if (refused) report.dropped.push(refused);
  }
  report.stoppedEarly = report.stoppedEarly || shouldStop();
  if (deps.dryRun) {
    report.drafts = drafts.map((d) => ({ id: d.id, name: d.name, blurb: d.blurb, searches: d.searches, ...(d.offBrief ? { offBrief: true } : {}) }));
    return report;
  }

  // 2. Sites for each of them.
  const owned = new Set(store.all().flatMap((p) => p.urls.map((u) => siteKey(u))));
  const reserved = new Map(); // address -> draft id, so two new personas never share a page
  const taken = (url) => store.owns(url) || reserved.has(url);
  for (const [at, draft] of drafts.entries()) {
    if (shouldStop()) {
      report.stoppedEarly = true;
      for (const rest of drafts.slice(at)) report.skipped.push({ name: rest.name, reason: 'stopped before its sites were looked for' });
      break;
    }
    if (!deps.open) {
      report.skipped.push({ name: draft.name, reason: 'Emanate could not find Google Chrome or Microsoft Edge to look for sites with' });
      continue;
    }
    log(`forge: ${draft.name}: looking for sites`);
    let found;
    let vetted;
    try {
      const browser = await deps.open();
      try {
        found = await discoverSites(browser.page, { queries: draft.searches, engines, index: deps.index, owned, taken, log, random, sleep, limit: MOST_OPENED, allowLocal, shouldStop, anchors: anchorsOf(draft, brief) });
      } finally {
        await browser.close().catch(() => {});
      }
      for (const item of found.candidates) reserved.set(item.url, draft.id);
      log(`  forge: ${found.candidates.length} candidate page(s) from ${found.searches} searches${found.offTopic ? `, ${found.offTopic} of them to be opened last` : ''}${found.declined.length ? ` (${found.declined.join(' and ')} stopped being asked)` : ''}`);
      vetted = await vetSites(deps.open, found.candidates, { index: deps.index, draft, log, shouldStop, random, sleep, now });
    } catch (err) {
      report.skipped.push({ name: draft.name, reason: `could not look for sites (${failureReason(err)})` });
      for (const [url, id] of reserved) if (id === draft.id) reserved.delete(url);
      continue;
    }
    report.searches += found.searches;
    report.opened += vetted.opened;
    for (const [url, id] of reserved) if (id === draft.id) reserved.delete(url);
    if (shouldStop()) report.stoppedEarly = true;
    if (vetted.kept.length < MIN_URLS) {
      report.skipped.push({ name: draft.name, reason: shouldStop() ? `stopped early: only ${vetted.kept.length} of ${MIN_URLS} sites had been checked` : `only ${vetted.kept.length} of ${MIN_URLS} sites passed the check (${vetted.opened} opened, ${vetted.dropped.length} did not)` });
      continue;
    }
    const { offBrief, ...person } = draft;
    const urls = vetted.kept.slice(0, MOST_SITES).map((k) => k.url);
    const made = store.addPersona({ ...person, urls, made: { at: now().toISOString(), brief: brief.trim(), model: ai.model, searches: found.searches, opened: vetted.opened, ...(offBrief ? { offBrief: true } : {}) } });
    for (const url of urls) owned.add(siteKey(url));
    report.created.push({ id: made.id, name: made.name, blurb: made.blurb, pack, sites: urls, searches: made.searches, droppedSites: vetted.dropped.length, ...(offBrief ? { offBrief: true } : {}) });
    log(`forge: made ${made.name}: ${urls.length} sites, ${made.searches.length} searches. It is switched off.${offBrief ? ' It is not about the brief; remove it if that is not what you wanted.' : ''}`);
  }
  return report;
}

module.exports = { forge, draftFrom, acceptable, discoverSites, vetSites, intimateTopic, searchOk, topicWordsIn, anchorsOf, sameFamily, throwawayOpen, WANT_SITES, MOST_SITES, LEAST_SEARCHES, MOST_OPENED, MOST_TRIES, SYSTEM };
