'use strict';
// A small stand-in for the web, served over HTTPS on 127.0.0.1 only, for the
// offline tests. Its pages link to each other the way a real site does and
// pull in third-party resources from made-up tracker hosts, which the test
// browser is pointed back at this same server (see HOST_ARGS). It is HTTPS,
// with a certificate made afresh each time (stand-in-certificate.js), because
// browsers only expose things such as client hints and notifications on
// secure pages. Everything the browser requests is recorded, so tests can
// check what was really sent rather than what the code meant to send.

const https = require('node:https');
const path = require('node:path');
const { makeCertificate } = require('./stand-in-certificate');

const SITE = 'site.one.test';
const ADS = 'ads.two.test';
const METRICS = 'metrics.three.test';
// Not covered by HOST_ARGS, so it never resolves: a stand-in for a tracker a
// DNS filter or firewall keeps from connecting.
const BLOCKED = 'never.resolves.invalid';

// Tells the test browser to send every made-up ".test" name to this server
// and to accept the throwaway certificate. Tests only; the app never does.
const HOST_ARGS = ['--host-resolver-rules=MAP *.test 127.0.0.1', '--ignore-certificate-errors'];
// Other names the same server answers to, so a test can spread a persona's
// sites over several "sites" the way a real list does.
const OTHER_SITES = ['journal.five.test', 'notes.six.test'];

// The stand-in for data/adtech-domains.json: two made-up services.
const AD_ENTRIES = [
  { key: 'two.test', company: 'Fixture Ads', category: 'advertising' },
  { key: 'metrics.three.test', company: 'Fixture Metrics', category: 'analytics' },
];

const CERT = makeCertificate(); // once for this run of the tests

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

const ARTICLES = [
  ['article/a-sourdough-starter-guide', 'How to raise a lively sourdough starter', 'A starter is flour and water left to attract wild yeast. Feed it once a day at room temperature, keep it in a jar with a loose lid, and watch for the doubling that tells you it is strong enough to bake with.'],
  ['guide/baking-steel-vs-stone', 'Baking steel or baking stone for a home oven', 'A steel conducts heat faster than a stone, so the base of a loaf springs before the crumb sets. Stones are cheaper and gentler; steels are heavier and demand a fifty-second preheat less.'],
  ['article/why-the-oval-brotform-wins', 'Why an oval banneton suits batards better', 'A round banneton fights a long loaf. An oval one lets the dough fold along its seam and releases cleanly when you turn it out onto the peel.'],
  ['article/reading-the-crust-by-ear', 'Listening for the crackle: judging a cooled loaf', 'A loaf sings as it cools. A long, uneven crackle means a crisp crust and an even bake; silence usually means the crust is still soft with steam.'],
  ['guide/hydration-explained-simply', 'What bakers mean by hydration, in plain words', 'Hydration is water as a percentage of flour weight. Higher numbers make an open, holey crumb and a stickier dough; lower numbers make a tidy sandwich loaf.'],
];

function resources(port) {
  return `<img src="https://${ADS}:${port}/pixel.gif" width="1" height="1" alt="">
<script src="https://${ADS}:${port}/ad.js"></script>
<script src="https://${METRICS}:${port}/metrics.js"></script>
<img src="https://${BLOCKED}:${port}/never-arrives.gif" width="1" height="1" alt="">`;
}

function articleLinks() {
  return ARTICLES.map(([slug, title]) => `<li><a href="/${slug}">${title}</a></li>`).join('\n');
}

