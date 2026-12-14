'use strict';
// Reading adverts without clicking them, and the effect check's data: checked
// on made-up pages and answers here, then on the stand-in page in a real
// browser (live/probe.live.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { advertiserFrom, advertisersIn, matchesInterest, packedDestination } = require('../src/engine/ads');
const { indexAdtech } = require('../src/engine/trackers');
const { loadProbe, probeRunsOn, lastProbeStart } = require('../src/engine/probe');

const index = indexAdtech([
  { key: 'doubleclick.net', company: 'Google', category: 'advertising' },
  { key: 'taboola.com', company: 'Taboola', company2: 'x', category: 'advertising' },
  { key: 'outbrain.com', company: 'Outbrain', category: 'advertising' },
  { key: 'adnxs.com', company: 'Xandr', category: 'advertising' },
  { key: 'criteo.com', company: 'Criteo', category: 'retargeting' },
]);
const PAGE = 'https://www.example-news.org/story/123';

test('where an advertising link leads, when the destination is written into it', () => {
  assert.deepEqual(advertiserFrom('https://api.taboola.com/publisher/log/3/click?url=https%3A%2F%2Fwww.bakery-shop.example%2Fkits', PAGE, index), { domain: 'bakery-shop.example', url: 'https://www.bakery-shop.example/kits' });
  assert.equal(advertiserFrom('https://googleads.g.doubleclick.net/aclk?sa=L&adurl=https://espresso-machines.example/grinders', PAGE, index).domain, 'espresso-machines.example');
  assert.equal(advertiserFrom('https://www.bing.com/aclick?ld=abc&u=a1aHR0cHM6Ly93d3cuZXhhbXBsZS1zaG9wLm9yZy9kZWFs&ntb=1', PAGE, index).domain, 'example-shop.org', 'a Bing click address carries its destination packed as base64');
  assert.equal(advertiserFrom('https://trc.outbrain.com/redirect?url=www.example-shop.org%2Foffer', PAGE, index).url, 'https://www.example-shop.org/offer');
  // A link that is itself the advertiser's.
  assert.equal(advertiserFrom('https://kitchen-gadgets.example/deals?utm_source=taboola', PAGE, index).domain, 'kitchen-gadgets.example');
  // Not advertisements at all.
  assert.equal(advertiserFrom('/story/124', PAGE, index), null, 'a link to the page\'s own site');
  assert.equal(advertiserFrom('https://www.example-news.org/advertise-with-us', PAGE, index), null, 'even when it is about advertising');
  assert.equal(advertiserFrom('https://api.taboola.com/publisher/recommendations.json', PAGE, index), null, 'an advertising service\'s own address with no destination in it');
  assert.equal(advertiserFrom('https://trc.outbrain.com/pixel?token=abc', PAGE, index), null);
  assert.equal(advertiserFrom('https://www.bakery-shop.example/away?url=https://doubleclick.net/x', PAGE, index), null, 'a destination that is still a tracker');
  assert.equal(advertiserFrom('javascript:void(0)', PAGE, index), null);
  assert.equal(advertiserFrom('mailto:someone@shop.example.org', PAGE, index), null);
  assert.equal(advertiserFrom('not a link', PAGE, index), null);
  // The industry's own pages sit inside adverts ("why this ad", AdChoices); they are not advertisers.
  assert.equal(advertiserFrom('https://www.youradchoices.com/choices', PAGE, index), null);
  assert.equal(advertiserFrom('https://support.google.com/ads/answer/16340558', PAGE, index), null);
  assert.equal(advertiserFrom('https://www.adchoices.com/', PAGE, index), null);
  assert.equal(advertiserFrom('https://adssettings.google.com/', PAGE, index), null);
  assert.deepEqual(advertisersIn(JSON.stringify({ bid: [{ adomain: ['youradchoices.com', 'real-shop.example'] }] }), { pageUrl: PAGE, index }).map((a) => a.domain), ['real-shop.example']);
});

test('advertisers named in the answers advertising code receives', () => {
  const openrtb = JSON.stringify({ id: '1', seatbid: [{ seat: 'a', bid: [{ id: 'b1', impid: 'i', price: 1.2, adm: '<div/>', adomain: ['flour-mills.example', 'mills.example'], crid: '9' }] }, { seat: 'b', bid: [{ id: 'b2', impid: 'i', price: 0.9, adm: '<div/>', adomain: ['baking-steel.example'] }] }] });
  assert.deepEqual(advertisersIn(openrtb, { pageUrl: PAGE, index }).map((a) => a.domain).sort(), ['baking-steel.example', 'flour-mills.example', 'mills.example']);
  // The same inside a script the page loads, with the usual wrapper.
  const jsonp = `window.bids_done(${openrtb});`;
  assert.equal(advertisersIn(jsonp, { pageUrl: PAGE, index }).length, 3);
  // Other ways of saying it.
  const named = '{"ads":[{"advertiser":{"domains":["oven-maker.example"]},"displayUrl":"stone-bakery.example","creative_id":"c1"},{"landingPage":"https://www.proofing-basket.example/","cpm":0.4}]}';
  assert.deepEqual(advertisersIn(named, { pageUrl: PAGE, index }).map((a) => a.domain).sort(), ['oven-maker.example', 'proofing-basket.example', 'stone-bakery.example']);
  // Native blocks: only the entries marked as adverts, never the ordinary "read next" ones.
  const native = JSON.stringify({ list: [{ url: 'https://organic-article.example/a', title: 'Read next' }, { url: 'https://sponsored-shop.example/offer', title: 'Sponsored', is_blurbed: true, campaign_code: 'c-1' }, { url: 'https://paid-shop.example/x', origin: 'sponsored' }, { url: 'https://another-organic.example/', origin: 'organic' }] });
  assert.deepEqual(advertisersIn(native, { pageUrl: PAGE, index }).map((a) => a.domain).sort(), ['paid-shop.example', 'sponsored-shop.example']);
  // Not counted: advertising services themselves, the page's own site, non-addresses.
  const noisy = JSON.stringify({ bid: [{ adomain: ['doubleclick.net', 'www.example-news.org', 'not a domain', 'criteo.com', 'real-shop.example'], price: 1 }] });
  assert.deepEqual(advertisersIn(noisy, { pageUrl: PAGE, index }).map((a) => a.domain), ['real-shop.example']);
  assert.deepEqual(advertisersIn('', { pageUrl: PAGE, index }), []);
  assert.deepEqual(advertisersIn('<html>no json here</html>', { pageUrl: PAGE, index }), []);
  assert.deepEqual(advertisersIn('x'.repeat(1500001), { pageUrl: PAGE, index }), [], 'an answer too big to be an advert list is left alone');
  // Text that merely mentions the word is not an answer.
  assert.deepEqual(advertisersIn('He said "adomain" means the advertiser and nothing else.', { pageUrl: PAGE, index }), []);
});

