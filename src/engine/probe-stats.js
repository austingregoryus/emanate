'use strict';
// The arithmetic of the effect check. The question: are more of the adverts
// shown to a persona about that persona's own interest than the adverts shown
// to a profile that never reads anything?
//
// Each run of the check is one comparison, not each advert. In a run both
// sides read the same pages within the same half hour, so what a run says is:
// the share of the persona's adverts that were about its interest, less the
// clean profile's share. Adverts come in bunches (several on a page, the same
// house adverts from page to page and from run to run), and a test that took
// each advert on its own made a difference look far more certain than it was:
// three adverts over nine runs came out as "p = 0.045". So the p-value here
// is the share of arrangements, with the two sides of each run swapped or left
// alone, that show as much as the readings do. It is asked one-sided, because
// only "more than the clean profile" would mean anything.
//
// Every persona is checked at once, so some pass by luck: at 5%, one or two
// out of thirty-three would be expected to if nothing worked. A persona is
// called evidence only when its p-value is among those that stand up to that
// (Benjamini and Hochberg's rule; see calledTogether).
//
// An advert about the interest is also sorted by who paid for it. A site the
// persona has read follows a visitor around, so its own adverts are to be
// expected and say only that the site remembers the visit. An advert from
// anyone else is the plainer sign that the interest itself has been taken up.

const { matchesInterest } = require('./ads');

const MIN_ADS = 20; // on each side
const MIN_TOPIC = 20; // about the interest, both sides together, before "no effect" can be believed
const MIN_DAYS = 3; // before "more" can be believed
const LONG_ENOUGH = 7; // days, after which "no more" can be believed
const ALPHA = 0.05;
const EXACT_RUNS = 16; // up to this many runs every arrangement is tried; beyond it they are sampled
const SAMPLES = 20000;

// A coin that falls the same way every time, so that the same readings give
// the same p-value from one opening of the window to the next.
function coins(seed = 20261212) {
  let state = seed >>> 0;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
}

// What one run showed for one persona: its share of on-topic adverts less the
// clean profile's, over the pages both sides read. A run weighs in proportion
// to the adverts it showed. A run with nothing on one side shows nothing.
function runDifference({ nTreatment, hitsTreatment, nControl, hitsControl }) {
  if (!(nTreatment > 0) || !(nControl > 0)) return null;
  return ((nTreatment * nControl) / (nTreatment + nControl)) * (hitsTreatment / nTreatment - hitsControl / nControl);
}

// The one-sided p-value for one persona: `differences` is what each of its
// runs showed (runDifference). Null when there is no run to go on.
function flipP(differences, { exact = EXACT_RUNS, samples = SAMPLES, random = coins() } = {}) {
  const d = differences.filter((x) => Number.isFinite(x));
  if (!d.length) return null;
  const seen = d.reduce((sum, x) => sum + x, 0);
  // Sums of the same numbers in the same order differ only in their last digits; anything that close counts as a tie.
  const atLeast = (sum) => sum >= seen - 1e-9 * Math.max(1, Math.abs(seen));
  let count = 0;
  if (d.length <= exact) {
    for (let arrangement = 0; arrangement < 2 ** d.length; arrangement++) {
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum += arrangement & (1 << i) ? -d[i] : d[i];
      if (atLeast(sum)) count++;
    }
    return count / 2 ** d.length;
  }
  for (let k = 0; k < samples; k++) {
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += random() < 0.5 ? -d[i] : d[i];
    if (atLeast(sum)) count++;
  }
  return (count + 1) / (samples + 1); // the arrangement that was seen is one of them
}

// Which of several p-values are too small to be chance, taken together: the
// positions of those that stand under Benjamini and Hochberg's rule, which
// keeps the expected share of false calls down to `alpha` among those made.
function calledTogether(pvalues, { alpha = ALPHA } = {}) {
  const sorted = pvalues.map((p, position) => ({ p, position })).filter((x) => Number.isFinite(x.p)).sort((a, b) => a.p - b.p || a.position - b.position);
  let keep = 0;
  for (let rank = 0; rank < sorted.length; rank++) if (sorted[rank].p <= ((rank + 1) * alpha) / sorted.length) keep = rank + 1;
  return new Set(sorted.slice(0, keep).map((x) => x.position));
}

// Shares are small: a whole percent would round 0.4% away.
const percent = (share) => (share === null || share === undefined ? '–' : `${(share * 100).toFixed(1)}%`);
const days_ = (n) => `${n} day${n === 1 ? '' : 's'}`;
const runs_ = (n) => `${n} run${n === 1 ? '' : 's'}`;
const adverts_ = (n) => `${n} advert${n === 1 ? '' : 's'}`;

