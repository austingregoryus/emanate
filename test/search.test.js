'use strict';
// Arrival through a search, without a browser: where a result link leads,
// which result gets picked, and when the arrival is given up. The same code
// is then run against a real browser and the stand-in search pages in
// live/search.live.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSearch, bingLeadsTo, duckDuckGoLeadsTo, siteName, ENGINES } = require('../src/engine/search');
const { siteKey } = require('../src/engine/trackers');

const BING = ENGINES.bing;
const DUCK = ENGINES.duckduckgo;
const pack = (to) => Buffer.from(to).toString('base64').split('+').join('-').split('/').join('_').replace(/=+$/, '');
const throughBing = (to) => `https://www.bing.com/ck/a?!&&p=${'ab'.repeat(20)}&ptn=3&u=a1${pack(to)}&ntb=1`;
const throughDuck = (to) => `//duckduckgo.com/l/?uddg=${encodeURIComponent(to)}&rut=${'c'.repeat(32)}`;

test('a Bing result link names its destination; an advertisement names none', () => {
  assert.equal(bingLeadsTo(BING, throughBing('https://www.kingarthurbaking.com/blog/sourdough-guide'), 'https://www.bing.com/search?q=bread'), 'https://www.kingarthurbaking.com/blog/sourdough-guide');
  assert.equal(bingLeadsTo(BING, 'https://www.allrecipes.com/recipes/bread/', 'https://www.bing.com/search?q=bread'), 'https://www.allrecipes.com/recipes/bread/');
  assert.equal(bingLeadsTo(BING, 'https://www.bing.com/aclick?ld=e8o17oAoSG', 'https://www.bing.com/search?q=bread'), null, 'an advertisement is never a destination');
  assert.equal(bingLeadsTo(BING, 'https://www.bing.com/images/search?q=bread', 'https://www.bing.com/search?q=bread'), null, 'a Bing page of its own');
  assert.equal(bingLeadsTo(BING, 'https://www.bing.com/ck/a?u=nosuchmarker', 'https://www.bing.com/search?q=bread'), null);
  assert.equal(bingLeadsTo(BING, 'javascript:void(0)', 'https://www.bing.com/search?q=bread'), null);
  assert.equal(bingLeadsTo(BING, 'not a link', 'https://www.bing.com/search?q=bread'), null);
});

test('a DuckDuckGo result link names its destination through the redirect parameter', () => {
  assert.equal(duckDuckGoLeadsTo(DUCK, throughDuck('https://www.theprojectfarm.com/'), 'https://html.duckduckgo.com/html/?q=x'), 'https://www.theprojectfarm.com/');
  assert.equal(duckDuckGoLeadsTo(DUCK, 'https://chainbaker.com/', 'https://html.duckduckgo.com/html/?q=bread'), 'https://chainbaker.com/');
  assert.equal(duckDuckGoLeadsTo(DUCK, '//duckduckgo.com/y.js?x=1', 'https://html.duckduckgo.com/html/?q=bread'), null, 'the engine fetching its own script');
  assert.equal(duckDuckGoLeadsTo(DUCK, '//duckduckgo.com/l/?rut=abc', 'https://html.duckduckgo.com/html/?q=bread'), null, 'a redirect without a destination');
});

test('the name someone would type to find a site', () => {
  assert.equal(siteName('https://www.kingarthurbaking.com/recipes/bread-recipes'), 'kingarthurbaking');
  assert.equal(siteName('https://9to5mac.com/'), '9to5mac');
  assert.equal(siteName('https://skyandtelescope.org/observing/'), 'skyandtelescope');
  assert.equal(siteName('https://www.bbcgoodfood.com/recipes/collection/bread-recipes'), 'bbcgoodfood');
});

