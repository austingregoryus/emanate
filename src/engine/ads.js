'use strict';
// What is being advertised on a page, read without clicking anything. Two
// places are looked at: the links the page itself shows as advertisements
// (native and sponsored blocks, written into the page), and the answers the
// page's advertising code receives, which for many services name the
// advertiser ("adomain" and the like). From each, the advertiser's own domain
// is worked out. An advertisement is never opened, clicked or interacted with.

const { siteKey, classify } = require('./trackers');

// Read in the page: the links that sit in something the page marks as
// advertising, with the words shown with them.
function adLinks() {
  const words = /(^|[^a-z0-9])(ad|ads|advert|adverts|advertisement|advertisements|sponsor|sponsored|sponsors|promo|taboola|outbrain|mgid|revcontent|zergnet|adsbygoogle)(?=$|[^a-z0-9])/i;
  const parts = /gpt-ad|advert|sponsor|taboola|outbrain|mgid|revcontent|zergnet|adsbygoogle|adslot|ad-slot|ad_slot/i;
  const nameOf = (el) => {
    const cls = typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '';
    return `${el.id || ''} ${cls} ${el.getAttribute('data-testid') || ''} ${el.getAttribute('data-component') || ''} ${el.getAttribute('aria-label') || ''}`;
  };
  // Smallest blocks first, so that a whole page layout named "ads-wrapper"
  // does not hand over the site's own navigation.
  const blocks = [];
  for (const el of document.querySelectorAll('[id], [class], [data-testid], [data-component]')) {
    if (['HTML', 'BODY', 'MAIN', 'NAV', 'HEADER', 'FOOTER'].includes(el.tagName)) continue;
    const name = nameOf(el);
    if (!words.test(name) && !parts.test(name)) continue;
    const anchors = el.querySelectorAll('a[href]');
    if (!anchors.length || anchors.length > 40) continue;
    if ((el.textContent || '').length > 5000) continue;
    blocks.push({ el, anchors: Array.from(anchors) });
  }
  blocks.sort((a, b) => a.anchors.length - b.anchors.length);
  const taken = new Set();
  for (const block of blocks) for (const a of block.anchors) taken.add(a);
  for (const a of document.querySelectorAll('a[rel~="sponsored"]')) taken.add(a);
  const text = (a) => ((a.textContent || '') + ' ' + ((a.querySelector('img[alt]') || {}).alt || '')).replace(/\s+/g, ' ').trim();
  return Array.from(taken)
    .slice(0, 300)
    .map((a) => ({ href: a.getAttribute('href'), text: text(a).slice(0, 160), rel: a.rel || '' }))
    .filter((a) => a.href && a.text.split(' ').length >= 3);
}

// Where a link really leads, when it goes through an advertising service.
const DESTINATION_KEYS = ['adurl', 'url', 'u', 'uddg', 'target', 'redirect', 'redirect_url', 'redirecturl', 'dest', 'destination', 'to', 'landing', 'landing_url', 'click_url', 'clickurl', 'link', 'r'];
// Addresses that exist only to send a click on: without a destination written
// in them, there is no advertiser to be found in them.
const CLICK_TRACKER = /\/(a?click|ck\/a|trackclk|click\.json|redirect|track|clk)\b/i;

