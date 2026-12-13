'use strict';
// The persona catalog (who reads what) and each persona's own state: whether
// it is switched on, how its sites have been faring, and anything the user
// added. A persona is a list of interests and nothing more: the catalog is
// checked to make sure no persona tries to describe a browser, because every
// persona runs as the same real browser in a different profile folder.

const { readJson, writeJson } = require('./store');
const { MAX_STRIKES, nextHealth } = require('./health');

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PACKS = ['everyday', 'high-value'];
const MIN_URLS = 8;
const MIN_SEARCHES = 3;
const MAX_URLS = 50;
// Varying any of these per persona is how a fake-looking browser gets built; Emanate does not do it.
const FORBIDDEN_KEYS = ['userAgent', 'viewport', 'platform', 'device', 'locale', 'timezone', 'headers', 'referer', 'referrers'];

function urlProblem(url, { allowHttp = false } = {}) {
  if (typeof url !== 'string' || url.length > 300 || /\s/.test(url)) return 'is not a clean URL string';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'does not parse as a URL';
  }
  if (allowHttp ? !/^https?:$/.test(parsed.protocol) : parsed.protocol !== 'https:') return 'must use https';
  if (parsed.username || parsed.password) return 'must not carry credentials';
  if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') return 'needs a host name';
  return null;
}

// Returns a list of problems; an empty list means the catalog is sound.
function validateCatalog(catalog, options = {}) {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return ['catalog: not an object'];
  if (!Array.isArray(catalog.personas)) return ['catalog.personas: not an array'];
  const errors = [];
  const ids = new Set();
  const names = new Set();
  const owners = new Map(); // URL -> persona id, so one page is only ever one person
  catalog.personas.forEach((p, i) => {
    const where = `personas[${i}]`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      errors.push(`${where}: not an object`);
      return;
    }
    const label = p.id ? `persona "${p.id}"` : where;
    for (const key of ['id', 'name', 'blurb', 'defaultOn', 'sensitive', 'pack', 'urls', 'searches']) if (!(key in p)) errors.push(`${label}: missing "${key}"`);
    for (const key of FORBIDDEN_KEYS) if (key in p) errors.push(`${label}.${key}: a persona may not describe a browser`);
    if (typeof p.id !== 'string' || !ID_PATTERN.test(p.id)) errors.push(`${where}.id: must be lowercase letters, digits and single hyphens`);
    else if (ids.has(p.id)) errors.push(`${where}.id: duplicate "${p.id}"`);
    else ids.add(p.id);
    if (typeof p.name !== 'string' || !p.name.trim()) errors.push(`${where}.name: missing`);
    else if (names.has(p.name)) errors.push(`${where}.name: duplicate "${p.name}"`);
    else names.add(p.name);
    if (typeof p.blurb !== 'string' || !p.blurb.trim()) errors.push(`${label}.blurb: missing`);
    if (typeof p.defaultOn !== 'boolean') errors.push(`${label}.defaultOn: must be true or false`);
    if (typeof p.sensitive !== 'boolean') errors.push(`${label}.sensitive: must be true or false`);
    if (p.sensitive && p.defaultOn) errors.push(`${label}: a sensitive persona is never on by default`);
    if (!PACKS.includes(p.pack)) errors.push(`${label}.pack: must be one of ${PACKS.join(', ')}`);
    if (p.pack === 'high-value' && p.defaultOn) errors.push(`${label}: the high-value pack is never on by default`);
    if (!Array.isArray(p.urls) || p.urls.length < MIN_URLS) errors.push(`${label}.urls: at least ${MIN_URLS} needed`);
    else {
      const seen = new Set();
      for (const u of p.urls) {
        const problem = urlProblem(u, options);
        if (problem) errors.push(`${label}.urls: ${String(u).slice(0, 120)} ${problem}`);
        else if (seen.has(u)) errors.push(`${label}.urls: listed twice: ${u}`);
        else if (owners.has(u)) errors.push(`${label}.urls: already belongs to "${owners.get(u)}": ${u}`);
        else {
          seen.add(u);
          owners.set(u, p.id);
        }
      }
    }
    if (!Array.isArray(p.searches) || p.searches.length < MIN_SEARCHES) errors.push(`${label}.searches: at least ${MIN_SEARCHES} needed`);
    else if (p.searches.some((q) => typeof q !== 'string' || !q.trim() || q.length > 120)) errors.push(`${label}.searches: each must be 1-120 characters`);
  });
  return errors;
}

