'use strict';
// Price check: opens a small list of product pages with machine-readable
// prices in a fresh temporary browser profile (deleted immediately afterwards)
// and in one or more aged persona profiles, then compares the prices shown.
// Never clicks buy, adds to cart, fills forms, or logs in.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appendLine, writeJson } = require('./store');
const { detectChallenge, challengeProbe } = require('./challenge');
const { failureReason } = require('./session');

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function loadPriceConfig(file) {
  const data = readJsonSafe(file);
  const pages = (Array.isArray(data.pages) ? data.pages : []).filter(
    (p) => p && typeof p.id === 'string' && typeof p.url === 'string' && /^https:\/\//.test(p.url),
  );
  return { pages };
}

function parsePriceValue(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw * 100) / 100;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
  if (!cleaned) return null;
  const n = Number(cleaned[1]);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

// Walks a parsed JSON-LD object/array looking for schema.org Offer/Product prices.
function priceFromJsonLd(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = priceFromJsonLd(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const type = Array.isArray(node['@type']) ? node['@type'].join(' ') : String(node['@type'] || '');
  if (/Offer|AggregateOffer/i.test(type)) {
    const amount = parsePriceValue(node.price ?? node.lowPrice);
    if (amount !== null) {
      return {
        amount,
        currency: String(node.priceCurrency || 'USD').toUpperCase(),
        source: 'json-ld',
      };
    }
  }
  if (node.offers) {
    const found = priceFromJsonLd(node.offers, depth + 1);
    if (found) return found;
  }
  if (node['@graph']) {
    const found = priceFromJsonLd(node['@graph'], depth + 1);
    if (found) return found;
  }
  return null;
}

// Runs inside the page to gather machine-readable price candidates.
function readPriceSignals() {
  const jsonLd = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const text = (script.textContent || '').trim();
    if (text && text.length < 500000) jsonLd.push(text);
  }
  const meta = {};
  for (const el of document.querySelectorAll('meta[property], meta[name], meta[itemprop]')) {
    const key = (el.getAttribute('property') || el.getAttribute('name') || el.getAttribute('itemprop') || '').toLowerCase();
    const val = el.getAttribute('content') || '';
    if (!key || !val) continue;
    if (/price/.test(key) && !meta[key]) meta[key] = val;
  }
  const microdata = [];
  for (const el of document.querySelectorAll('[itemprop="price"]')) {
    const val = el.getAttribute('content') || el.textContent || '';
    if (val.trim()) microdata.push(val.trim().slice(0, 60));
  }
  const text = (document.body && document.body.innerText) || '';
  const visibleDollars = (text.match(/\$\s?\d{2,4}(?:,\d{3})?(?:\.\d{2})?/g) || []).slice(0, 40);
  return { title: (document.title || '').trim().slice(0, 160), jsonLd, meta, microdata, visibleDollars };
}

// Replaces {CHECKIN} (30 days out) and {CHECKOUT} (34 days out) in travel URLs
// so flight and hotel comparisons never go stale.
function resolvePriceUrl(url, now = () => new Date()) {
  const base = now().getTime();
  const fmt = (days) => new Date(base + days * 86400000).toISOString().slice(0, 10);
  return String(url).replace(/\{CHECKIN\}/g, fmt(30)).replace(/\{CHECKOUT\}/g, fmt(34));
}

// Pure parser for what readPriceSignals() returns.
function extractPriceFromSignals(signals, { mode = 'structured' } = {}) {
  if (!signals || typeof signals !== 'object') return null;
  for (const raw of signals.jsonLd || []) {
    try {
      const parsed = JSON.parse(raw);
      const found = priceFromJsonLd(parsed);
      if (found) return { ...found, title: signals.title || '' };
    } catch {
      /* malformed JSON-LD block */
    }
  }
  const meta = signals.meta || {};
  const metaAmount = parsePriceValue(
    meta['product:price:amount'] || meta['og:price:amount'] || meta['twitter:data1'] || meta['price'],
  );
  if (metaAmount !== null) {
    const currency = String(meta['product:price:currency'] || meta['og:price:currency'] || meta['pricecurrency'] || 'USD').toUpperCase();
    return { amount: metaAmount, currency, source: 'meta', title: signals.title || '' };
  }
  for (const raw of signals.microdata || []) {
    const amount = parsePriceValue(raw);
    if (amount !== null) return { amount, currency: 'USD', source: 'microdata', title: signals.title || '' };
  }
  if (mode === 'min-visible') {
    const nums = (signals.visibleDollars || []).map(parsePriceValue).filter((n) => n !== null && n >= 20 && n <= 20000);
    if (nums.length) return { amount: Math.min(...nums), currency: 'USD', source: 'visible-min', title: signals.title || '' };
  }
  return null;
}

