'use strict';
// Counting the third-party requests a page makes: which are known
// advertising, analytics or data-broker services, and whether each was
// actually answered or never got through. Emanate only listens to what the
// browser reports; it never blocks, rewrites or replies to anything.

const { readJson } = require('./store');

const { getDomain } = tryRequire('tldts');

// tldts is a plain data package; if it is somehow missing, counting carries on
// with whole host names instead of site names.
function tryRequire(name) {
  try {
    return require(name);
  } catch {
    return { getDomain: null };
  }
}

// The "site" a URL belongs to: its registrable domain (example.co.uk), or the
// host itself for addresses, intranet names and anything else without one.
function siteKey(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return String(url).slice(0, 80);
  }
  if (host === 'localhost' || /^[0-9.]+$/.test(host) || host.includes('[')) return host;
  return (getDomain && getDomain(host)) || host;
}

function loadAdtech(file) {
  const loaded = readJson(file, { entries: [] });
  return Array.isArray(loaded && loaded.entries) ? loaded.entries : [];
}

// Entries are a host suffix ("doubleclick.net"), a host suffix plus the
// start of a path ("google.com/pagead"), or a full address. A host matches
// itself and anything under it.
function indexAdtech(entries) {
  const hosts = new Map();
  const paths = [];
  for (const e of entries || []) {
    if (!e || typeof e.key !== 'string' || !e.key) continue;
    const entry = { key: e.key.toLowerCase(), company: String(e.company || 'Unknown'), category: String(e.category || 'unknown') };
    if (/^https?:\/\//.test(entry.key)) {
      paths.push({ ...entry, address: entry.key });
    } else if (entry.key.includes('/')) {
      const [suffix, ...rest] = entry.key.split('/');
      paths.push({ ...entry, suffix, pathPrefix: `/${rest.join('/')}` });
    } else {
      hosts.set(entry.key, entry);
    }
  }
  return { hosts, paths };
}

function hostMatches(host, suffix) {
  return host === suffix || host.endsWith(`.${suffix}`);
}

// Which known service (if any) a request URL belongs to.
function classify(url, index) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  for (const entry of index.paths) {
    if (entry.address ? url.toLowerCase().startsWith(entry.address) : hostMatches(host, entry.suffix) && parsed.pathname.startsWith(entry.pathPrefix)) return entry;
  }
  const labels = host.split('.');
  for (let i = 0; i + 1 < labels.length; i++) {
    const entry = index.hosts.get(labels.slice(i).join('.'));
    if (entry) return entry;
  }
  return null;
}

// Chromium's names for "the connection never happened". Anything else that
// fails is counted as failed rather than blocked, since a reset or a closed
// connection could be either.
const BLOCKED_ERRORS = new Set([
  'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_NAME_RESOLUTION_FAILED', 'net::ERR_ADDRESS_UNREACHABLE', 'net::ERR_ADDRESS_INVALID',
  'net::ERR_CONNECTION_REFUSED', 'net::ERR_CONNECTION_TIMED_OUT', 'net::ERR_TIMED_OUT', 'net::ERR_PROXY_CONNECTION_FAILED',
  'net::ERR_BLOCKED_BY_CLIENT', 'net::ERR_BLOCKED_BY_ADMINISTRATOR', 'net::ERR_BLOCKED_BY_RESPONSE', 'net::ERR_ACCESS_DENIED',
]);

function outcomeFor(failureText) {
  const text = String(failureText || '');
  if (/ERR_ABORTED\b/.test(text)) return 'aborted';
  if ([...BLOCKED_ERRORS].some((code) => text.includes(code))) return 'blocked';
  return 'failed';
}

// One tally per page load. `note` is called once per third-party request,
// when its outcome is first known; `summary` is what ends up in the report.
function createTally(index, pageUrl) {
  const site = siteKey(pageUrl);
  const trackers = new Map();
  const other = { answered: 0, blocked: 0, failed: 0, aborted: 0 };

  function note(requestUrl, outcome) {
    const key = siteKey(requestUrl);
    if (key === site) return; // first-party: the site's own images, scripts and API
    const entry = classify(requestUrl, index);
    if (entry) {
      let t = trackers.get(entry.key);
      if (!t) {
        t = { key: entry.key, company: entry.company, category: entry.category, answered: 0, blocked: 0, failed: 0, aborted: 0 };
        trackers.set(entry.key, t);
      }
      t[outcome]++;
    } else {
      other[outcome]++;
    }
  }

  function summary() {
    const all = [...trackers.values()];
    return {
      site,
      // Connected: at least one request to the service was answered, so it had the chance to see this visit.
      connected: all.filter((t) => t.answered > 0).map((t) => ({ key: t.key, company: t.company, category: t.category, answered: t.answered })).sort((a, b) => b.answered - a.answered),
      // Blocked: every attempt was stopped before reaching the service (a DNS filter, a firewall, a refused connection).
      blocked: all.filter((t) => t.answered === 0 && t.blocked > 0).map((t) => t.key).sort(),
      otherThirdParty: { ...other },
    };
  }

  return { site, note, summary };
}

// Listens to one page for as long as a visit lasts. "Answered" the moment any
// response arrives; a failure afterwards does not take that back. With
// `replaySince`, requests the page had already made since that moment (it was
// opened by a search result and was loading before it became the page being
// read) are counted too, so nothing is lost.
function watchPage(page, index, pageUrl, { replaySince = 0 } = {}) {
  const tally = createTally(index, pageUrl);
  const counted = new WeakSet();
  if (replaySince && page.requests && typeof page.requests.values === 'function') {
    for (const request of page.requests.values()) {
      if (!request.outcome || (request.at || 0) < replaySince) continue;
      counted.add(request);
      tally.note(request.url(), request.outcome === 'requestfailed' ? outcomeFor(request.failureText) : 'answered');
    }
  }
  const onResponse = (response) => {
    const request = response.request();
    if (counted.has(request)) return;
    counted.add(request);
    tally.note(request.url(), 'answered');
  };
  const onFinished = (request) => {
    if (counted.has(request)) return;
    counted.add(request);
    tally.note(request.url(), 'answered');
  };
  const onFailed = (request) => {
    if (counted.has(request)) return;
    counted.add(request);
    tally.note(request.url(), outcomeFor(request.failure() && request.failure().errorText));
  };
  page.on('response', onResponse);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);
  return {
    tally,
    end() {
      page.off('response', onResponse);
      page.off('requestfinished', onFinished);
      page.off('requestfailed', onFailed);
      return tally.summary();
    },
  };
}

module.exports = { siteKey, loadAdtech, indexAdtech, classify, outcomeFor, createTally, watchPage, BLOCKED_ERRORS };
