'use strict';
// The data files that ship with the app are checked like code: a persona that
// cannot be read, a site listed twice, an advertising service without a name
// all fail here, before anything reaches the browser.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateCatalog, urlProblem, PACKS } = require('../src/engine/personas');
const { loadAdtech, indexAdtech, classify } = require('../src/engine/trackers');

const DATA = path.join(__dirname, '..', 'data');
const read = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
const catalog = read('personas.json');

test('the persona catalogue is sound', () => {
  assert.deepEqual(validateCatalog(catalog), []);
  const personas = catalog.personas;
  assert.equal(personas.filter((p) => p.pack === 'everyday').length, 24, 'everyday personas');
  assert.equal(personas.filter((p) => p.pack === 'high-value').length, 8, 'high-value personas');
  assert.equal(personas.filter((p) => p.defaultOn).length, 6, 'six are on by default');
  assert.ok(personas.filter((p) => p.defaultOn).every((p) => p.pack === 'everyday'));
  assert.equal(new Set(personas.map((p) => p.blurb)).size, personas.length, 'every blurb is its own');
  for (const p of personas) {
    assert.ok(p.searches.length >= 4, `${p.id}: four searches`);
    assert.ok(p.urls.length >= 10, `${p.id}: at least ten sites`);
    assert.ok(p.blurb.endsWith('.'), `${p.id}: the blurb is a sentence`);
  }
  for (const pack of PACKS) assert.ok(personas.some((p) => p.pack === pack), pack);
});

test('no site is described in a way a persona may not be', () => {
  for (const p of catalog.personas) {
    for (const key of Object.keys(p)) assert.ok(['id', 'name', 'blurb', 'defaultOn', 'sensitive', 'pack', 'urls', 'searches'].includes(key), `${p.id}: unexpected key ${key}`);
  }
});

test('the advertising services list is sound and classifies requests', () => {
  const entries = loadAdtech(path.join(DATA, 'adtech-domains.json'));
  assert.ok(entries.length >= 150, `${entries.length} entries`);
  const categories = new Set(['advertising', 'retargeting', 'analytics', 'data-broker', 'verification', 'affiliate']);
  const seen = new Set();
  for (const e of entries) {
    assert.ok(/^[a-z0-9./:-]+$/.test(e.key), `key ${e.key}`);
    assert.equal(e.key, e.key.toLowerCase());
    assert.ok(!seen.has(e.key), `listed twice: ${e.key}`);
    seen.add(e.key);
    assert.ok(e.company && categories.has(e.category), `${e.key}: ${e.company}, ${e.category}`);
  }
  const index = indexAdtech(entries);
  assert.equal(classify('https://securepubads.g.doubleclick.net/tag/js/gpt.js', index).company, 'Google');
  assert.equal(classify('https://www.googletagmanager.com/gtm.js?id=GTM-1', index).company, 'Google');
  assert.equal(classify('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', index).category, 'advertising');
  assert.equal(classify('https://static.hotjar.com/c/hotjar-1.js', index).category, 'analytics');
  assert.equal(classify('https://stats.g.doubleclick.net/r/collect', index).category, 'advertising');
  assert.equal(classify('http://b.scorecardresearch.com/beacon.js', index).company, 'Comscore');
  // The search engine a session arrives through is not an advertising service.
  assert.equal(classify('https://www.bing.com/search?q=bread', index), null);
  assert.equal(classify('https://html.duckduckgo.com/html/?q=bread', index), null);
  // ...but the click tracker Bing's own pages carry is.
  assert.equal(classify('https://bat.bing.com/action/0?ti=1', index).company, 'Microsoft');
  assert.equal(classify('https://example.com/', index), null);
});

test('the effect check\'s pages and interests are sound', () => {
  const probe = read('probe.json');
  assert.ok(Array.isArray(probe.pages) && probe.pages.length >= 8, `${(probe.pages || []).length} pages`);
  const ids = new Set();
  for (const page of probe.pages) {
    assert.ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(page.id), `page id ${page.id}`);
    assert.ok(!ids.has(page.id), `page listed twice: ${page.id}`);
    ids.add(page.id);
    assert.equal(urlProblem(page.url), null, page.url);
    assert.ok(page.label && page.label.trim(), `${page.id}: a label`);
  }
  const byId = new Map(catalog.personas.map((p) => [p.id, p]));
  for (const [id, interest] of Object.entries(probe.interests)) {
    assert.ok(byId.has(id), `an interest for a persona that does not exist: ${id}`);
    assert.ok(interest.keywords.length >= 5, `${id}: at least five words`);
    for (const keyword of interest.keywords) assert.ok(/^[a-z][a-z -]+$/.test(keyword) && keyword.trim() === keyword && !/\s{2,}/.test(keyword), `${id}: keyword "${keyword}"`);
    for (const domain of interest.domains) assert.match(domain, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, `${id}: domain "${domain}"`);
  }
  // No page is one of the personas' own sites: the adverts must not simply follow the page.
  const own = new Set(catalog.personas.flatMap((p) => p.urls.map((u) => new URL(u).hostname.replace(/^www\./, ''))));
  for (const page of probe.pages) assert.equal(own.has(new URL(page.url).hostname.replace(/^www\./, '')), false, `${page.url} is one of the personas' own sites`);
});