// The runs in words: "ahead of the clean profile in 9 of 9 runs, behind in none".
function recordOf({ ahead, behind, compared }) {
  return `ahead of the clean profile in ${ahead} of ${compared} runs, behind in ${behind === 1 ? '1 run' : behind ? `${behind} runs` : 'none'}`;
}

// Who paid for the on-topic adverts shown to the persona. Nothing is said
// when its sites were not given.
function paidBy({ hitsTreatment, ownTreatment }) {
  if (ownTreatment === null || ownTreatment === undefined || !hitsTreatment) return '';
  const other = hitsTreatment - ownTreatment;
  if (!other) return `All ${hitsTreatment} came from the persona's own sites, which follow a visitor around.`;
  if (!ownTreatment) return `None of the ${hitsTreatment} came from the persona's own sites: all were from other advertisers.`;
  return `${ownTreatment} of the ${hitsTreatment} came from the persona's own sites, which follow a visitor around; ${other} from other advertisers.`;
}

// What the numbers amount to, in a word: 'evidence', 'none' or 'unknown'.
// `called` says whether the p-value stood up across the personas (see
// calledTogether) and `checked` how many personas were in that comparison.
function verdictOf(counts, { minAds = MIN_ADS, minTopic = MIN_TOPIC, minDays = MIN_DAYS, longEnough = LONG_ENOUGH, alpha = ALPHA, called = false, checked = 1 } = {}) {
  const { hitsTreatment, nTreatment, ownTreatment, hitsControl, nControl, ownControl, days, ahead = 0, behind = 0, compared = 0, p = null } = counts;
  const shareTreatment = nTreatment > 0 ? hitsTreatment / nTreatment : null;
  const shareControl = nControl > 0 ? hitsControl / nControl : null;
  const base = { shareTreatment, shareControl, p, called, checked, hitsTreatment, nTreatment, ownTreatment, hitsControl, nControl, ownControl, days, ahead, behind, compared };
  const record = recordOf({ ahead, behind, compared });
  // Too few adverts outranks everything else: there is nothing to compare.
  if (nTreatment < minAds || nControl < minAds) {
    return { ...base, verdict: 'unknown', text: `Too few ads to tell: ${nTreatment} read for the persona and ${nControl} for the clean profile; ${minAds} on each side are needed.` };
  }
  if (p !== null && p < alpha) {
    if (days < minDays) return { ...base, verdict: 'unknown', text: `More ads about the interest than on the clean profile, but after only ${days_(days)}. Give it ${days_(minDays)}.` };
    const paid = paidBy({ hitsTreatment, ownTreatment });
    if (called) return { ...base, verdict: 'evidence', text: `Evidence it works: ${record}. ${percent(shareTreatment)} of the ads shown to this persona were about its interest, against ${percent(shareControl)} for the clean profile.${paid ? ` ${paid}` : ''}` };
    return { ...base, verdict: 'unknown', text: `More than the clean profile, but not yet beyond doubt: ${record}. With ${checked} ${checked === 1 ? 'persona' : 'personas'} being checked, a record like this can still be chance. Give it more runs.` };
  }
  // "No effect" needs something that could have shown one: adverts about the interest on these pages at all.
  if (hitsTreatment + hitsControl < minTopic) {
    return { ...base, verdict: 'unknown', text: `Nothing to compare: over ${days_(days)}, ${adverts_(hitsTreatment + hitsControl)} about this interest appeared on these pages, on either side. These pages carry almost no advertising about it, so this check cannot see this persona either way.` };
  }
  // Before a week is up the record is given as it stands: it is what the next runs add to.
  if (days < longEnough) return { ...base, verdict: 'unknown', text: `No difference seen yet after ${days_(days)}${compared ? `: ${record}` : ''}. Give it ${days_(longEnough)}.` };
  return { ...base, verdict: 'none', text: `No effect seen: ${record}; ${percent(shareTreatment)} of the ads were about the interest, against ${percent(shareControl)}, over ${days_(days)}.` };
}

const localDayOf = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
};

