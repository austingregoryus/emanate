'use strict';
// The effect check: are the personas changing what advertisers think of this
// connection? Two sides are compared on the same pages. The treatment side is
// each persona's own browser profile, the one its sessions have been reading
// with. The control side is one separate profile that never reads anything but
// these pages. On each page the adverts are read (see ads.js): who is
// advertising, and what the advert says. Back home, each advert is judged
// "about this persona's interest" or not, and the two shares are compared
// (see probe-stats.js).
//
// An advertisement is never opened or clicked. The check only reads pages it
// has been given, the way a session reads a page. It runs at most twice a
// day (see probeSchedule).

const fs = require('node:fs');
const path = require('node:path');
const { appendLine, readLines, writeJson, localDay } = require('./store');
const { watchAds } = require('./ads');
const { classify } = require('./trackers');
const { detectChallenge, challengeProbe } = require('./challenge');
const { failureReason } = require('./session');
const { summarizeProbe } = require('./probe-stats');

// The words that say what a persona is interested in, taken from its searches
// and counted: what it keeps looking for, it is keen on. The written personas
// have words chosen by hand; a persona made later has only its searches.
const PLAIN_WORDS = new Set('about after against also been best better both buying can cheap compare comparison cost does easy find for from good guide guides have help how into just like make making may more most much need new review reviews should some than that the their them then these they this tips very want what when where which will with without your were'.split(' '));
function keywordsFrom(searches) {
  const count = new Map();
  for (const query of Array.isArray(searches) ? searches : []) {
    for (const word of String(query).toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []) {
      const term = word.replace(/^'+|'+$/g, '');
      if (term.length < 4 || PLAIN_WORDS.has(term)) continue;
      count.set(term, (count.get(term) || 0) + 1);
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([term]) => term);
}

// What the check needs to know: the pages to read, and what each persona is
// interested in (its own sites, and words an advert about them might use).
function loadProbe(file, catalog) {
  const config = readJsonSafe(file);
  const pages = (Array.isArray(config.pages) ? config.pages : []).filter((p) => p && typeof p.id === 'string' && /^https:\/\//.test(p.url || ''));
  const interests = config.interests && typeof config.interests === 'object' ? config.interests : {};
  const personaInterests = {};
  for (const persona of (catalog && catalog.personas) || []) {
    const own = new Set(persona.urls.map((url) => safeHost(url)).filter(Boolean));
    const given = interests[persona.id] || {};
    const chosen = given.keywords || (persona.made ? keywordsFrom(persona.searches) : []);
    personaInterests[persona.id] = {
      domains: [...new Set([...own, ...(given.domains || []).map((d) => String(d).toLowerCase())])],
      keywords: [...new Set(chosen.map((k) => String(k).toLowerCase()).filter((k) => k.length >= 3))],
    };
  }
  return { pages, interests: personaInterests };
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function safeHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

// Reads one page the way a reader would and lists the adverts on it. Also
// counted: the advertising and tracking requests the page made, and how many
// of them the network let through. When most are blocked (a DNS filter on the
// network answers "nowhere" for them), there are no adverts to compare, and
// the summary can say so from what it saw.
const BLOCKED_ERRORS = /ERR_(NAME_NOT_RESOLVED|ADDRESS_INVALID|ADDRESS_UNREACHABLE|CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_TIMED_OUT|TIMED_OUT|BLOCKED_BY_CLIENT|BLOCKED_BY_RESPONSE|SOCKS_CONNECTION_FAILED|PROXY_CONNECTION_FAILED|INTERNET_DISCONNECTED|ACCESS_DENIED)/;

async function observePage(tab, page, { index, shouldStop = () => false, sleep, random = Math.random, scrolls = 6, scrollMs = 1200 }) {
  const watch = watchAds(tab, index, page.url);
  const observation = { pageId: page.id, url: page.url, ok: false, status: null, ads: [], adRequests: { answered: 0, blocked: 0 } };
  const outcomes = new Map(); // request id -> 'answered' | 'blocked' | 'other'
  const isAdRequest = (request) => Boolean(classify(request.address, index));
  const onResponse = ({ request }) => {
    const r = request();
    if (isAdRequest(r)) outcomes.set(r.id, 'answered');
  };
  const onFailed = (request) => {
    if (!isAdRequest(request) || outcomes.has(request.id)) return;
    outcomes.set(request.id, BLOCKED_ERRORS.test((request.failure() || {}).errorText || '') ? 'blocked' : 'other');
  };
  tab.on('response', onResponse);
  tab.on('requestfailed', onFailed);
  try {
    const { status } = await tab.goto(page.url, { timeout: 30000 });
    observation.status = status;
    observation.finalUrl = String(tab.url()).slice(0, 300);
    let size = { width: 1000, height: 700 };
    try {
      size = await tab.viewport();
    } catch {
      /* the guess will do */
    }
    const x = Math.round(size.width / 2);
    const y = Math.round(size.height / 2);
    await tab.moveMouse(x, y).catch(() => {});
    // Read down the page, so that adverts placed lower down are placed at all.
    for (let i = 0; i < scrolls && !shouldStop(); i++) {
      await sleep(scrollMs);
      await tab.wheel(x, y, (i % 5 === 4 ? -1 : 1) * (420 + Math.floor(random() * 380))).catch(() => {});
    }
    observation.challenge = await tab.evaluate(challengeProbe).then(detectChallenge).catch(() => null);
    await watch.readLinks();
    observation.ok = status < 400 && !observation.challenge;
    if (observation.challenge) observation.reason = 'the site showed a bot check';
  } catch (err) {
    observation.reason = failureReason(err);
  }
  tab.off('response', onResponse);
  tab.off('requestfailed', onFailed);
  observation.ads = await watch.end();
  observation.adRequests = { answered: [...outcomes.values()].filter((o) => o === 'answered').length, blocked: [...outcomes.values()].filter((o) => o === 'blocked').length };
  return observation;
}

// One run of the check. `launch` starts a browser for a profile (the caller
// decides how); `seed`, if given, lets a persona read one of its own sites
// first, so that a persona without sessions behind it still counts.
async function runProbe(deps) {
  const { dirs, config, adtech, personas, launch, seed } = deps;
  const log = deps.log || (() => {});
  const shouldStop = deps.shouldStop || (() => false);
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now || (() => new Date());
  const random = deps.random || Math.random;
  const pagesPerRun = deps.pagesPerRun || 4;
  const probeDir = dirs.probe;
  fs.mkdirSync(probeDir, { recursive: true });
  const file = path.join(probeDir, 'observations.jsonl');
  const runId = `${now().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${Math.floor(random() * 1679616).toString(36).padStart(4, '0')}`;
  const pages = [...config.pages].sort(() => random() - 0.5).slice(0, pagesPerRun);
  const observations = [];
  let seeded = 0;

  async function read(side, personaId, readSeed) {
    const browser = await launch(personaId);
    try {
      if (readSeed && seed && !shouldStop()) {
        await seed(browser, personaId);
        seeded++;
      }
      for (const page of pages) {
        if (shouldStop()) return;
        const observation = await observePage(browser.page, page, { index: adtech, shouldStop, sleep, random, scrolls: deps.scrolls, scrollMs: deps.scrollMs });
        observations.push({ runId, at: now().toISOString(), side, persona: personaId || null, ...observation });
        log(`  effect check: ${side === 'control' ? 'clean profile' : personaId} on ${new URL(page.url).hostname.replace(/^www\./, '')}: ${observation.ok ? `${observation.ads.length} advert(s) read` : observation.reason}`);
        if (browser.shutStrayPages) await browser.shutStrayPages();
      }
    } finally {
      await browser.close();
    }
  }

  // The clean profile first, while the computer is sure to be quiet: a run
  // stopped later still has both sides for the pages it got through.
  await read('control', null, false);
  const takingPart = personas.filter((p) => p.enabled);
  for (const persona of takingPart) {
    if (shouldStop()) break;
    await read('treatment', persona.id, true);
  }

  for (const observation of observations) appendLine(file, observation);
  const summary = {
    runId,
    at: now().toISOString(),
    stoppedEarly: shouldStop(),
    pages: pages.map((p) => p.id),
    personas: takingPart.map((p) => p.id),
    seeded,
    treatmentObservations: observations.filter((o) => o.side === 'treatment').length,
    controlObservations: observations.filter((o) => o.side === 'control').length,
    advertsThisRun: observations.reduce((n, o) => n + o.ads.length, 0),
    ...summarizeProbe(readLines(file), { interests: config.interests, personas }),
  };
  writeJson(path.join(probeDir, 'summary.json'), summary);
  log(`effect check: run ${runId} finished, ${summary.advertsThisRun} advert(s) read`);
  return summary;
}

// The latest run's summary, as the window shows it.
function probeSummary(dirs) {
  const summary = readJsonSafe(path.join(dirs.probe, 'summary.json'));
  return summary && summary.runId ? summary : null;
}

// How many runs of the check there were on a given local day. A run counts
// on the day its clean-profile reading was taken, by local time: the day the
// scheduler asks about. (The time is written as text in UTC; reading the date
// off it put every run after 6 p.m. on the next day.)
function probeRunsOn(dirs, day) {
  const runs = new Set();
  for (const observation of readLines(path.join(dirs.probe, 'observations.jsonl'))) {
    const at = observation && Date.parse(observation.at);
    if (observation && observation.side === 'control' && at === at && localDay(new Date(at)) === day) runs.add(observation.runId);
  }
  return runs.size;
}

// When the latest run of the check began: the earliest reading of whichever
// run began last, in milliseconds since the epoch, or null before there has
// been one. The scheduler keeps the next run apart from this moment, and asks
// on every poll while the computer is idle, so the readings are read again
// only once the file has changed.
let readingsSeen = null; // the readings file as last read: its size, its time of change, and the answer

function lastProbeStart(dirs) {
  const file = path.join(dirs.probe, 'observations.jsonl');
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (readingsSeen && readingsSeen.file === file && readingsSeen.size === stat.size && readingsSeen.modified === stat.mtimeMs) return readingsSeen.answer;
  const began = new Map(); // run id -> the time of its earliest reading
  for (const observation of readLines(file)) {
    const at = observation && Date.parse(observation.at);
    if (!observation || typeof observation.runId !== 'string' || at !== at) continue;
    began.set(observation.runId, Math.min(at, began.has(observation.runId) ? began.get(observation.runId) : at));
  }
  readingsSeen = { file, size: stat.size, modified: stat.mtimeMs, answer: began.size ? Math.max(...began.values()) : null };
  return readingsSeen.answer;
}

// How often the effect check may run: twice a day, and never less than six
// hours after the last one began. Each run is one reading in the statistics,
// and two runs an hour apart, in the same quiet stretch of night, read the
// same hour's advertising twice: they were less like two readings than like
// one.
const PROBE_RUNS_A_DAY = 2;
const PROBE_MIN_SPACING_MINUTES = 6 * 60;

// The settings the effect check is scheduled by. It runs on the same
// scheduler as a session, with limits of its own: at most twice a day, never
// less than twenty minutes after the computer falls idle, and never on less
// than a minute of idleness. The limits carry the names the scheduler reads,
// which are the names the settings use. (The day's limit was once written
// under another name, so it was never read: the check went on as often as
// the idle time allowed, five or six times a night, and each run is half an
// hour in which no session can run.)
//
// The active hours are for sessions: they are there so that a persona keeps a
// person's hours. The check is a measurement, and reads the same pages in the
// clean profile at the same moment whatever hour it is, so it runs whenever
// the computer is idle. It does its best work at night, when the machine is
// quiet for hours; held to a person's hours, it would wait for a long idle
// spell in the day that may never come.
function probeSchedule(settings) {
  return {
    ...settings,
    background: {
      ...settings.background,
      enabled: Boolean(settings.background.enabled && settings.probe.enabled),
      dailySessionBudget: PROBE_RUNS_A_DAY,
      minSpacingMinutes: PROBE_MIN_SPACING_MINUTES,
      minDelayMinutes: 20,
      maxDelayMinutes: 90,
      idleMinutes: Math.max(1, settings.background.idleMinutes),
      activeHours: null,
    },
  };
}

module.exports = { loadProbe, keywordsFrom, PLAIN_WORDS, observePage, runProbe, probeSummary, probeRunsOn, lastProbeStart, probeSchedule, PROBE_RUNS_A_DAY, PROBE_MIN_SPACING_MINUTES };
