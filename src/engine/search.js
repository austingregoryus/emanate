'use strict';
// Arrival through a real search. A session about to read a site can get there
// the way people often do: run a search, click one of the ordinary results and
// land on the site. The click is a real one, so the site is handed a referrer
// that genuinely happened; nothing about the request is written by Emanate.
// Only ordinary results are ever clicked, never an advertisement. If no
// ordinary result leads to the site, or the search engine asks for a bot check
// (which is left alone, never solved), the visit goes ahead directly with no
// referrer at all, as if the address had been typed in.

const { Tab, sleep } = require('./cdp');
const { siteKey } = require('./trackers');
const { detectChallenge, challengeProbe } = require('./challenge');

const SEARCH_TIMEOUT_MS = 25000;
const OPEN_TIMEOUT_MS = 15000;

// Read in the results page, in place: the ordinary results, in the order they
// are listed, with the address of the link exactly as the page wrote it.
function bingResults() {
  return Array.from(document.querySelectorAll('li.b_algo h2 a[href]')).slice(0, 15).map((a) => ({ attr: a.getAttribute('href'), text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100) }));
}

function duckDuckGoResults() {
  return Array.from(document.querySelectorAll('a.result__a[href]')).filter((a) => !a.closest('.result--ad, .result--sponsor')).slice(0, 15).map((a) => ({ attr: a.getAttribute('href'), text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100) }));
}

function sameSite(a, b) {
  try {
    return siteKey(a) === siteKey(b);
  } catch {
    return false;
  }
}