async function readPagePrice(tab, page, { sleep, shouldStop = () => false, now = () => new Date() }) {
  const url = resolvePriceUrl(page.url, now);
  const result = { pageId: page.id, url, ok: false, status: null, price: null, reason: null };
  try {
    const { status } = await tab.goto(url, { timeout: 30000 });
    result.status = status;
    result.finalUrl = String(tab.url()).slice(0, 300);
    if (!shouldStop()) await sleep(page.mode === 'min-visible' ? 3500 : 1500);
    const challenge = await tab.evaluate(challengeProbe).then(detectChallenge).catch(() => null);
    if (challenge) {
      result.reason = 'the site showed a bot check';
      return result;
    }
    if (status >= 400) {
      result.reason = `HTTP ${status}`;
      return result;
    }
    const signals = await tab.evaluate(readPriceSignals);
    result.price = extractPriceFromSignals(signals, { mode: page.mode || 'structured' });
    result.ok = Boolean(result.price);
    if (!result.ok) result.reason = 'no machine-readable price found on the page';
  } catch (err) {
    result.reason = failureReason(err);
  }
  return result;
}

async function runPriceCheck(deps) {
  const { dirs, config, personas, launch, launchFresh } = deps;
  const log = deps.log || (() => {});
  const shouldStop = deps.shouldStop || (() => false);
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now || (() => new Date());
  const random = deps.random || Math.random;
  const maxPersonas = deps.maxPersonas || 3;

  fs.mkdirSync(dirs.reports, { recursive: true });
  const runId = `${now().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${Math.floor(random() * 1679616).toString(36).padStart(4, '0')}`;
  const pages = config.pages || [];
  const takingPart = (personas || []).filter((p) => p.enabled).slice(0, maxPersonas);

  // 1. Fresh temporary profile, deleted immediately after reading. The
  // browser can hold on to a file for a moment after it closes, so a few
  // tries are made; whether it worked is written into the report.
  const freshByPage = new Map();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-price-fresh-'));
  let freshProfileDeleted = false;
  try {
    const browser = await launchFresh(tempRoot);
    try {
      for (const page of pages) {
        if (shouldStop()) break;
        const reading = await readPagePrice(browser.page, page, { sleep, shouldStop });
        freshByPage.set(page.id, reading);
        log(`  price check: fresh profile on ${page.label || page.id}: ${reading.price ? `${reading.price.currency} ${reading.price.amount.toFixed(2)}` : reading.reason}`);
      }
    } finally {
      await browser.close();
    }
  } finally {
    for (let attempt = 0; attempt < 10 && fs.existsSync(tempRoot); attempt++) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        await sleep(300);
      }
    }
    freshProfileDeleted = !fs.existsSync(tempRoot);
    if (!freshProfileDeleted) log(`  price check: the temporary profile could not be deleted just now: ${tempRoot}`);
  }

  // 2. Aged persona profiles.
  const comparisons = [];
  for (const persona of takingPart) {
    if (shouldStop()) break;
    const browser = await launch(persona.id);
    try {
      for (const page of pages) {
        if (shouldStop()) break;
        const reading = await readPagePrice(browser.page, page, { sleep, shouldStop });
        const fresh = freshByPage.get(page.id) || { ok: false, price: null, reason: 'not read' };
        const freshAmt = fresh.price ? fresh.price.amount : null;
        const personaAmt = reading.price ? reading.price.amount : null;
        const diff = freshAmt !== null && personaAmt !== null ? Math.round((personaAmt - freshAmt) * 100) / 100 : null;
        const pctDiff = diff !== null && freshAmt > 0 ? Math.round((diff / freshAmt) * 10000) / 100 : null;
        comparisons.push({
          pageId: page.id,
          label: page.label || page.id,
          url: page.url,
          personaId: persona.id,
          personaName: persona.name,
          currency: (reading.price && reading.price.currency) || (fresh.price && fresh.price.currency) || 'USD',
          freshPrice: freshAmt,
          personaPrice: personaAmt,
          diff,
          pctDiff,
          freshReason: fresh.ok ? null : fresh.reason,
          personaReason: reading.ok ? null : reading.reason,
        });
        log(`  price check: ${persona.id} on ${page.label || page.id}: ${reading.price ? `${reading.price.currency} ${reading.price.amount.toFixed(2)}` : reading.reason}`);
      }
    } finally {
      await browser.close();
    }
  }

  const compared = comparisons.filter((c) => c.diff !== null).length;
  const differences = comparisons.filter((c) => c.diff !== null && c.diff !== 0).length;
  const report = {
    runId,
    at: now().toISOString(),
    stoppedEarly: shouldStop(),
    pages: pages.map((p) => p.id),
    personas: takingPart.map((p) => p.id),
    freshProfileDeleted,
    comparisons,
    summary: { compared, differences, missing: comparisons.length - compared },
  };
  writeJson(path.join(dirs.reports, 'price-latest.json'), report);
  appendLine(path.join(dirs.reports, 'price-history.jsonl'), report);
  log(`price check: run ${runId} finished (${compared} compared, ${differences} difference(s))`);
  return report;
}

function priceSummary(dirs) {
  const report = readJsonSafe(path.join(dirs.reports, 'price-latest.json'));
  return report && report.runId ? report : null;
}

module.exports = {
  loadPriceConfig,
  parsePriceValue,
  priceFromJsonLd,
  readPriceSignals,
  resolvePriceUrl,
  extractPriceFromSignals,
  readPagePrice,
  runPriceCheck,
  priceSummary,
};