test('the effect check\'s data is read strictly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-probe-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'probe.json');
  fs.writeFileSync(file, JSON.stringify({ pages: [{ id: 'a', url: 'https://news.example.org/' }, { id: 'b', url: 'http://insecure.example.org/' }, { url: 'https://no-id.example.org/' }, { id: 'd', url: 'not a url' }], interests: { baker: { domains: ['Mills.Example'], keywords: ['Sourdough', 'a', 'an'] } } }));
  const config = loadProbe(file, { personas: [{ id: 'baker', urls: ['https://www.kingarthurbaking.com/blog', 'https://breadtopia.com/'] }, { id: 'other', urls: ['https://other.example.org/'] }] });
  assert.deepEqual(config.pages.map((p) => p.id), ['a'], 'only well-formed https pages');
  assert.deepEqual(config.interests.baker.domains, ['kingarthurbaking.com', 'breadtopia.com', 'mills.example'], 'its own sites, then the ones listed, in lower case');
  assert.deepEqual(config.interests.baker.keywords, ['sourdough'], 'words of three letters or more');
  assert.deepEqual(config.interests.other, { domains: ['other.example.org'], keywords: [] }, 'a persona with nothing listed still has its own sites');
  assert.deepEqual(loadProbe(path.join(dir, 'missing.json'), null), { pages: [], interests: {} });
  // Runs are counted by the local day of their clean-profile readings. Times
  // are written in UTC, so each is made from local time here.
  const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
  assert.equal(probeRunsOn({ probe: dir }, '2026-12-08'), 0);
  for (const line of [
    { runId: 'r1', at: at(8, 10, 0), side: 'control' },
    { runId: 'r1', at: at(8, 10, 1), side: 'treatment' },
    { runId: 'r1', at: at(8, 10, 2), side: 'control' },
    { runId: 'r2', at: at(9, 9, 0), side: 'control' },
    { runId: 'r3', at: at(8, 15, 0), side: 'treatment' },
    // Late on the evening of the 8th by local time, though in UTC it is already the 9th. It belongs to the 8th.
    { runId: 'r4', at: at(8, 23, 30), side: 'control' },
    // A reading with no usable time counts for no day, and breaks nothing.
    { runId: 'r5', at: 'not a time', side: 'control' },
    { runId: 'r6', side: 'control' },
  ]) {
    fs.appendFileSync(path.join(dir, 'observations.jsonl'), `${JSON.stringify(line)}\n`);
  }
  assert.equal(probeRunsOn({ probe: dir }, '2026-12-08'), 2, 'r1 and the late one');
  assert.equal(probeRunsOn({ probe: dir }, '2026-12-09'), 1, 'r2');
  assert.equal(lastProbeStart({ probe: dir }), Date.parse(at(9, 9, 0)), 'the latest run is the one that began last, not the one with the last name in the file');
  fs.rmSync(path.join(dir, 'observations.jsonl'));
  assert.equal(lastProbeStart({ probe: dir }), null, 'nothing has run yet');
});

test('a Bing click address carries its destination packed as base64', () => {
  assert.equal(packedDestination('aHR0cHM6Ly93d3cuZXhhbXBsZS1zaG9wLm9yZy9kZWFs'), null, 'without the marker');
  assert.equal(packedDestination('a1aHR0cHM6Ly93d3cuZXhhbXBsZS1zaG9wLm9yZy9kZWFs'), 'https://www.example-shop.org/deal');
  // So a Bing advertisement link names its advertiser, and never "bing.com".
  assert.equal(advertiserFrom('https://www.bing.com/aclick?ld=abc&u=a1aHR0cHM6Ly93d3cuZXhhbXBsZS1zaG9wLm9yZy9kZWFs&ntb=1', PAGE, index).domain, 'example-shop.org');
  assert.equal(advertiserFrom('https://www.bing.com/aclick?ld=abc&ntb=1', PAGE, index), null);
  assert.equal(advertiserFrom('https://ads.example-tracker.io/track?adid=7', PAGE, index), null, 'a click tracker with no destination');
});
