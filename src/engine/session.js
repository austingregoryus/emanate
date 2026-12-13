'use strict';
// One noise session for one persona: opens that persona's browser, reads
// through a handful of its sites, and closes it again. Everything a session
// does is ordinary reading: arrive, wait, scroll, follow a same-site link or
// two by really clicking it, move on. It never fills in a form, signs in,
// clicks an advertisement, buys anything, downloads a file or gets past a
// bot check.

const { safeLinks } = require('./links');
const { detectChallenge, challengeProbe } = require('./challenge');
const { watchPage } = require('./trackers');
const { launchPersonaBrowser } = require('./browser');

const NAV_TIMEOUT_MS = 45000;
const UNRESOLVED_LIMIT = 3; // names in a row a persona's resolver could not look up before a session gives up

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Read in the page, in place of handing the browser a referrer or anything
// else by hand. Both of these only read; neither changes the page.
function anchorList() {
  return Array.from(document.querySelectorAll('a[href]')).slice(0, 4000).map((a) => ({
    attr: a.getAttribute('href'),
    href: a.href,
    rel: a.rel || '',
    target: a.getAttribute('target') || '',
    text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
  }));
}

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

function short(url) {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === '/' ? '' : u.pathname.slice(0, 40));
  } catch {
    return String(url).slice(0, 60);
  }
}

// Turns whatever went wrong into one line a person can read in the log.
function failureReason(err) {
  if (err && err.httpStatus) return `the site answered with HTTP ${err.httpStatus}`;
  const text = String((err && err.message) || err);
  const code = (text.match(/net::(ERR_[A-Z0-9_]+)/) || [])[1];
  if (code === 'ERR_NAME_NOT_RESOLVED' || code === 'ERR_NAME_RESOLUTION_FAILED') return 'the site no longer exists';
  if (/Timeout/.test(text)) return 'the site took too long to answer';
  if (/ERR_CONNECTION|ERR_ADDRESS|ERR_PROXY|ERR_NETWORK|ERR_SSL|ERR_CERT|ERR_RESPONSE|ERR_HTTP|ERR_EMPTY|ERR_FAILED|ERR_ABORTED/.test(text)) return 'the site could not be reached';
  if (/was closed/.test(text)) return 'the browser window was closed';
  return `the visit failed (${code || text.replace(/\s+/g, ' ').slice(0, 80)})`;
}

// Whether a failure was about finding the site at all ('name'), as opposed to
// the site itself. Only meaningful when the browser looks names up somewhere
// other than this network's DNS (see runSession).
function failureKind(err) {
  const code = (String((err && err.message) || err).match(/net::(ERR_[A-Z0-9_]+)/) || [])[1];
  return code && /^ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|DNS_|SECURE_DNS_)/.test(code) ? 'name' : null;
}

async function challengeAt(page) {
  try {
    return detectChallenge(await page.evaluate(challengeProbe));
  } catch {
    return null; // could not read the page (it navigated away, or closed): treat it as ordinary and let the next step fail if it really did
  }
}

// Read in the page, like anchorList. Whether it is a page for signing in: it
// takes both a place to type a password and a word for signing in, in its
// address or title, so that an article about signing in to something is not
// taken for one. Returns what it saw, for the log, or nothing.
function signInPage() {
  const typing = Array.from(document.querySelectorAll('input[type="password"]')).some((input) => input.getClientRects().length > 0);
  const words = `${window.location.pathname} ${document.title || ''}`;
  return typing && /log[-_ ]?in|sign[-_ ]?in|sign[-_ ]?on|account|authenticat/i.test(words) ? String(document.title || window.location.pathname).replace(/\s+/g, ' ').trim().slice(0, 60) : null;
}

async function signInAt(page) {
  try {
    return await page.evaluate(signInPage);
  } catch {
    return null; // could not read the page: the next step will say so if it really is gone
  }
}

// Waits like someone reading: a few seconds, scrolling with real wheel
// events, and stopping the moment the user comes back.
async function dwell(page, ctx) {
  const { minDwellSeconds, maxDwellSeconds } = ctx.session;
  const until = ctx.now().getTime() + 1000 * (minDwellSeconds + ctx.random() * (maxDwellSeconds - minDwellSeconds));
  let size = { width: 800, height: 600 };
  try {
    size = await page.viewport();
  } catch {
    /* keep the guess */
  }
  const x = Math.round(size.width / 2);
  const y = Math.round(size.height / 2);
  try {
    await page.moveMouse(x, y);
  } catch {
    return; // the page went away
  }
  while (ctx.now().getTime() < until) {
    if (ctx.shouldStop()) return;
    await ctx.sleep(700 + Math.floor(ctx.random() * 1300));
    if (ctx.random() < 0.7) {
      // Mostly down, sometimes back up a little, the way a person skims.
      const direction = ctx.random() < 0.85 ? 1 : -1;
      try {
        await page.wheel(x, y, direction * (240 + Math.floor(ctx.random() * 520)));
      } catch {
        return;
      }
    }
  }
}