function page(title, intro, port, extra = '') {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
${[1, 2, 3, 4, 5, 6].map((n) => `<p>${intro} Paragraph ${n} elaborates: the same ideas apply at every scale, from a single jar on a counter to a bakery rack, and the only real teacher is repetition with notes.</p>`).join('\n')}
<ul>${articleLinks()}</ul>
<ul><li><a href="/echo">Show what the server saw from this browser</a></li></ul>
${extra}
<p id="footnote">A footnote at the foot of the page.</p>
${resources(port)}
</body></html>`;
}

// Links a persona must leave alone, however ordinary they are made to look.
const HOME_LINKS = `
<ul>
<li><a href="/${ARTICLES[0][0]}">How to raise a lively sourdough starter</a></li>
<li><a href="/${ARTICLES[1][0]}">Baking steel or baking stone for a home oven</a></li>
<li><a href="/elsewhere-off-site">Nothing lives at this address</a></li>
</ul>
<p>Links a persona must leave alone, whatever they are called:</p>
<p><a href="https://elsewhere.four.test:PORT/x">A perfectly ordinary looking link to another site entirely</a></p>
<p><a href="/article/sponsored-note" rel="sponsored">Sponsored: the flour that changed my baking forever</a></p>
<p><a href="/cart">Your shopping cart is waiting right here</a></p>
<p><a href="/files/manual.pdf">Download the complete baking manual today</a></p>
<p><a href="/article/a-sourdough-starter-guide" target="_blank">How to raise a lively sourdough starter</a></p>
<p><a href="#footnote">Jump straight down to the footnote below</a></p>
<p><a href="/account/signin">Sign in to your account to keep reading more</a></p>
`;

// What a page can find out about the browser, for the fingerprint check.
const FINGERPRINT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fingerprint</title></head>
<body><pre id="out">working</pre>
<script>
(async () => {
  const fp = {
    webdriver: navigator.webdriver,
    userAgent: navigator.userAgent,
    brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
    platform: navigator.userAgentData ? navigator.userAgentData.platform : null,
    navigatorPlatform: navigator.platform,
    languages: navigator.languages,
    plugins: navigator.plugins.length,
    hasChrome: Boolean(window.chrome && (window.chrome.runtime || window.chrome.app)),
    visibility: document.visibilityState,
    hasFocus: document.hasFocus(),
    screen: [screen.width, screen.height],
    outer: [window.outerWidth, window.outerHeight],
    inner: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
    position: [window.screenX, window.screenY],
    notification: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    hardwareConcurrency: navigator.hardwareConcurrency,
    touchPoints: navigator.maxTouchPoints,
  };
  try {
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      fp.full = await navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'platformVersion', 'fullVersionList']);
    }
  } catch (err) { fp.full = String(err); }
  window.__fp = fp;
  document.getElementById('out').textContent = JSON.stringify(fp, null, 1);
})();
</script></body></html>`;

// A page that carries advertisements, for the effect check. The adverts look
// the way real ones do: links inside a block the page marks as promoted, a
// link marked sponsored, and advertising code whose answer names advertisers.
// None of them may ever be opened.
const WITH_ADS = (port) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture Journal: a page with adverts</title></head>
<body><h1>A page with adverts</h1>
<p>An ordinary article stands here, paragraph after paragraph, so that the adverts below have a page to sit under.</p>
<ul>${articleLinks()}</ul>
<aside class="widget taboola-widget" id="taboola-below-article">
<h4>Promoted stories for you</h4>
<a href="/redirect?to=https%3A%2F%2Fbakery-shop.example%2Fsourdough-kits">The best sourdough starter kits for home bakers</a>
<a href="https://${ADS}:${port}/click?adurl=https%3A%2F%2Fkitchen-gadgets.example%2Fdeals">Save on kitchen scales and gadgets this week</a>
<a href="/article/sponsored-note">Sponsored: the flour that changed my baking forever</a>
</aside>
<p><a rel="sponsored" href="https://espresso-machines.example/grinders">Espresso grinders compared by the experts this year</a></p>
<script src="https://${ADS}:${port}/bids.js"></script>
<script src="https://${METRICS}:${port}/recs.json"></script>
${resources(port)}
</body></html>`;

// The advertising code's answer: who bid, and for whom. Plus, from the
// analytics service, a list of ordinary "read next" links that must not
// be mistaken for adverts.
const BIDS = `window.__bids = {"seatbid":[{"bid":[{"id":"1","impid":"a","price":1.25,"adm":"<a href=\\"https://flour-mills.example/\\">Stone-milled flour</a>","adomain":["flour-mills.example"],"crid":"7","w":300,"h":250}]},{"bid":[{"id":"2","impid":"a","price":0.80,"adm":"<a href=\\"https://baking-steel.example/steel\\">Baking steel</a>","adomain":["baking-steel.example"],"crid":"9","w":300,"h":250}]}],"cur":"USD"};`;
const RECS = `{"items":[{"title":"Read next: a guide to starters","url":"https://organic-article.example/a"},{"title":"Another story from the journal","url":"https://organic-article.example/b"}]}`;

const CHALLENGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Just a moment...</title></head>
<body><h1>Just a moment...</h1><p>Verify you are human</p><p>Checking your browser before letting you in.</p></body></html>`;

// A sign-in page (a place to type a password, and the word for it in the
// address and the title), and an article that is only about signing in to
// something. The first is left alone; the second is reading.
const SIGN_IN = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head>
<body><h1>Sign in</h1>
<form method="post"><label>Email <input type="email" name="email"></label> <label>Password <input type="password" name="password"></label> <button type="submit">Sign in</button></form>
<p><a href="/">Back to the journal</a></p>
</body></html>`;
const SIGN_IN_GUIDE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>How to sign in to your router</title></head>
<body><h1>How to sign in to your router</h1><p>${'The address is printed on the label underneath. '.repeat(60)}</p></body></html>`;

// A page whose links mostly lead nowhere: two are dead, one is worth reading.
const DEAD_LINKS = (port) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture Journal: a page of dead links</title></head>
<body><h1>A page of dead links</h1>
<p>Every link here looks the same. Two of them lead to pages that are not there.</p>
<ul>
<li><a href="/status/404">A guide that was taken down last year</a></li>
<li><a href="/status/500">A recipe whose page is broken today</a></li>
<li><a href="/${ARTICLES[0][0]}">How to raise a lively sourdough starter</a></li>
</ul>
${resources(port)}
</body></html>`;

function statusPage(code) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Nothing here</title></head><body><h1>${code}</h1></body></html>`;
}

// A shop page with a machine-readable price, and the buying links a scan
// must leave alone.
const PRODUCT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Bread Flour, 5 lb | Fixture Shop</title>
<meta property="product:price:amount" content="24.99"><meta property="product:price:currency" content="USD">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Bread Flour","sku":"BF-5","offers":{"@type":"Offer","price":24.99,"priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script>
</head>
<body><h1>Bread Flour, 5 lb</h1><p>$24.99</p>
<ul><li><a href="/cart">Add to cart</a></li><li><a href="/checkout">Buy now</a></li><li><a href="/account/signin">Sign in for member pricing</a></li></ul>
</body></html>`;

// A page that shows a price to the eye only.
const PRODUCT_NO_PRICE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Starter Jar | Fixture Shop</title></head>
<body><h1>Starter Jar</h1><p>Twelve dollars at the market stall.</p><ul><li><a href="/cart">Add to cart</a></li></ul></body></html>`;

// Stand-ins for the two search engines a session arrives through. They list
// results the way the real pages do (which is what the arrival code reads):
// an advertisement at the top, which must never be clicked, then ordinary
// results, only some of which lead where the session is headed. A query with
// "check" in it gets a bot check from the first and "challenge" from the
// second; a query off the stand-in persona's topics gets no results.
const RESULT_TITLE = 'How to raise a lively sourdough starter';
const pack64 = (to) => Buffer.from(to).toString('base64').split('+').join('-').split('/').join('_').replace(/=+$/, '');
// A query with "many" in it also lists a dozen pages of their own, spread over
// four sites: enough for a persona to be made out of them (live/forge.live.test.js).
const SPREAD = ['site.one.test', 'elsewhere.four.test', 'journal.five.test', 'notes.six.test'];
const manyResults = (q, port, item) =>
  /many/i.test(q)
    ? SPREAD.flatMap((host, h) => [0, 1, 2].map((n) => item(`https://${host}:${port}/found/${q.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${h}${n}`, `Notes on ${q}, part ${h + 1}.${n + 1}`)))
    : [];

function bingLike(q, port) {
  const engine = `engine.seven.test:${port}`;
  const through = (to) => `https://${engine}/ck/a?!&&p=${'ab'.repeat(20)}&ptn=3&u=a1${pack64(to)}&ntb=1`;
  const item = (to, title) => `<li class="b_algo"><h2><a href="${through(to)}" h="ID=SERP,1.2" target="_blank">${title}</a></h2></li>`;
  const hasResults = /sourdough|steel|banneton/i.test(q); // the stand-in persona's topics
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${q} - Search</title></head><body><ol id="b_results">
<li class="b_ad"><h2><a href="https://${engine}/aclick?ld=advertisement">Sponsored: the fastest way to a lively starter</a></h2></li>
${(hasResults ? [item(`https://elsewhere.four.test:${port}/x`, 'Somewhere else entirely'), item(`https://${SITE}:${port}/article/a-sourdough-starter-guide`, RESULT_TITLE), item(`https://${SITE}:${port}/guide/baking-steel-vs-stone`, 'Baking steel or baking stone for a home oven')] : [`<li class="b_no"><h1>There are no results for ${q}</h1></li>`]).concat(manyResults(q, port, item)).join(' ')}
</ol></body></html>`;
}

function duckLike(q, port) {
  const engine = `search.seven.test:${port}`;
  const through = (to) => `//${engine}/l/?uddg=${encodeURIComponent(to)}&rut=${'c'.repeat(32)}`;
  const item = (to, title) => `<div class="result results_links"><div class="links_main result__body"><h2 class="result__title"><a class="result__a" href="${through(to)}">${title}</a></h2></div></div>`;
  const hasResults = /sourdough|steel|banneton/i.test(q); // the stand-in persona's topics
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${q} at DuckDuckGo</title></head><body>
<div class="results"><div class="result result--ad"><a class="result__a" href="https://${engine}/aclick?ld=advertisement">Sponsored: the fastest way to a lively starter</a></div>
${(hasResults ? [item(`https://elsewhere.four.test:${port}/x`, 'Somewhere else entirely'), item(`https://${SITE}:${port}/article/a-sourdough-starter-guide`, RESULT_TITLE)] : [`<div class="no-results">No results found for ${q}.</div>`]).concat(manyResults(q, port, item)).join(' ')}
</div></body></html>`;
}

// Starts the server. Resolves to { port, origin, url(path), requests, close }.
function startFixture() {
  const requests = [];
  const server = https.createServer(CERT, (req, res) => {
    const url = new URL(req.url, `https://${SITE}`);
    requests.push({ method: req.method, path: url.pathname, host: req.headers.host, headers: req.headers, query: url.search });
    const port = server.address().port;
    const send = (status, type, body) => {
      res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
      res.end(body);
    };
    const reply = () => {
      if (url.pathname === '/pixel.gif') return req.method === 'POST' ? send(204, 'text/plain', '') : send(200, 'image/gif', PIXEL);
      if (url.pathname === '/ad.js') return send(200, 'text/javascript', `document.body.dataset.adScript = "ran";\nfetch("https://${ADS}:" + location.port + "/beacon", { method: "POST", mode: "no-cors" });\n`);
      if (url.pathname === '/beacon') return send(204, 'text/plain', '');
      if (url.pathname === '/metrics.js') return send(200, 'text/javascript', 'document.body.dataset.metrics = "ran";\n');
      if (url.pathname === '/echo') return send(200, 'application/json', JSON.stringify({ method: req.method, path: url.pathname, headers: req.headers }, null, 1));
      if (url.pathname === '/fingerprint') return send(200, 'text/html; charset=utf-8', FINGERPRINT);
      if (url.pathname === '/challenge') return send(200, 'text/html; charset=utf-8', CHALLENGE);
      if (url.pathname === '/account/login') return send(200, 'text/html; charset=utf-8', SIGN_IN);
      if (url.pathname === '/router-sign-in') return send(200, 'text/html; charset=utf-8', SIGN_IN_GUIDE);
      if (url.pathname === '/dead-links') return send(200, 'text/html; charset=utf-8', DEAD_LINKS(port));
      if (url.pathname === '/with-ads') return send(200, 'text/html; charset=utf-8', WITH_ADS(port));
      if (url.pathname === '/bids.js') return send(200, 'text/javascript', BIDS);
      if (url.pathname === '/recs.json') return send(200, 'application/json; charset=utf-8', RECS);
      if (url.pathname === '/product') return send(200, 'text/html; charset=utf-8', PRODUCT);
      if (url.pathname === '/product/no-price') return send(200, 'text/html; charset=utf-8', PRODUCT_NO_PRICE);
      if (url.pathname === '/cart' || url.pathname === '/checkout') return send(200, 'text/html; charset=utf-8', '<!doctype html><html><head><title>Bought</title></head><body><h1>Something was put in a cart or bought</h1></body></html>');
      if (url.pathname === '/redirect' || url.pathname === '/click') {
        res.writeHead(302, { location: url.searchParams.get('to') || url.searchParams.get('adurl') || '/', 'cache-control': 'no-store' });
        return res.end();
      }
      if (url.pathname.startsWith('/status/')) return send(Number(url.pathname.split('/')[2]) || 500, 'text/html; charset=utf-8', statusPage(url.pathname.split('/')[2]));
      if (url.pathname === '/search' || url.pathname === '/html/') {
        const q = String(url.searchParams.get('q') || '');
        // "check" in a query trips the first engine, "challenge" the second.
        if (url.pathname === '/search' ? /check/i.test(q) : /challenge/i.test(q)) return send(200, 'text/html; charset=utf-8', CHALLENGE);
        return send(200, 'text/html; charset=utf-8', url.pathname === '/search' ? bingLike(q, port) : duckLike(q, port));
      }
      if (url.pathname === '/aclick') return send(200, 'text/html; charset=utf-8', '<!doctype html><html><head><title>Advertisement</title></head><body><h1>An advertisement was clicked</h1></body></html>');
      if (url.pathname === '/ck/a' || url.pathname === '/l/') {
        const to = url.pathname === '/ck/a' ? Buffer.from(String(url.searchParams.get('u') || '').slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : url.searchParams.get('uddg');
        res.writeHead(302, { location: /^https?:/.test(to || '') ? to : '/', 'cache-control': 'no-store' });
        return res.end();
      }
      if (url.pathname === '/' || !path.extname(url.pathname)) {
        const article = ARTICLES.find(([slug]) => `/${slug}` === url.pathname);
        const extra = url.pathname === '/' ? HOME_LINKS.replace('PORT', String(port)) : '';
        return send(200, 'text/html; charset=utf-8', page(article ? article[1] : 'Fixture Journal', article ? article[2] : 'A small publication about home baking, with a handful of articles and no other purpose than being read.', port, extra));
      }
      send(404, 'text/html; charset=utf-8', statusPage(404));
    };
    const slow = Number(url.searchParams.get('ms') || 0);
    if (slow) setTimeout(reply, slow);
    else reply();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const origin = `https://${SITE}:${port}`;
      resolve({ port, origin, url: (p) => origin + p, urlOn: (host, p) => `https://${host}:${port}${p}`, requests, close: () => new Promise((r) => server.close(r)) });
    });
  });
}


// How a test points the arrival code at the stand-ins above.
function searchOverrides(port) {
  return {
    bing: { origin: `https://engine.seven.test:${port}` },
    duckduckgo: { origin: `https://search.seven.test:${port}` },
  };
}
const SEARCH_ENGINES = { overrides: searchOverrides, hostBing: 'engine.seven.test', hostDuck: 'search.seven.test' };
module.exports = { startFixture, HOST_ARGS, AD_ENTRIES, OTHER_SITES, SITE, ADS, METRICS, BLOCKED, ARTICLES, SEARCH_ENGINES, PRODUCT_PRICE: 24.99 };
