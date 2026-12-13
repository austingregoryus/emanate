'use strict';
// Fresh searches. A persona owns a few searches, and a session that arrives
// through a search would type one of them again and again, week after week.
// So the user's own model can write a stock of new ones for a persona ahead of
// time. Each is typed once, then remembered as used, and the model is shown
// what has been typed so that it writes something else next time. The model
// supplies words only: each one is checked here before it is kept, and a
// session falls back to the persona's own searches whenever the stock is empty.

const { readJson, writeJson } = require('./store');
const { ID_PATTERN } = require('./personas');
const { jsonFrom } = require('./ai');
const { searchOk, intimateTopic, topicWordsIn, sameFamily } = require('./forge');

const TARGET = 12; // what a persona keeps in stock
const LOW = 4; // fewer than this before a session, and more are asked for
const MOST_BATCH = 12; // the most taken from one answer
const MOST_KEPT = 200; // used ones remembered, so that none is asked for twice

const SYSTEM = [
  'You write the searches that a fictional person will type into a search engine over the coming weeks, for Emanate, a personal app that browses the public web as fictional people so that the advertising profile attached to one home internet connection becomes less accurate.',
  'Each is one a real hobbyist would type on a different day: 4 to 10 words, specific and all different. Vary them: how-to questions, comparisons, buying guides, seasonal problems, places, techniques, well-known brands, mistakes and their fixes.',
  'Never anything intimate: not health, bodies or minds, politics, religion, sexuality, money trouble, family or age, ethnicity, immigration, weapons, alcohol, drugs or gambling.',
  'Never write web addresses or the name of a website. Write search queries only, the way a person types them.',
  'Reply with JSON only, exactly this shape, and nothing before or after it:',
  '{"searches":["a search of four to ten words","another one"]}',
].join('\n');