// A stand-in for a tab: it remembers where it is, hands back the results it
// was given, and "navigates" where a click leads.
function fakePage(script) {
  const page = new EventEmitter();
  page.current = 'about:blank';
  page.mainDocument = null;
  page.clicks = [];
  page.loads = [];
  page.goto = async (url) => {
    page.current = url;
    page.loads.push(url);
    page.mainDocument = { url, referer: '', at: Date.now() };
    return { status: 200, loaded: true };
  };
  page.settle = async () => page.current;
  page.url = () => page.current;
  page.evaluate = async (fn) => {
    if (fn.name === 'challengeProbe') return script.probe ? script.probe(page.current) : { title: `${page.current} - Search`, bodyText: 'Skip to content  5,220 results' };
    const engine = /bing\.com/.test(page.current) ? 'bing' : 'duckduckgo';
    return (script.results || {})[engine] || [];
  };
  page.clickLink = async (attr) => {
    page.clicks.push(attr);
    const lead = (script.leads || {})[attr];
    if (!lead) return false;
    page.current = lead.url;
    page.mainDocument = { url: lead.url, referer: lead.referer || '', at: Date.now() };
    return true;
  };
  return page;
}

const PERSONA = { name: 'Sourdough Baker', searches: ['sourdough starter feeding schedule'] };
const TARGET = 'https://www.kingarthurbaking.com/recipes/bread-recipes';

test('the first ordinary result for the site is clicked, never the advertisement', async () => {
  const good = throughBing(TARGET);
  const page = fakePage({
    results: { bing: [{ attr: 'https://www.bing.com/aclick?ld=ad1', text: 'Sponsored: buy flour' }, { attr: throughBing('https://www.allrecipes.com/recipes/bread/'), text: 'Bread recipes' }, { attr: good, text: 'Bread recipes | King Arthur Baking' }, { attr: throughBing('https://www.kingarthurbaking.com/blog'), text: 'Blog' }] },
    leads: { [good]: { url: TARGET, referer: 'https://www.bing.com/' } },
  });
  const search = createSearch({ random: () => 0.1 });
  const arrival = await search(page, { persona: PERSONA, url: TARGET });
  assert.equal(arrival.ok, true, arrival.reason);
  assert.equal(arrival.engine, 'bing');
  assert.equal(arrival.query, 'sourdough starter feeding schedule');
  assert.equal(arrival.url, TARGET);
  assert.equal(arrival.referrer, 'https://www.bing.com/');
  assert.deepEqual(page.clicks, [good]);
  assert.equal(page.loads.length, 1, 'the first query found it');
});