// One observation: the adverts on one page, read for one side in one run.
// { runId, at, side: 'treatment' | 'control', persona (treatment only), pageId, ads: [{ domain, text, url }] }
// The clean profile is compared page by page and run by run: a persona's
// reading of a page is set against the clean profile's reading of the same
// page in the same run, and a reading without its other half is left out.
// `personas` names the personas (and carries their sites, when it has them).
function summarizeProbe(observations, { interests = {}, personas = [], ...limits } = {}) {
  const rows = (observations || []).filter((o) => o && (o.side === 'treatment' || o.side === 'control') && Array.isArray(o.ads));
  const distinct = (o) => [...new Map(o.ads.filter((ad) => ad && ad.domain).map((ad) => [ad.domain, ad])).values()];
  const clean = new Map();
  for (const o of rows) if (o.side === 'control') clean.set(`${o.runId}|${o.pageId}`, o);

  const ownSites = new Map(personas.filter((p) => Array.isArray(p.urls)).map((p) => [p.id, new Set(p.urls.map((u) => (u && typeof u === 'object' ? u.url : u)).map(hostOf).filter(Boolean))]));
  const fromOwnSite = (ad, personaId) => {
    const sites = ownSites.get(personaId);
    if (!sites || !sites.size) return false;
    const domain = String(ad.domain || '').toLowerCase();
    for (const site of sites) if (domain === site || domain.endsWith(`.${site}`)) return true;
    return false;
  };

  const perPersona = new Map();
  for (const o of rows) {
    if (o.side !== 'treatment' || !o.persona) continue;
    const against = clean.get(`${o.runId}|${o.pageId}`);
    if (!against) continue;
    const interest = interests[o.persona];
    const persona = perPersona.get(o.persona) || { personaId: o.persona, runs: new Map(), days: new Set() };
    const run = persona.runs.get(o.runId) || { nTreatment: 0, hitsTreatment: 0, ownTreatment: 0, nControl: 0, hitsControl: 0, ownControl: 0 };
    persona.days.add(localDayOf(o.at));
    for (const [side, reading] of [['Treatment', o], ['Control', against]]) {
      for (const ad of distinct(reading)) {
        run[`n${side}`]++;
        if (!matchesInterest(ad, interest)) continue;
        run[`hits${side}`]++;
        if (fromOwnSite(ad, o.persona)) run[`own${side}`]++;
      }
    }
    persona.runs.set(o.runId, run);
    perPersona.set(o.persona, persona);
  }

  const counted = [...perPersona.values()].map((persona) => {
    const runs = [...persona.runs.values()];
    const total = runs.reduce((sum, run) => ({ nTreatment: sum.nTreatment + run.nTreatment, hitsTreatment: sum.hitsTreatment + run.hitsTreatment, ownTreatment: sum.ownTreatment + run.ownTreatment, nControl: sum.nControl + run.nControl, hitsControl: sum.hitsControl + run.hitsControl, ownControl: sum.ownControl + run.ownControl }), { nTreatment: 0, hitsTreatment: 0, ownTreatment: 0, nControl: 0, hitsControl: 0, ownControl: 0 });
    const differences = runs.map(runDifference).filter((x) => x !== null);
    return {
      personaId: persona.personaId,
      ...total,
      // Without the persona's sites, who paid for an advert is not known, and nothing is claimed about it.
      ownTreatment: ownSites.has(persona.personaId) ? total.ownTreatment : null,
      ownControl: ownSites.has(persona.personaId) ? total.ownControl : null,
      days: persona.days.size,
      compared: differences.length,
      ahead: differences.filter((x) => x > 0).length,
      behind: differences.filter((x) => x < 0).length,
      p: flipP(differences, limits),
    };
  });
  const called = calledTogether(counted.map((row) => row.p), limits);
  // Every persona with a p-value is one of those the rule is holding the line across.
  const checked = counted.filter((row) => Number.isFinite(row.p)).length;
  const names = new Map(personas.map((p) => [p.id, p.name]));
  // What the network did to the advertising on these pages, over every reading.
  const requests = { answered: 0, blocked: 0 };
  for (const o of rows) {
    requests.answered += (o.adRequests && Number(o.adRequests.answered)) || 0;
    requests.blocked += (o.adRequests && Number(o.adRequests.blocked)) || 0;
  }
  const total = requests.answered + requests.blocked;
  const network = { ...requests, filtered: requests.blocked >= 10 && requests.blocked >= total / 2, note: null };
  if (network.filtered) network.note = `Your network blocked ${requests.blocked} of ${total} advertising and tracking requests on these pages. Blocked requests put no adverts on the page, so there is little or nothing to compare. The fix is in Settings, under "Advertising and your DNS filter": let the personas look names up through a public resolver, which reaches them and nothing else. Otherwise expect "Too few ads to tell" to stay.`;
  return {
    runs: new Set(rows.map((o) => o.runId)).size,
    observations: rows.length,
    lastRunAt: rows.length ? rows.reduce((latest, o) => (o.at > latest.at ? o : latest)).at : null,
    network,
    checked,
    perPersona: counted
      .map((row, position) => ({ personaId: row.personaId, name: names.get(row.personaId) || row.personaId, ...verdictOf(row, { ...limits, called: called.has(position), checked }) }))
      .sort((a, b) => a.personaId.localeCompare(b.personaId)),
  };
}

module.exports = { runDifference, flipP, calledTogether, verdictOf, summarizeProbe, MIN_ADS, MIN_TOPIC, MIN_DAYS, LONG_ENOUGH, ALPHA, EXACT_RUNS, SAMPLES };