// What the model is told: who the person is, what they have searched for many
// times already, and what was typed recently from earlier stocks.
function requestFor(persona, { used = [], want = TARGET } = {}) {
  const list = (searches) => searches.map((q) => `- ${q}`).join('\n');
  return [
    `The person: "${persona.name}". ${persona.blurb || ''}`.trim(),
    persona.searches.length ? `Searched for many times already:\n${list(persona.searches)}` : '',
    used.length ? `Typed recently. Write none of these again, and nothing that only rewords one:\n${list(used)}` : '',
    `Write ${want} new searches, all different from each other.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// The same search in other words: one that shares at least three of its
// subject words with a search already typed ("how to shape a boule tightly"
// and "shaping a boule tightly for better crumb").
function nearRepeat(query, known) {
  const mine = topicWordsIn([query]);
  if (mine.length < 3) return false;
  return known.some((other) => {
    const words = String(other).toLowerCase().match(/[a-z]+/g) || [];
    const shared = mine.filter((word) => words.some((w) => sameFamily(w, word))).length;
    return shared >= 3 && shared * 3 >= mine.length * 2;
  });
}

// The model's answer, made into searches: words a person could type, about
// nothing intimate, and none of them one that was typed before. The answer may
// be the text the model wrote or the JSON already read from it.
function collect(text, { known = [], limit = MOST_BATCH } = {}) {
  const parsed = typeof text === 'string' ? jsonFrom(text) : text;
  const offered = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.searches) ? parsed.searches : [];
  const typed = new Set(known.map((q) => String(q).toLowerCase()));
  const searches = [];
  let repeated = 0;
  let refused = 0;
  for (const item of offered) {
    if (searches.length >= limit) break;
    if (typeof item !== 'string') {
      refused++;
      continue;
    }
    const query = item.replace(/\s+/g, ' ').trim();
    if (!searchOk(query) || intimateTopic(query)) {
      refused++;
      continue;
    }
    if (typed.has(query.toLowerCase()) || nearRepeat(query, [...known, ...searches])) {
      repeated++;
      continue;
    }
    typed.add(query.toLowerCase());
    searches.push(query);
  }
  return { searches, repeated, refused };
}

// Whether a search suits a page: it shares a word of five letters or more
// with the page's address, so that an engine asked it is likely to list that site.
function suited(query, url) {
  const words = new Set(String(url).toLowerCase().match(/[a-z]{5,}/g) || []);
  return (String(query).toLowerCase().match(/[a-z]{5,}/g) || []).some((word) => words.has(word));
}

// The one in stock that suits a page best: the search whose words appear in
// the page's address. None does, and the first is as good as any.
function suits(fresh, url) {
  return fresh.find((query) => suited(query, url)) || fresh[0];
}

// One file in the data folder, holding every persona's stock. A missing or
// unreadable file reads as empty. Nothing is kept for a persona that has no
// fresh searches and has never typed one.
function createStock({ file, read = readJson, write = writeJson } = {}) {
  const words = (list) => (Array.isArray(list) ? list : []).filter((q) => typeof q === 'string' && q.trim()).map((q) => q.trim());
  function load() {
    const read_ = read(file, null);
    const state = { version: 1, personas: {} };
    if (!read_ || typeof read_ !== 'object' || Array.isArray(read_) || !read_.personas || typeof read_.personas !== 'object') return state;
    for (const [id, row] of Object.entries(read_.personas)) {
      if (!ID_PATTERN.test(id) || !row || typeof row !== 'object' || Array.isArray(row)) continue;
      // Of the typed ones, the most recent are the ones worth remembering.
      state.personas[id] = { fresh: words(row.fresh).slice(0, MOST_KEPT), used: words(row.used).slice(-MOST_KEPT), made: (Array.isArray(row.made) ? row.made : []).filter((m) => m && typeof m === 'object').slice(-12) };
    }
    return state;
  }
  let state = load();
  const row = (id) => state.personas[id] || null;
  const save = () => write(file, state);
  return {
    file,
    get: (id) => {
      const found = row(id);
      return found ? structuredClone(found) : null;
    },
    count: (id) => {
      const found = row(id);
      return found ? found.fresh.length : 0;
    },
    counts: () => Object.fromEntries(Object.entries(state.personas).map(([id, r]) => [id, r.fresh.length])),
    all: () => Object.fromEntries(Object.entries(state.personas).map(([id, r]) => [id, structuredClone(r)])),
    // Whether one of the fresh searches suits a page (see above).
    suits: (id, url) => {
      const found = row(id);
      return Boolean(found && found.fresh.some((query) => suited(query, url)));
    },
    // Hands over one fresh search for a page: the best suited, or the first.
    // It is typed once, so it leaves the stock and is remembered as used.
    take(id, url = '') {
      const found = row(id);
      if (!found || !found.fresh.length) return null;
      const [query] = found.fresh.splice(found.fresh.indexOf(suits(found.fresh, url)), 1);
      found.used.push(query);
      found.used = found.used.slice(-MOST_KEPT);
      save();
      return query;
    },
    // Puts checked searches into the stock; one already there, or already
    // typed, is not added twice.
    add(id, searches, { at = new Date(), model = '' } = {}) {
      const found = (state.personas[id] = row(id) || { fresh: [], used: [], made: [] });
      const typed = new Set([...found.fresh, ...found.used].map((q) => q.toLowerCase()));
      const added = [];
      for (const query of searches) {
        if (typed.has(String(query).toLowerCase())) continue;
        typed.add(String(query).toLowerCase());
        added.push(query);
      }
      found.fresh.push(...added);
      if (added.length) {
        found.made.push({ at: new Date(at).toISOString(), model: String(model || ''), count: added.length });
        found.made = found.made.slice(-12);
      }
      save();
      return added;
    },
    // Takes away the ones not yet typed, for good: they are remembered, so
    // that the model is not asked for them again.
    clear(id) {
      const found = row(id);
      if (!found) return 0;
      const gone = found.fresh.length;
      found.used.push(...found.fresh);
      found.used = found.used.slice(-MOST_KEPT);
      found.fresh = [];
      save();
      return gone;
    },
    // A persona that is gone takes its stock with it.
    forget(id) {
      if (!row(id)) return;
      delete state.personas[id];
      save();
    },
  };
}

module.exports = { SYSTEM, TARGET, LOW, MOST_BATCH, MOST_KEPT, requestFor, collect, nearRepeat, suited, createStock };