async function pause(ctx, minSeconds, maxSeconds) {
  const until = ctx.now().getTime() + 1000 * (minSeconds + ctx.random() * (maxSeconds - minSeconds));
  while (ctx.now().getTime() < until) {
    if (ctx.shouldStop()) return;
    await ctx.sleep(Math.max(50, Math.min(1000, until - ctx.now().getTime())));
  }
}

// The name of the site an address leads to, or nothing.
function hostOf(address) {
  try {
    return new URL(address).hostname;
  } catch {
    return '';
  }
}

// Reads the links on the page, picks one worth following, and clicks it like
// a reader would. Returns where it led; null when there was nothing to click;
// undefined when the click led nowhere worth reading. `home` is the site the
// visit landed on: only a page of that site is read for links. (The filter
// lets no other through, but a link can still lead away, through a redirect;
// the browser is sent back, and this holds even when it cannot go.)
async function followOneLink(page, ctx, home) {
  const before = page.url();
  if (hostOf(before) !== home) return null;
  let anchors;
  try {
    anchors = await page.evaluate(anchorList);
  } catch {
    return null;
  }
  const options = safeLinks(anchors, before);
  if (!options.length) return null;
  const link = options[Math.floor(ctx.random() * options.length)];
  try {
    if (!(await page.clickLink(link.attr))) return null;
  } catch {
    return null; // the link could not be clicked (hidden, or the page changed): read on where we are
  }
  const after = await page.settle(2500);
  const sameSite = hostOf(after) === hostOf(before) && Boolean(hostOf(after));
  // Returns null when there was nothing to click; undefined when the click led
  // nowhere worth reading (go back and try another); else where it led.
  if (!sameSite || after === before || page.mainStatus >= 400) {
    // The page sent us somewhere else (a redirect, a login wall), or the link was
    // dead and there is nothing there to read. Go back and keep reading.
    await page.goBack().catch(() => {});
    return undefined;
  }
  return { url: after.slice(0, 300), text: link.text.slice(0, 80) };
}

async function visitSite(page, url, ctx) {
  const started = ctx.now().getTime();
  const visit = { url, via: 'direct', ok: false, hops: [] };
  // The tab being read. A search result can open the site in a second tab, in
  // which case the reading continues there.
  let active = page;
  let watch = null;
  try {
    // Arrival: sometimes by running a real search and clicking its result, so
    // the site sees a referrer that genuinely happened. Anything else is a
    // plain, typed-in visit with no referrer at all.
    let arrived = false;
    if (ctx.search && ctx.searchSettings.enabled && ctx.random() < ctx.searchSettings.arrivalFraction) {
      const arrival = await ctx.search(page, { persona: ctx.persona, url, pages: ctx.pages }).catch((err) => ({ ok: false, reason: failureReason(err) }));
      arrived = Boolean(arrival && arrival.ok);
      if (arrived) {
        visit.via = 'search';
        visit.engine = arrival.engine || null;
        visit.query = arrival.query || null;
        visit.landedUrl = String(arrival.url || url).slice(0, 300);
        if (ctx.pages) active = ctx.pages.page;
        // Count what the page asked for from the moment the result was clicked.
        watch = watchPage(active, ctx.adtech, visit.landedUrl, { replaySince: arrival.clickedAt || 0 });
      } else if (arrival) {
        visit.searchNote = arrival.reason;
        if (ctx.pages) active = ctx.pages.page; // a click that went nowhere may still have moved to a second tab
      }
      // What was typed to get there, so that searches written by the model can be seen in use.
      if (arrival && Array.isArray(arrival.asked) && arrival.asked.length) visit.searched = arrival.asked.slice(0, 4).map((q) => String(q).slice(0, 120));
    }
    if (!arrived) {
      if (watch) watch.end();
      watch = watchPage(active, ctx.adtech, url);
      const { status } = await active.goto(url, { timeout: NAV_TIMEOUT_MS });
      visit.status = status;
      if (status >= 400) throw Object.assign(new Error(`HTTP ${status}`), { httpStatus: status });
    }
    visit.finalUrl = String(active.url()).slice(0, 300);
    if (!visit.status) visit.status = active.mainStatus;
    const challenge = await challengeAt(active);
    if (challenge) {
      visit.reason = `the site showed a bot check (${challenge})`;
      return visit;
    }
    // A sign-in page is left alone, like a bot check: nothing is typed into it, and it is not reading.
    if (await signInAt(active)) {
      visit.reason = 'the site asked to sign in first';
      return visit;
    }
    // From here on, only this site is read for links.
    const home = hostOf(active.url());
    await dwell(active, ctx);
    for (let hop = 0; hop < ctx.session.maxHops && !ctx.shouldStop(); hop++) {
      const followed = await followOneLink(active, ctx, home);
      if (followed === null) break; // nothing left on this page worth clicking
      if (!followed) continue; // a dead link or a way out: back on the page, try once more
      visit.hops.push(followed.url);
      if (await challengeAt(active)) break;
      await dwell(active, ctx);
    }
    visit.ok = true;
  } catch (err) {
    visit.reason = failureReason(err);
    visit.failureKind = failureKind(err);
  } finally {
    visit.trackers = watch ? watch.end() : { site: null, connected: [], blocked: [], otherThirdParty: { answered: 0, blocked: 0, failed: 0, aborted: 0 } };
    visit.durationMs = ctx.now().getTime() - started;
    if (!visit.finalUrl) visit.finalUrl = String(active.url() || url).slice(0, 300);
  }
  return visit;
}

