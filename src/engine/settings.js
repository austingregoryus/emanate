'use strict';
// What the user can change, with the default for every setting and the one
// place each value is checked. Anything sent in that is not listed here is
// dropped, and anything out of range is pulled back into range, so a page can
// never smuggle in a setting the engine does not already know about.

const DEFAULTS = {
  background: {
    // Off until the user turns it on: nothing browses on its own before that.
    enabled: false,
    idleMinutes: 2,
    minDelayMinutes: 5,
    maxDelayMinutes: 40,
    dailySessionBudget: 24,
    perHostDailyCap: 3,
    activeHours: null, // or { start: 9, end: 22 } in local hours
  },
  search: { enabled: true, arrivalFraction: 0.35 },
  // 'system': this network's DNS, whatever it does (an ad-blocking DNS filter
  // keeps advertising from the personas too). A public resolver is written
  // into the persona profiles alone, as the browser's own "Use secure DNS"
  // setting; nothing else on the machine or the network is changed.
  browser: { channel: 'auto', windowMode: 'normal', resolver: 'system' },
  // The user's own language model (Open WebUI, Ollama, LM Studio, llama.cpp:
  // anything with the usual chat-completions shape), for writing personas.
  // Empty until the user points Emanate at it: nothing is ever sent otherwise.
  // "freshSearches" lets it write new searches for a persona before a session,
  // once the persona runs short: off until the user turns it on.
  ai: { baseUrl: '', apiKey: '', model: '', freshSearches: false },
  session: {
    minLandings: 5,
    maxLandings: 8,
    minDwellSeconds: 4,
    maxDwellSeconds: 12,
    minGapSeconds: 10,
    maxGapSeconds: 30,
    maxHops: 2,
  },
  probe: { enabled: false },
};

const ok = (value) => ({ value });
const bad = () => ({ value: null, bad: true });

const integer = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max ? ok(v) : bad());
const fraction = (min, max) => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? ok(v) : bad());
const boolean = (v) => (typeof v === 'boolean' ? ok(v) : bad());
// A line of text, possibly empty: an address, a key, a model name.
const text = (max) => (v) => (typeof v === 'string' && v.length <= max && !/[\r\n\0]/.test(v) ? ok(v.trim()) : bad());
const oneOf = (...allowed) => (v) => (allowed.includes(v) ? ok(v) : bad());
const hour = (v) => Number.isInteger(v) && v >= 0 && v <= 23;
const hourSpan = (v) => {
  if (v === null) return ok(null);
  if (v && typeof v === 'object' && !Array.isArray(v) && hour(v.start) && hour(v.end)) return ok({ start: v.start, end: v.end });
  return bad();
};

// One rule per setting, addressed the way the UI addresses it.
const RULES = {
  'background.enabled': boolean,
  'background.idleMinutes': integer(1, 60),
  'background.minDelayMinutes': integer(1, 180),
  'background.maxDelayMinutes': integer(1, 480),
  'background.dailySessionBudget': integer(1, 500),
  'background.perHostDailyCap': integer(1, 50),
  'background.activeHours': hourSpan,
  'search.enabled': boolean,
  'search.arrivalFraction': fraction(0, 1),
  'browser.channel': oneOf('auto', 'chrome', 'msedge'),
  'browser.windowMode': oneOf('normal', 'minimized'),
  'browser.resolver': oneOf('system', 'quad9', 'cloudflare', 'google'),
  'ai.baseUrl': text(300),
  'ai.apiKey': text(400),
  'ai.model': text(200),
  'ai.freshSearches': boolean,
  'session.minLandings': integer(1, 20),
  'session.maxLandings': integer(1, 20),
  'session.minDwellSeconds': integer(1, 120),
  'session.maxDwellSeconds': integer(1, 180),
  'session.minGapSeconds': integer(0, 300),
  'session.maxGapSeconds': integer(0, 600),
  'session.maxHops': integer(0, 5),
  'probe.enabled': boolean,
};

function lookup(source, dotted) {
  let node = source;
  for (const part of dotted.split('.')) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || !(part in node)) return undefined;
    node = node[part];
  }
  return node;
}

function assign(target, dotted, value) {
  const parts = dotted.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) node = node[part] || (node[part] = {});
  node[parts[parts.length - 1]] = value;
}

// Returns { values, problems }: `values` is a complete settings object in the
// same shape as DEFAULTS; `problems` lists every setting that was rejected.
function sanitizeSettings(input) {
  const values = {};
  const problems = [];
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  for (const [key, rule] of Object.entries(RULES)) {
    let checked;
    if (lookup(source, key) === undefined) checked = { value: lookup(DEFAULTS, key) };
    else checked = rule(lookup(source, key));
    if (checked.bad) {
      problems.push({ key, value: lookup(source, key) });
      checked = { value: lookup(DEFAULTS, key) };
    }
    assign(values, key, checked.value);
  }
  // Pairs have to stay in order; if they arrive the wrong way round they are swapped, not rejected.
  const ordered = [['background.minDelayMinutes', 'background.maxDelayMinutes'], ['session.minLandings', 'session.maxLandings'], ['session.minDwellSeconds', 'session.maxDwellSeconds'], ['session.minGapSeconds', 'session.maxGapSeconds']];
  for (const [lo, hi] of ordered) {
    if (lookup(values, lo) > lookup(values, hi)) {
      const a = lookup(values, lo);
      assign(values, lo, lookup(values, hi));
      assign(values, hi, a);
    }
  }
  return { values, problems };
}

module.exports = { DEFAULTS, sanitizeSettings };
