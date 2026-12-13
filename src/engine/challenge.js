'use strict';
// Recognises the interstitial pages that anti-bot services put in front of a
// site. A match means "leave, and remember that this site refused": nothing
// here, or anywhere else in Emanate, ever tries to get past one.

// Matched against the page title. Only trusted on a short page (see below).
const TITLE_PATTERNS = [
  ['bot-check', /just a moment|checking your (web)? ?browser|verif(y|ying|ication) (that )?you('| a)re (a )?human|are you a (human|robot)|confirm you are (not a )?(a )?(human|robot|bot)/i],
  ['captcha', /captcha|solve the puzzle|press (and|&) hold/i],
  ['access-denied', /access (to this page )?(is |has been )?denied|attention required/i],
  ['unusual-traffic', /unusual traffic|suspicious activity|automated (access|queries|traffic|requests)|too many requests/i],
  ['blocked', /request blocked|access blocked|page (is |has been )?blocked|security check|bot verification|ddos[- ]protection|pardon our interruption/i],
];

// Matched against the start of the visible text, but only on a short page: a
// long article can legitimately mention any of these words in passing.
const SHORT_BODY_PATTERNS = [
  ['bot-check', /just a moment|checking your (web)? ?browser|verif(y|ying) (that )?you (are|'re) (a )?human|enable javascript and cookies to continue|performing a security check|verify you are (a )?human/i],
  ['captcha', /complete the captcha|solve the captcha|press (and|&) hold/i],
  ['access-denied', /access (to this page )?(is |has been )?denied|you have been blocked/i],
  ['unusual-traffic', /unusual traffic|automated (access|queries|traffic|requests)/i],
];
// A page with more visible text than this is an article, not a gate.
const SHORT_BODY_LIMIT = 2500;

// Returns the kind of check recognised, or null for an ordinary page.
function detectChallenge({ title = '', bodyText = '' } = {}) {
  const body = String(bodyText || '').trim();
  // An interstitial is a short page. If there is real reading on it, whatever
  // the title says, this is the site's own page and not a gate in front of it.
  if (body.length > SHORT_BODY_LIMIT) return null;
  const text = String(title || '');
  for (const [kind, pattern] of TITLE_PATTERNS) if (pattern.test(text)) return kind;
  if (body) {
    for (const [kind, pattern] of SHORT_BODY_PATTERNS) if (pattern.test(body)) return kind;
  }
  return null;
}

// What a session reads from the page in order to run the check above. This is
// the only script Emanate ever runs inside a page, and it only reads.
function challengeProbe() {
  return { title: document.title, bodyText: document.body ? document.body.innerText.slice(0, 2600) : '' };
}

module.exports = { detectChallenge, challengeProbe };