// Runs one session and returns its report. Everything that can differ between
// runs (dice, clock, logging, when to stop early) arrives in `deps`, so tests
// can drive it with their own.
async function runSession(deps, personaId) {
  const { store, settings, dirs, adtech } = deps;
  const ctx = {
    random: deps.random || Math.random,
    sleep: deps.sleep || defaultSleep,
    now: deps.now || (() => new Date()),
    log: deps.log || (() => {}),
    shouldStop: deps.shouldStop || (() => false),
    session: settings.session,
    searchSettings: settings.search,
    search: deps.search || null,
    adtech,
  };
  const persona = store.get(personaId);
  if (!persona) throw new Error(`unknown persona "${personaId}"`);
  ctx.persona = persona;
  const urls = store.pickSessionUrls(personaId, ctx.session, { hostAllowed: deps.hostAllowed || (() => true) });
  const report = { personaId, persona: persona.name, startedAt: ctx.now().toISOString(), visits: [], stoppedEarly: false };
  if (!urls.length) {
    report.note = 'no sites available for this persona today';
    ctx.log(`${persona.name}: ${report.note}`);
    report.endedAt = ctx.now().toISOString();
    return report;
  }
  ctx.log(`${persona.name}: ${urls.length} sites`);
  const open = deps.openBrowser || ((id) => launchPersonaBrowser(dirs, id, deps.launch || {}));
  const browser = await open(personaId);
  if (browser.cacheCleared) ctx.log(`${persona.name}: ${(browser.cacheCleared / 1048576).toFixed(0)} MB of browser cache cleared before its browser started`);
  // When the personas look names up through a public resolver, a name that
  // cannot be looked up is as likely to be the resolver (or the way to it) as
  // the site. Such failures are held back: one on its own counts against its
  // site; two or more in one session are put down to the resolver and count
  // against nothing; three in a row end the session.
  const ownResolver = Boolean(deps.launch && deps.launch.resolver);
  const unresolved = [];
  let resolverTrouble = false;
  try {
    // Set per visit, not per session: a search result can move the reading to a second tab.
    ctx.pages = browser.adopt ? browser : null;
    for (const [index, url] of urls.entries()) {
      if (ctx.shouldStop() || resolverTrouble) {
        report.stoppedEarly = true;
        break;
      }
      if (index > 0) await pause(ctx, ctx.session.minGapSeconds, ctx.session.maxGapSeconds);
      const visit = await visitSite(browser.page, url, ctx);
      report.visits.push(visit);
      // A failed arrival through a search says nothing about the listed page, which was never asked for; only a direct visit counts against it.
      const counts = visit.via === 'direct' || visit.ok;
      if (counts && !visit.ok && ownResolver && visit.failureKind === 'name') {
        unresolved.push({ url, reason: visit.reason });
        if (unresolved.length >= UNRESOLVED_LIMIT) {
          resolverTrouble = true;
          report.resolverTrouble = true;
        }
      } else if (counts) {
        store.recordOutcome(personaId, url, visit.ok, visit.reason);
      }
      if (browser.shutStrayPages) await browser.shutStrayPages();
      // An arrival through a search says which searches were typed, so that what the model wrote can be seen in use.
      const quoted = (list) => list.map((q) => `"${String(q).slice(0, 70)}"`).join(', ');
      const before = (visit.searched || []).filter((q) => q !== visit.query);
      if (visit.ok) ctx.log(`  ${short(url)}: read, then ${visit.hops.length} more page(s)${visit.via === 'search' ? `, arrived through ${visit.engine} for "${String(visit.query || '').slice(0, 70)}"${before.length ? ` after ${quoted(before)}` : ''}` : visit.searched ? `, after searching for ${quoted(visit.searched)}` : ''}`);
      else ctx.log(`  ${short(url)}: skipped, ${visit.reason}${visit.searched ? ` (after searching for ${quoted(visit.searched)})` : ''}`);
    }
  } finally {
    await browser.close();
  }
  if (unresolved.length === 1) {
    store.recordOutcome(personaId, unresolved[0].url, false, unresolved[0].reason);
  } else if (unresolved.length) {
    ctx.log(`  ${unresolved.length} site(s) could not be looked up. Put down to the resolver or the way to it, not the sites: none of them is marked down.`);
  }
  report.endedAt = ctx.now().toISOString();
  report.ok = report.visits.filter((v) => v.ok).length;
  report.skipped = report.visits.length - report.ok;
  return report;
}

module.exports = { runSession, visitSite, dwell, pause, failureReason, failureKind, signInPage, UNRESOLVED_LIMIT };