function loadCatalog(file, options = {}) {
  const catalog = readJson(file, null);
  const errors = validateCatalog(catalog, options);
  return { catalog: errors.length ? null : catalog, errors };
}

// The persona catalog is fixed; what the user changed, what the sessions
// learned, and any personas made later with the user's own model (see
// forge.js) live in one small state file. A made persona obeys exactly the
// rules a written one does, and is never on by default.
function createStore({ catalog, stateFile, now = () => new Date(), random = Math.random }) {
  const saved = readJson(stateFile, null);
  // Personas made later (forge.js) as they were saved. Each is kept only if it
  // still passes the rules beside the written list and the ones before it: a
  // made persona that has gone wrong is left out, not allowed to break the list.
  const state = {
    version: 1,
    enabled: saved && saved.enabled && typeof saved.enabled === 'object' ? saved.enabled : {},
    added: saved && saved.added && typeof saved.added === 'object' ? saved.added : {},
    urls: saved && saved.urls && typeof saved.urls === 'object' ? saved.urls : {},
    custom: [],
  };
  for (const p of saved && Array.isArray(saved.custom) ? saved.custom : []) {
    if (p && typeof p === 'object' && !validateCatalog({ personas: [...catalog.personas, ...state.custom, p] }).length) state.custom.push(p);
  }
  const save = () => writeJson(stateFile, state);
  const all = () => [...catalog.personas, ...state.custom];
  const persona = (id) => all().find((p) => p.id === id) || null;
  const addedUrls = (id) => (Array.isArray(state.added[id]) ? state.added[id] : []).filter((u) => !state.urls[u] || !state.urls[u].disabled);
  const health = (url) => state.urls[url] || { strikes: 0, visits: 0, disabled: false, reason: null };

  function urlsOf(id) {
    const p = persona(id);
    return p ? [...p.urls, ...addedUrls(id)] : [];
  }

  function list() {
    return all().map((p) => ({
      id: p.id,
      name: p.name,
      blurb: p.blurb,
      pack: p.pack,
      sensitive: p.sensitive,
      defaultOn: p.defaultOn,
      enabled: isEnabled(p.id),
      custom: state.custom.includes(p),
      made: p.made || null,
      urls: urlsOf(p.id).map((url) => ({ url, added: (state.added[p.id] || []).includes(url), ...health(url) })),
      searches: [...p.searches],
    }));
  }

  // Whether a page is already one persona's reading: made or written, added
  // later or not.
  const owns = (url) => all().some((p) => p.urls.includes(url)) || Object.values(state.added).some((list) => Array.isArray(list) && list.includes(url));

  // Adds a persona made later. It has to pass the same rules a written one
  // does (including that a page belongs to one persona only), and it is kept
  // off until the user switches it on.
  function addPersona(candidate) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('not a persona');
    if (candidate.id && state.custom.some((p) => p.id === candidate.id)) throw new Error(`"${candidate.id}" was already made`);
    const errors = validateCatalog({ personas: [...all(), { ...candidate, defaultOn: false }] }).filter((error) => error.includes(candidate.id ? `"${candidate.id}"` : ''));
    if (errors.length) throw new Error(errors.slice(0, 4).join('; '));
    state.custom.push({ ...candidate, defaultOn: false, sensitive: false });
    state.enabled[candidate.id] = false;
    save();
    return state.custom[state.custom.length - 1];
  }

  // Takes away a persona that was made later. The written ones stay.
  function removePersona(id) {
    const at = state.custom.findIndex((p) => p.id === id);
    if (at < 0) throw new Error(`"${id}" is one of Emanate's own personas and cannot be removed`);
    for (const url of [...state.custom[at].urls, ...(state.added[id] || [])]) delete state.urls[url];
    state.custom.splice(at, 1);
    delete state.enabled[id];
    delete state.added[id];
    save();
  }

  // "Start over": forgets what the sessions learned (how each site fared, what
  // was added to a list, who was switched on) and keeps the personas made
  // later. Those were asked for; they are not something Emanate learned.
  function forgetLearning() {
    for (const key of ['enabled', 'added', 'urls']) state[key] = {};
    save();
  }

  // Unset means "the catalog's default".
  function isEnabled(id) {
    const p = persona(id);
    const set = state.enabled[id];
    return set === undefined || set === null ? !!p && p.defaultOn : set === true;
  }

  function setEnabled(id, on) {
    if (!persona(id)) throw new Error(`unknown persona "${id}"`);
    state.enabled[id] = !!on;
    save();
  }

  function addUrl(id, url) {
    const p = persona(id);
    if (!p) throw new Error(`unknown persona "${id}"`);
    const problem = urlProblem(url);
    if (problem) throw new Error(`that address ${problem}`);
    if (urlsOf(id).includes(url)) throw new Error('that address is already on the list');
    if (all().some((other) => other.id !== id && other.urls.includes(url))) throw new Error('that address already belongs to another persona');
    const list = state.added[id] || (state.added[id] = []);
    if (list.length >= MAX_URLS - p.urls.length) throw new Error(`the list is full (${MAX_URLS} sites)`);
    list.push(url);
    delete state.urls[url];
    save();
  }

  // Called once per landing visit. Returns the site's health afterwards.
  function recordOutcome(id, url, ok, reason) {
    const at = now().toISOString();
    const record = nextHealth(state.urls[url], ok, reason, at);
    record.visits = ((state.urls[url] && state.urls[url].visits) || 0) + (ok ? 1 : 0);
    state.urls[url] = record;
    save();
    return { strikes: record.strikes, disabled: record.disabled, reason: record.reason };
  }

  // Puts a switched-off site back into rotation.
  function reenableUrl(id, url) {
    if (!urlsOf(id).includes(url)) throw new Error('that address is not on this persona');
    delete state.urls[url];
    save();
  }

  function forgetUrl(id, url) {
    if (!urlsOf(id).includes(url)) throw new Error('that address is not on this persona');
    state.added[id] = (state.added[id] || []).filter((u) => u !== url);
    state.urls[url] = { ...state.urls[url], disabled: true, reason: 'removed by user', visits: 0, strikes: MAX_STRIKES };
    save();
  }

  // The sites for one session: the requested count, no host twice, none the
  // caller has ruled out (already over its daily cap, say), and least-visited
  // first so the load spreads across the list instead of hammering the top.
  function pickSessionUrls(id, { minLandings, maxLandings }, { hostAllowed = () => true } = {}) {
    const wanted = minLandings + Math.floor(random() * (maxLandings - minLandings + 1));
    const candidates = urlsOf(id)
      .filter((url) => !(state.urls[url] && state.urls[url].disabled))
      .map((url) => {
        let host = url;
        try {
          host = new URL(url).hostname;
        } catch {
          /* unreachable: every stored URL parsed when it was accepted */
        }
        return { url, host, visits: (state.urls[url] && state.urls[url].visits) || 0, roll: random() };
      })
      .filter((c) => hostAllowed(c.host))
      .sort((a, b) => a.visits - b.visits || a.roll - b.roll);
    const hosts = new Set();
    const picks = [];
    for (const c of candidates) {
      if (hosts.has(c.host)) continue;
      hosts.add(c.host);
      picks.push(c.url);
      if (picks.length >= wanted) break;
    }
    return picks;
  }

  // Whether a session could read anything of this persona's: a page that is
  // not switched off, on a host that is still allowed today.
  function hasRoomFor(id, { hostAllowed = () => true } = {}) {
    return urlsOf(id).some((url) => {
      if (state.urls[url] && state.urls[url].disabled) return false;
      try {
        return hostAllowed(new URL(url).hostname);
      } catch {
        return false; // unreachable: every stored URL parsed when it was accepted
      }
    });
  }

  function get(id) {
    const p = persona(id);
    return p ? { ...p, enabled: isEnabled(id), urls: urlsOf(id) } : null;
  }

  return { list, get, all, owns, isEnabled, setEnabled, addUrl, addPersona, removePersona, forgetLearning, recordOutcome, reenableUrl, forgetUrl, pickSessionUrls, hasRoomFor, MAX_STRIKES };
}

module.exports = { validateCatalog, loadCatalog, createStore, urlProblem, PACKS, MIN_URLS, MAX_URLS, MAX_STRIKES, ID_PATTERN };
