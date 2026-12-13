'use strict';
// Which links a persona may follow from a page it is reading: ordinary
// same-site links to things that look like more reading. Anything that looks
// like advertising, an account, a purchase, a form, a sign-up or a file is
// left alone, however it is labelled.

const BLOCKED_SEGMENTS = new Set([
  'ad', 'ads', 'advert', 'adverts', 'advertising', 'sponsored', 'promo', 'promotion', 'affiliate', 'affiliates', 'partner',
  'cart', 'basket', 'bag', 'checkout', 'payment', 'payments', 'order', 'orders', 'purchase', 'buy',
  'login', 'log-in', 'signin', 'sign-in', 'signup', 'sign-up', 'register', 'registration', 'logout', 'account', 'accounts', 'profile', 'dashboard',
  'subscribe', 'subscription', 'newsletter', 'donate', 'donations', 'membership',
  'search', 'tag', 'tags', 'category', 'author', 'page', // list pages: more links than reading
]);

const BLOCKED_SUBSTRINGS = [
  'advert', 'sponsor', 'affiliate', 'doubleclick', 'partner', 'clickid', 'gclid', 'msclkid', 'fbclid', 'utm_', 'tracking',
  'redirect', 'outbound', 'go-to', 'goto', 'unsubscribe', 'webmail', 'wp-admin', 'wp-login', 'checkout',
];

const DOWNLOAD_EXTENSION = /\.(zip|rar|7z|gz|tgz|tar|exe|msi|dmg|pkg|apk|pdf|docx?|xlsx?|pptx?|csv|xml|json|mp3|m4a|wav|mp4|m4v|avi|mov|mkv|iso|torrent|epub|mobi)$/i;

function sameDocument(a, b) {
  return a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname && a.search === b.search;
}

// `href` and `pageUrl` are absolute; `rel` is the link's rel attribute.
function isSafeInternalLink(href, rel, pageUrl) {
  let target;
  let page;
  try {
    target = new URL(href);
    page = new URL(pageUrl);
  } catch {
    return false;
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
  if (target.username || target.password) return false;
  if (target.hostname !== page.hostname) return false;
  if (sameDocument(target, page)) return false; // "#section" and self links
  if (href.length > 400) return false;
  if (/sponsored|nofollow/i.test(rel || '')) return false;
  const path = target.pathname.toLowerCase();
  const query = target.search.toLowerCase();
  if (DOWNLOAD_EXTENSION.test(path)) return false;
  const segments = path.split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  if (segments.some((s) => BLOCKED_SEGMENTS.has(s))) return false;
  if (BLOCKED_SUBSTRINGS.some((word) => path.includes(word) || query.includes(word))) return false;
  return true;
}

// Picks the links worth following out of everything `page.$$eval('a[href]')`
// returned (each { attr, href, rel, target, text }), in reading order.
function safeLinks(anchors, pageUrl) {
  const seen = new Set();
  return anchors.filter((a) => {
    if (!a || !a.href || a.target) return false; // a new tab is not something a reader follows along
    if (!isSafeInternalLink(a.href, a.rel, pageUrl)) return false;
    const words = (a.text || '').trim().split(/\s+/).filter(Boolean).length;
    if (words < 3) return false; // bare images, icons and "Read more" buttons tell nothing about where they lead
    const key = a.href.split('#')[0];
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

module.exports = { isSafeInternalLink, safeLinks, BLOCKED_SEGMENTS, BLOCKED_SUBSTRINGS, DOWNLOAD_EXTENSION };