function httpAddress(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// Bing sends each result through its own address, with the destination packed
// into the "u" parameter as base64 behind a marker. Its advertisements use a
// different address and are not listed as ordinary results in the first place.
function bingLeadsTo(engine, attr, pageUrl) {
  let u;
  try {
    u = new URL(attr, pageUrl);
  } catch {
    return null;
  }
  if (!sameSite(u.href, engine.origin)) return httpAddress(u.href);
  if (!u.pathname.startsWith('/ck/a')) return null;
  const packed = u.searchParams.get('u') || '';
  if (!packed.startsWith('a1')) return null;
  let b64 = packed.slice(2).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  try {
    return httpAddress(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

// DuckDuckGo's plain page sends each result through a redirect whose "uddg"
// parameter holds the destination.
function duckDuckGoLeadsTo(engine, attr, pageUrl) {
  let u;
  try {
    u = new URL(attr, pageUrl);
  } catch {
    return null;
  }
  if (sameSite(u.href, engine.origin)) return u.pathname.startsWith('/l/') ? httpAddress(u.searchParams.get('uddg')) : null;
  return httpAddress(u.href);
}

const ENGINES = {
  bing: { id: 'bing', name: 'Bing', origin: 'https://www.bing.com', address: (origin, query) => `${origin}/search?q=${encodeURIComponent(query)}`, read: bingResults, leadsTo: bingLeadsTo },
  duckduckgo: { id: 'duckduckgo', name: 'DuckDuckGo', origin: 'https://html.duckduckgo.com', address: (origin, query) => `${origin}/html/?q=${encodeURIComponent(query)}`, read: duckDuckGoResults, leadsTo: duckDuckGoLeadsTo },
};

// The name someone would type to find a site: its own name without the ending.
function siteName(url) {
  const label = String(siteKey(url)).split('.')[0].replace(/-/g, ' ').trim();
  return label && label.length > 1 ? label : null;
}

async function challengeAt(page) {
  try {
    return detectChallenge(await page.evaluate(challengeProbe));
  } catch {
    return null;
  }
}

async function settled(tab) {
  try {
    if ((await tab.evaluate(() => document.readyState)) !== 'loading') return;
  } catch {
    return; // could not read it: the next step will say so if it really is gone
  }
  await tab.settle(OPEN_TIMEOUT_MS).catch(() => {});
}

// Waits for the click to open the site, in this tab or in a new one.
async function openedAt({ page, pages, engine, site }) {
  const until = Date.now() + OPEN_TIMEOUT_MS;
  while (Date.now() < until) {
    const here = page.url();
    if (/^https?:/.test(here) && !sameSite(here, engine.origin) && sameSite(here, site)) return { tab: page, newTab: false };
    if (pages && pages.waitFor) {
      const other = await Promise.race([pages.waitFor((tab) => /^https?:/.test(tab.url()) && sameSite(tab.url(), site), 600), sleep(650)]);
      if (other) return { tab: other, newTab: true };
    }
    await sleep(150);
  }
  return null;
}

// Where the page was asked for from, read from the request itself. A tab
// watched from before its first request (see browser.js) always has this.
function referrerOf(tab, site, since) {
  const doc = tab.mainDocument;
  if (doc && doc.at >= since && doc.url && sameSite(doc.url, site)) return String(doc.referer || '');
  return null;
}

// Makes one search function, for one session. Engines that showed a bot check
// are not asked again for the rest of that session.
function createSearch(options = {}) {
  const overrides = options.overrides || {};
  const engines = (options.engines || ['bing', 'duckduckgo']).map((id) => ({ ...(ENGINES[id] || {}), ...(overrides[id] || {}), id }));
  const random = options.random || Math.random;
  const log = options.log || (() => {});
  const declined = new Set();
  // Hands over the next search from a persona's stock of fresh ones (see
  // fresh.js), suited to the page being opened; or nothing. A stock that
  // cannot be read is gone without, not a failed arrival. `suits` says whether
  // a fresh search suits the page at all, which decides which query goes first.
  const take = options.take || null;
  const suits = options.suits || null;

  async function resultsFor(page, engine, query) {
    const { status } = await page.goto(engine.address(engine.origin, query), { timeout: SEARCH_TIMEOUT_MS });
    await page.settle(3000).catch(() => {});
    const check = await challengeAt(page);
    if (check || status >= 400) throw Object.assign(new Error(check ? 'bot check' : `HTTP ${status}`), { engineCheck: true });
    return page.evaluate(engine.read);
  }

  async function clickThrough({ page, pages, engine, site, choice, listingUrl }) {
    if (!engine.leadsTo(engine, choice.attr, listingUrl)) return { ok: false, reason: 'the result did not name an address' };
    // A moment on the list first, the way anyone reads it before choosing.
    await sleep(700 + Math.floor(random() * 1500));
    const since = Date.now();
    if (!(await page.clickLink(choice.attr))) return { ok: false, reason: 'the result could not be clicked' };
    const opened = await openedAt({ page, pages, engine, site });
    if (!opened) return { ok: false, reason: 'the result did not open the site' };
    if (opened.newTab && pages && pages.adopt) await pages.adopt(opened.tab);
    await settled(opened.tab);
    const referrer = referrerOf(opened.tab, site, since);
    if (!referrer || !sameSite(referrer, engine.origin)) {
      log(`  search: the site was not handed the search as referrer, so the visit counts as a direct one`);
      return { ok: false, reason: 'the site was not handed the search as referrer' };
    }
    return { ok: true, url: opened.tab.url(), clickedAt: since, referrer };
  }

  // Returns { ok, engine, query, url, clickedAt, asked } when the site was
  // reached through a click on a search result, else { ok: false, reason,
  // asked }: `asked` is every query that was typed, in order. Two queries
  // may be typed for one arrival, in either order: the site's own name, and
  // one of the persona's choosing, which is a fresh one from its stock when it
  // has any and otherwise one of the searches it has always had. The persona's
  // query is found when it is first typed, so that a fresh one is never spent
  // on an arrival the site's own name already managed.
  return async function search(page, { persona, url, pages }) {
    const site = siteKey(url);
    const own = persona && Array.isArray(persona.searches) ? persona.searches.filter((q) => typeof q === 'string' && q.trim()) : [];
    let chosen = null;
    const personaQuery = () => {
      if (chosen) return chosen;
      let fresh = null;
      if (take && persona) {
        try {
          fresh = take(persona, url);
        } catch {
          /* the stock is a convenience; the persona's own searches will do */
        }
      }
      chosen = typeof fresh === 'string' && fresh.trim() ? fresh.trim() : own.length ? own[Math.floor(random() * own.length)] : null;
      return chosen;
    };
    const steps = [{ query: personaQuery }, { query: () => siteName(url) }];
    // The persona's query goes first when a fresh search suits the page (seen
    // on the real web: with the site's own name tried first half the time, two
    // arrivals in a row never typed a fresh search at all), and otherwise half
    // the time, as before.
    let topical = false;
    if (suits && persona) {
      try {
        topical = Boolean(suits(persona, url));
      } catch {
        /* not known: the dice decide */
      }
    }
    if (!topical && random() >= 0.5) steps.reverse();
    let tried = 0;
    const asked = []; // every query the engines were asked, in order
    for (const engine of engines) {
      if (declined.has(engine.id)) continue;
      const typed = new Set();
      for (const step of steps) {
        const query = step.query();
        if (!query || typed.has(query)) continue;
        typed.add(query);
        let listing;
        try {
          listing = await resultsFor(page, engine, query);
        } catch (err) {
          if (err.engineCheck) {
            declined.add(engine.id);
            log(`  search: ${engine.name} asked for a check; it is left alone for the rest of this session`);
          }
          break;
        }
        asked.push(query);
        tried++;
        const listingUrl = page.url();
        const choice = (listing || []).find((item) => {
          const to = engine.leadsTo(engine, item.attr, listingUrl);
          return Boolean(to && sameSite(to, site));
        });
        if (!choice) continue;
        const outcome = await clickThrough({ page, pages, engine, site, choice, listingUrl });
        return { ...outcome, engine: engine.id, query, asked };
      }
    }
    return { ok: false, reason: tried ? 'no ordinary result led to the site' : 'no search engine was available', asked };
  };
}

module.exports = { createSearch, ENGINES, siteName, bingLeadsTo, duckDuckGoLeadsTo };
