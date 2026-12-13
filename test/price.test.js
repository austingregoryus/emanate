'use strict';
// The price check's reading of prices: checked on made-up page data here,
// then on the stand-in shop page in a real browser (live/price.live.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parsePriceValue, priceFromJsonLd, extractPriceFromSignals, resolvePriceUrl, loadPriceConfig } = require('../src/engine/price');
const { urlProblem } = require('../src/engine/personas');

test('a price is read from the ways a shop page states one', () => {
  const jsonLd = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', name: 'Kettle', offers: { '@type': 'Offer', price: 149.95, priceCurrency: 'USD' } });
  assert.deepEqual(extractPriceFromSignals({ jsonLd: [jsonLd] }), { amount: 149.95, currency: 'USD', source: 'json-ld', title: '' });
  // As text, with a comma and a currency sign in it.
  assert.deepEqual(extractPriceFromSignals({ jsonLd: [JSON.stringify({ '@type': 'Offer', price: '$1,249.00', priceCurrency: 'usd' })] }), { amount: 1249, currency: 'USD', source: 'json-ld', title: '' });
  // A list of products and offers inside one block: the first offer with a price.
  const list = JSON.stringify({ '@graph': [{ '@type': 'Product', offers: { '@type': 'AggregateOffer', lowPrice: 39.5, priceCurrency: 'EUR' } }] });
  assert.equal(extractPriceFromSignals({ jsonLd: [list] }).amount, 39.5);
  const array = JSON.stringify([{ '@type': 'Product', name: 'A' }, { '@type': 'Product', offers: [{ '@type': 'Offer', price: 5 }] }]);
  assert.deepEqual(extractPriceFromSignals({ jsonLd: [array] }), { amount: 5, currency: 'USD', source: 'json-ld', title: '' });
  // Shop meta tags.
  assert.deepEqual(extractPriceFromSignals({ meta: { 'product:price:amount': '79.99', 'product:price:currency': 'GBP' } }), { amount: 79.99, currency: 'GBP', source: 'meta', title: '' });
  // Markup data, when there is nothing else.
  assert.equal(extractPriceFromSignals({ microdata: ['12.50'] }).source, 'microdata');
  // The best-stated one wins: structured data before tags before markup.
  assert.equal(extractPriceFromSignals({ jsonLd: [jsonLd], meta: { 'product:price:amount': '1.00' }, microdata: ['2.00'] }).amount, 149.95);
});

test('what is not a price is not taken for one', () => {
  assert.equal(priceFromJsonLd(null), null);
  assert.equal(priceFromJsonLd({ '@type': 'Offer', price: 'ask' }), null);
  assert.equal(priceFromJsonLd({ '@type': 'Offer', price: 0 }), null, 'nothing is given away here');
  assert.equal(priceFromJsonLd({ '@type': 'Offer', price: -5 }), null);
  assert.equal(extractPriceFromSignals(null), null);
  assert.deepEqual(extractPriceFromSignals({}), null);
  assert.deepEqual(extractPriceFromSignals({ jsonLd: ['<not json>'] }), null);
  assert.deepEqual(extractPriceFromSignals({ jsonLd: ['{"@type": "Product", "name": "No offer in sight"}'] }), null);
  assert.deepEqual(extractPriceFromSignals({ meta: { 'og:title': 'A kettle', description: 'Costs less than you think' } }), null, 'only price tags count');
  assert.deepEqual(extractPriceFromSignals({ microdata: ['out of stock'] }), null);
  assert.equal(parsePriceValue('1.234'), 1.23);
  assert.equal(parsePriceValue(Infinity), null);
  assert.equal(parsePriceValue(true), null);
});

test('the price check\'s page list is sound', (t) => {
  const file = path.join(__dirname, '..', 'data', 'price.json');
  const config = loadPriceConfig(file);
  assert.ok(config.pages.length >= 3 && config.pages.length <= 20, `${config.pages.length} pages: a small list`);
  // Travel date placeholders resolve to 30 and 34 days ahead.
  const fixed = () => new Date('2026-12-08T12:00:00Z');
  assert.equal(resolvePriceUrl('https://example.com/{CHECKIN}/{CHECKOUT}', fixed), 'https://example.com/2027-01-07/2027-01-11');
  assert.deepEqual(extractPriceFromSignals({ visibleDollars: ['$337', '$311', '$415'] }, { mode: 'min-visible' }), { amount: 311, currency: 'USD', source: 'visible-min', title: '' });
  assert.equal(extractPriceFromSignals({ visibleDollars: ['$337', '$311'] }), null, 'structured mode ignores plain page text');
  const ids = new Set();
  const sites = new Set();
  for (const page of config.pages) {
    assert.ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(page.id), `page id ${page.id}`);
    assert.ok(!ids.has(page.id), `page listed twice: ${page.id}`);
    ids.add(page.id);
    assert.equal(urlProblem(page.url), null, page.url);
    assert.ok(page.label && page.label.trim(), `${page.id}: a label`);
    // One product per shop: the comparison is between profiles, not between shops.
    const site = new URL(page.url).hostname.replace(/^www\./, '');
    assert.ok(!sites.has(site), `${site} listed twice`);
    sites.add(site);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-price-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const partial = path.join(dir, 'partial.json');
  fs.writeFileSync(partial, JSON.stringify({ pages: [{ id: 'a', url: 'http://insecure.example/' }, { url: 'https://no-id.example/' }, { id: 'c', url: 'https://ok.example/' }] }));
  assert.deepEqual(loadPriceConfig(partial).pages, [{ id: 'c', url: 'https://ok.example/' }], 'only well-formed https pages');
  assert.deepEqual(loadPriceConfig(path.join(dir, 'missing.json')), { pages: [] });
});