// Some services pack the destination into a parameter as base64 behind a
// marker ("a1…"), the way Bing does.
function packedDestination(value) {
  if (typeof value !== 'string' || !value.startsWith('a1')) return null;
  try {
    const text = Buffer.from(value.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return /^https?:\/\//i.test(text) ? text : null;
  } catch {
    return null;
  }
}

// Addresses that turn up inside an advertisement but are the advertising
// industry's own ("why this ad" notices, the AdChoices programme) or the
// browser's help pages: nobody's product, and not an advertiser.
const NOT_AN_ADVERTISER = new Set(['youradchoices.com', 'youronlinechoices.com', 'adchoices.com', 'adchoices.org', 'adssettings.google.com', 'support.google.com', 'policies.google.com']);
const isAnAdvertiser = (target) => {
  const host = target.hostname.replace(/^www\./, '').toLowerCase();
  return Boolean(host) && !NOT_AN_ADVERTISER.has(host) && !NOT_AN_ADVERTISER.has(siteKey(target.href));
};

// Returns the advertiser's domain for a link, or null when the link is not an
// advertisement, leads to the page's own site, or names no destination.
function advertiserFrom(href, pageUrl, index) {
  let u;
  let page;
  try {
    u = new URL(href, pageUrl);
    page = new URL(pageUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  let destination = null;
  for (const key of DESTINATION_KEYS) {
    const value = u.searchParams.get(key);
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) {
      destination = value;
      break;
    }
    if (looksLikeAddress(value)) {
      destination = `https://${value}`; // written without its "https://"
      break;
    }
  }
  if (!destination) destination = packedDestination(u.searchParams.get('u'));
  if (!destination && (classify(u.href, index) || CLICK_TRACKER.test(u.pathname))) return null; // an advertising service's own address, with no destination written in it
  try {
    const target = new URL(destination || u.href);
    if (classify(target.href, index)) return null; // still a tracker, not an advertiser
    const domain = siteKey(target.href);
    if (domain === siteKey(page.href)) return null; // the site linking to itself is not an advertiser
    if (!isAnAdvertiser(target)) return null; // the industry's own "why this ad" page, inside the advert
    return { domain, url: target.href.slice(0, 300) };
  } catch {
    return null;
  }
}

// The addresses named in the answers an advertising service sends back.
const ADOMAIN = /"adomain"\s*:\s*(\[(?:[^\]"\\]|\\.)*\]|"(?:[^"\\]|\\.)*")/g;
const NAMED = /"(?:advertiser(?:Domain|_domain|Domains|_domains)?|displayUrl|display_url|landingPage|landing_page|landingUrl|landing_url|advertiser_url|clickUrl|click_url|destinationUrl|destination_url|redirect_url)"\s*:\s*(\[(?:[^\]"\\]|\\.)*\]|"(?:[^"\\]|\\.)*")/g;
const looksLikeAddress = (value) => /^(?:https?:\/\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+?(?::\d+)?(?:[/?#]|$)/i.test(value);

function domainsIn(jsonish) {
  const out = [];
  const text = String(jsonish || '');
  const take = (value) => {
    for (const piece of value.slice(1, -1).split(',')) {
      const clean = piece.trim().replace(/^"|"$/g, '').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      if (clean && looksLikeAddress(clean)) out.push(clean);
    }
  };
  for (const match of text.matchAll(ADOMAIN)) take(match[1]);
  for (const match of text.matchAll(NAMED)) take(match[1]);
  return out;
}

// Advertisers in one answer body: those named outright, and, when the body is
// (or wraps) JSON, the destinations of entries that are marked as adverts.
function advertisersIn(body, { pageUrl, index, maxBytes = 1500000 }) {
  const text = String(body || '');
  if (text.length > maxBytes) return [];
  const found = new Map(); // domain -> url
  const add = (address) => {
    try {
      const target = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
      if (classify(target.href, index)) return;
      const domain = siteKey(target.href);
      if (!domain.includes('.') || (pageUrl && domain === siteKey(pageUrl))) return;
      if (!isAnAdvertiser(target)) return;
      if (!found.has(domain)) found.set(domain, target.href.slice(0, 300));
    } catch {
      /* not an address */
    }
  };
  for (const address of domainsIn(text)) add(address);
  let parsed = null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      parsed = null; // not JSON, or not whole
    }
  }
  if (parsed) {
    const adMarkers = ['adomain', 'advertiser', 'advertiserDomain', 'advertiser_domain', 'campaign', 'campaign_code', 'campaignCode', 'is_blurbed', 'sponsored', 'paid', 'cpm', 'crid', 'creative_id', 'adId', 'imp_id', 'price'];
    const urlKeys = ['url', 'landingPage', 'landing_url', 'displayUrl', 'display_url', 'clickUrl', 'click_url', 'adurl', 'destinationUrl', 'destination_url', 'link'];
    let seen = 0;
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 12 || seen > 20000) return;
      seen++;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1);
        return;
      }
      const keys = Object.keys(node);
      const isAd = keys.some((k) => adMarkers.includes(k)) || node.origin === 'sponsored' || node.visible === false && 'url' in node && 'campaign_code' in node;
      if (isAd) {
        for (const key of ['adomain', 'advertiserDomains', 'advertiser_domains', 'advertiser_domain', 'advertiserDomain']) {
          const value = node[key];
          if (Array.isArray(value)) value.forEach((d) => typeof d === 'string' && add(d));
          else if (typeof value === 'string') add(value);
        }
        // "advertiser": { "domains": [ ... ] }, as some services write it.
        const advertiser = node.advertiser;
        if (advertiser && typeof advertiser === 'object') {
          for (const value of [advertiser.domains, advertiser.domain]) {
            if (Array.isArray(value)) value.forEach((d) => typeof d === 'string' && add(d));
            else if (typeof value === 'string') add(value);
          }
        }
        for (const key of urlKeys) {
          const value = node[key];
          if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
            add(value);
            break;
          }
        }
      }
      for (const key of keys) walk(node[key], depth + 1);
    };
    walk(parsed, 0);
  }
  return [...found].map(([domain, url]) => ({ domain, url }));
}

const AD_CATEGORIES = new Set(['advertising', 'retargeting', 'data-broker', 'verification']);

// Watches one tab while a page loads and settles. `end()` returns the
// advertisers seen, each once, with where it was read from.
function watchAds(tab, index, pageUrl) {
  const fromLinks = new Map();
  const fromAnswers = new Map();
  const candidates = new Map(); // requestId -> address, for answers worth reading once loaded
  const pending = new Set();
  const wants = /^(application|text)\/(x-)?(java|ecma)script|json|(text|application)\/plain/i;
  const onResponse = ({ requestId, response }) => {
    if (!response || !response.url || !wants.test(response.mimeType || '')) return;
    if (!AD_CATEGORIES.has((classify(response.url, index) || {}).category)) return;
    const headers = response.headers || {};
    const length = Number(headers['content-length'] || headers['Content-Length'] || 0);
    if (length > 1500000 || candidates.size > 300) return;
    candidates.set(requestId, response.url);
  };
  // An answer can only be read once it has arrived in full.
  const onLoad = ({ requestId }) => {
    if (!candidates.has(requestId)) return;
    candidates.delete(requestId);
    const run = tab.connection
      .send('Network.getResponseBody', { requestId }, { timeout: 8000 })
      .then(
        (reply) => {
          const body = reply.base64Encoded ? Buffer.from(reply.body || '', 'base64').toString('utf8') : reply.body;
          for (const ad of advertisersIn(body, { pageUrl, index })) if (!fromAnswers.has(ad.domain)) fromAnswers.set(ad.domain, { domain: ad.domain, url: ad.url, text: '', via: 'answer' });
        },
        () => {},
      );
    pending.add(run);
    run.then(() => pending.delete(run));
  };
  tab.connection.on('Network.responseReceived', onResponse);
  tab.connection.on('Network.loadingFinished', onLoad);
  return {
    // The links on the page, read in place.
    async readLinks(current) {
      let links = [];
      try {
        links = await tab.evaluate(adLinks);
      } catch {
        return [];
      }
      const here = current || tab.url();
      for (const link of links) {
        const ad = advertiserFrom(link.href, here, index);
        if (ad && !fromLinks.has(ad.domain)) fromLinks.set(ad.domain, { domain: ad.domain, url: ad.url, text: link.text, via: 'link' });
      }
      return [...fromLinks.values()];
    },
    async end() {
      tab.connection.off('Network.responseReceived', onResponse);
      tab.connection.off('Network.loadingFinished', onLoad);
      await Promise.race([Promise.all([...pending]), new Promise((resolve) => setTimeout(resolve, 4000))]);
      const all = new Map();
      for (const ad of [...fromAnswers.values(), ...fromLinks.values()]) if (!all.has(ad.domain)) all.set(ad.domain, ad);
      return [...all.values()].sort((a, b) => a.domain.localeCompare(b.domain));
    },
  };
}

// Whether an advertisement is about an interest: the advertiser is one of the
// interest's own sites, or the words shown with it mention one of its terms.
function matchesInterest(ad, interest) {
  if (!interest) return false;
  const domains = new Set((interest.domains || []).map((d) => String(d).toLowerCase()));
  if (domains.has(ad.domain)) return true;
  for (const domain of domains) if (ad.domain === domain || ad.domain.endsWith(`.${domain}`)) return true;
  // The advertiser's name, the words shown with the advert and its address are all fair evidence.
  const text = `${ad.domain || ''} ${ad.text || ''} ${ad.url || ''}`.toLowerCase();
  return (interest.keywords || []).some((keyword) => keyword && new RegExp(`(^|[^a-z])${keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(text));
}

module.exports = { adLinks, advertiserFrom, advertisersIn, watchAds, matchesInterest, packedDestination };