test('a fresh search from the persona\'s stock is the one typed; with none, the persona\'s own', async () => {
  const good = throughBing(TARGET);
  const page = fakePage({ results: { bing: [{ attr: good, text: 'Bread recipes' }] }, leads: { [good]: { url: TARGET, referer: 'https://www.bing.com/' } } });
  const taken = [];
  const arrival = await createSearch({ random: () => 0.1, take: (persona, url) => (taken.push([persona.name, url]), 'why is my sourdough starter runny') })(page, { persona: PERSONA, url: TARGET });
  assert.equal(arrival.ok, true, arrival.reason);
  assert.equal(arrival.query, 'why is my sourdough starter runny');
  assert.deepEqual(taken, [['Sourdough Baker', TARGET]], 'asked for the page being opened');
  // Nothing in stock, or a stock that cannot be read: the persona's own search, as before.
  assert.equal((await createSearch({ random: () => 0.1, take: () => null })(page, { persona: PERSONA, url: TARGET })).query, 'sourdough starter feeding schedule');
  assert.equal((await createSearch({ random: () => 0.1, take: () => { throw new Error('the file is gone'); } })(page, { persona: PERSONA, url: TARGET })).query, 'sourdough starter feeding schedule');
  assert.equal(page.loads.length, 3, 'one results page for each arrival: each query found the site at once');
  // Half the time the site's own name is tried first; when that finds it, the fresh search is not spent.
  let spent = 0;
  const byName = await createSearch({ random: () => 0.9, take: () => (spent++, 'never typed') })(page, { persona: PERSONA, url: TARGET });
  assert.equal(byName.query, 'kingarthurbaking');
  assert.equal(spent, 0, 'nothing was taken from the stock');
  // Asked for again on the second engine, the persona's query is the same one: it is not taken twice.
  let takes = 0;
  const duck = throughDuck(TARGET);
  const twice = fakePage({ leads: { [duck]: { url: TARGET, referer: 'https://html.duckduckgo.com/' } } });
  twice.evaluate = async (fn) => {
    if (fn.name === 'challengeProbe') return /bing\.com/.test(twice.current) ? { title: 'Just a moment...', bodyText: '' } : { title: 'x - Search', bodyText: 'results' };
    return [{ attr: duck, text: 'Bread recipes' }];
  };
  const secondEngine = await createSearch({ random: () => 0.1, take: () => (takes++, 'a fresh search asked once') })(twice, { persona: PERSONA, url: TARGET });
  assert.equal(secondEngine.engine, 'duckduckgo', 'the first engine asked for a check and was left alone');
  assert.equal(secondEngine.query, 'a fresh search asked once');
  assert.equal(takes, 1);
  // Every query typed is reported, in order, whether or not it led anywhere.
  assert.deepEqual(secondEngine.asked, ['a fresh search asked once']);
  const both = await createSearch({ random: () => 0.1 })(page, { persona: { name: 'Sourdough Baker', searches: ['sourdough starter feeding schedule'] }, url: 'https://www.kingarthurbaking.com/recipes/bread-recipes' });
  assert.deepEqual(both.asked, ['sourdough starter feeding schedule']);
  const nowhere = await createSearch({ random: () => 0.1, engines: ['bing'] })(fakePage({ results: { bing: [] } }), { persona: PERSONA, url: 'https://www.bbcgoodfood.com/' });
  assert.equal(nowhere.ok, false);
  assert.deepEqual(nowhere.asked, ['sourdough starter feeding schedule', 'bbcgoodfood'], 'both were typed before the arrival was given up');
  assert.deepEqual((await createSearch({ random: () => 0.1 })(fakePage({ results: { bing: [] } }), { persona: PERSONA, url: 'https://www.bbcgoodfood.com/' })).asked, [...nowhere.asked, ...nowhere.asked], 'and the second engine is asked the same two');
  // A fresh search that suits the page goes first, whatever the dice say.
  let suit = false;
  const topical = createSearch({
    random: () => 0.9,
    suits: () => suit,
    take: () => (takes++, 'a search that suits the page'),
  });
  const seen = [];
  const ordered = fakePage({});
  ordered.evaluate = async (fn) => {
    if (fn.name === 'challengeProbe') return { title: 'x - Search', bodyText: 'results' };
    if (fn.name !== 'bingResults') return 'complete';
    seen.push(new URL(ordered.current).searchParams.get('q'));
    return [{ attr: throughBing('https://www.allrecipes.com/recipes/bread/'), text: 'Bread recipes' }, { attr: good, text: 'Bread recipes' }];
  };
  ordered.clickLink = async () => {
    ordered.current = TARGET;
    ordered.mainDocument = { url: TARGET, referer: 'https://www.bing.com/', at: Date.now() };
    return true;
  };
  suit = true;
  assert.equal((await topical(ordered, { persona: PERSONA, url: TARGET })).query, 'a search that suits the page');
  suit = false;
  assert.equal((await topical(ordered, { persona: PERSONA, url: TARGET })).query, 'kingarthurbaking', 'otherwise the dice decide, as before');
  assert.deepEqual(seen, ['a search that suits the page', 'kingarthurbaking']);
});

test('the second query is tried when the first finds nothing', async () => {
  const good = throughBing(TARGET);
  const page = fakePage({
    results: { bing: [{ attr: throughBing('https://www.allrecipes.com/recipes/bread/'), text: 'Bread recipes' }] },
    leads: { [good]: { url: TARGET, referer: 'https://www.bing.com/' } },
  });
  // The navigational query ("kingarthurbaking") is the one that finds it.
  page.evaluate = async (fn) => {
    if (fn.name === 'challengeProbe') return { title: 'x - Search', bodyText: 'results' };
    return /kingarthurbaking/.test(page.current) ? [{ attr: good, text: 'King Arthur Baking' }] : [{ attr: throughBing('https://www.allrecipes.com/recipes/bread/'), text: 'Bread recipes' }];
  };
  const arrival = await createSearch({ random: () => 0.1 })(page, { persona: PERSONA, url: TARGET });
  assert.equal(arrival.ok, true, arrival.reason);
  assert.equal(arrival.query, 'kingarthurbaking');
  assert.equal(page.loads.length, 2);
});

test('an arrival is not claimed unless the request itself carries the search as referrer', async () => {
  const good = throughBing(TARGET);
  for (const referer of ['', 'https://www.bing.com.acme.example/', 'https://elsewhere.example/']) {
    const page = fakePage({ results: { bing: [{ attr: good, text: 'Bread recipes' }] }, leads: { [good]: { url: TARGET, referer } } });
    const arrival = await createSearch({ random: () => 0.1 })(page, { persona: PERSONA, url: TARGET });
    assert.equal(arrival.ok, false, `referrer "${referer}"`);
    assert.match(arrival.reason, /referrer/);
  }
});

test('a click that does not open the site is reported, not assumed', async () => {
  const good = throughBing(TARGET);
  const page = fakePage({ results: { bing: [{ attr: good, text: 'Bread recipes' }] }, leads: { [good]: { url: 'https://www.bing.com/search?q=bread' } } });
  const arrival = await createSearch({ random: () => 0.1 })(page, { persona: PERSONA, url: TARGET });
  assert.equal(arrival.ok, false);
  assert.match(arrival.reason, /did not open/);
});

test('with no ordinary result for the site, nothing is clicked and the caller goes direct', async () => {
  const page = fakePage({ results: { bing: [{ attr: throughBing('https://en.wikipedia.org/wiki/Bread'), text: 'Bread' }], duckduckgo: [{ attr: throughDuck('https://en.wikipedia.org/wiki/Bread'), text: 'Bread' }] } });
  const arrival = await createSearch({ random: () => 0.1 })(page, { persona: PERSONA, url: TARGET });
  assert.equal(arrival.ok, false);
  assert.match(arrival.reason, /no ordinary result/);
  assert.deepEqual(page.clicks, []);
  assert.equal(page.loads.length, 4, 'both queries on both engines');
});

test('a search engine that asks for a bot check is left alone and not asked again in that session', async () => {
  const good = throughDuck(TARGET);
  const page = fakePage({ results: { duckduckgo: [{ attr: good, text: 'Bread recipes' }] }, probe: (url) => (/bing\.com/.test(url) ? { title: 'One last step', bodyText: 'Verify you are human' } : { title: 'x at DuckDuckGo', bodyText: 'results' }), leads: { [good]: { url: TARGET, referer: 'https://html.duckduckgo.com/' } } });
  const search = createSearch({ random: () => 0.1 });
  const first = await search(page, { persona: PERSONA, url: TARGET });
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.engine, 'duckduckgo');
  assert.equal(page.loads.filter((u) => /bing\.com/.test(u)).length, 1, 'Bing was asked once');
  const second = await search(page, { persona: PERSONA, url: 'https://www.kingarthurbaking.com/blog' });
  assert.equal(page.loads.filter((u) => /bing\.com/.test(u)).length, 1, 'and not again for the rest of the session');
  assert.equal(second.engine, 'duckduckgo', 'the second visit only had the other engine to ask');
});

test('a failed search page is not treated as a bot check but ends that engine for the visit', async () => {
  const page = fakePage({ results: { duckduckgo: [] } });
  page.goto = async (url) => {
    if (/bing\.com/.test(url)) throw new Error('net::ERR_CONNECTION_RESET');
    page.loads.push(url);
    page.current = url;
    return { status: 200, loaded: true };
  };
  const arrival = await createSearch({ random: () => 0.1 })(page, { persona: PERSONA, url: TARGET });
  assert.equal(arrival.ok, false);
  assert.ok(page.loads.some((u) => /duckduckgo/.test(u)), 'the second engine was still tried');
});

test('the site a result must lead to is the whole site, not one page', () => {
  assert.equal(siteKey('https://www.kingarthurbaking.com/blog/sourdough-starter'), siteKey('https://www.kingarthurbaking.com/recipes/bread-recipes'));
  assert.notEqual(siteKey('https://kingarthurbaking.com.example.org/'), siteKey('https://www.kingarthurbaking.com/'));
});
