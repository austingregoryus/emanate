'use strict';
// The arithmetic of the effect check, on numbers whose answer is known: the
// arrangements of runs counted by hand, the rule that holds the line across
// personas, the wording of the verdict at each threshold, and the comparison
// with the clean profile, run by run and page by page.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runDifference, flipP, calledTogether, verdictOf, summarizeProbe, MIN_ADS, MIN_TOPIC, MIN_DAYS, LONG_ENOUGH } = require('../src/engine/probe-stats');
const { matchesInterest } = require('../src/engine/ads');

test('one run is one comparison, weighed by the adverts it showed', () => {
  // The same share in both: the run that showed more adverts counts for more.
  assert.ok(Math.abs(runDifference({ nTreatment: 100, hitsTreatment: 20, nControl: 100, hitsControl: 5 }) - 7.5) < 1e-12);
  assert.ok(Math.abs(runDifference({ nTreatment: 10, hitsTreatment: 2, nControl: 10, hitsControl: 1 }) - 0.5) < 1e-12);
  assert.ok(runDifference({ nTreatment: 100, hitsTreatment: 0, nControl: 100, hitsControl: 9 }) < 0, 'behind is negative');
  // Nothing on one side is no reading.
  assert.equal(runDifference({ nTreatment: 0, hitsTreatment: 0, nControl: 100, hitsControl: 9 }), null);
  assert.equal(runDifference({ nTreatment: 100, hitsTreatment: 9, nControl: 0, hitsControl: 0 }), null);
});

test('the p-value counts the arrangements of runs, every one when there are few', () => {
  // One run: either side could have come out on top, so a lead is no surprise.
  assert.equal(flipP([0.5]), 0.5);
  // Two runs, both ahead: of the four arrangements only the one seen shows as much.
  assert.equal(flipP([0.2, 0.3]), 0.25);
  // A run that showed nothing either way counts under every arrangement.
  assert.equal(flipP([0.2, 0, 0.1]), 0.25);
  // Equal steps ahead in every run agree with a coin: n heads in n throws.
  for (const n of [1, 2, 5, 10, 16]) assert.ok(Math.abs(flipP(Array(n).fill(0.1)) - 2 ** -n) < 1e-14, `${n} runs`);
  // Behind all the way is no evidence at all, and nothing but level runs is nothing.
  assert.equal(flipP([-0.2, -0.3]), 1);
  assert.equal(flipP([0, 0, 0]), 1);
  // Equal steps: heads in n throws of a coin. Two ahead and one behind is three of eight arrangements, plus the one seen.
  assert.equal(flipP([0.1, 0.1, -0.1]), 0.5);
  // Ahead on the whole only because of one big run, and behind in two: no record at all.
  assert.equal(flipP([0.9, -0.1, -0.1]), 0.5);
  // All ahead, whatever the steps: every flip takes something off the total.
  assert.equal(flipP([0.9, 0.1, 0.1]), 0.125);
  assert.equal(flipP([]), null);
  assert.equal(flipP([null, undefined]), null, 'a run with no reading is not one');
});

test('beyond the exact limit the arrangements are sampled, the same way every time', () => {
  const twelve = Array(12).fill(0.1);
  const exact = flipP(twelve, { exact: 12 });
  const first = flipP(twelve, { exact: 4 });
  const second = flipP(twelve, { exact: 4 });
  assert.equal(first, second, 'the same readings give the same p-value');
  assert.ok(Math.abs(first - exact) < 0.001, `sampled ${first} against exact ${exact}`);
  assert.ok(first > 0, 'never zero: the arrangement seen is one of them');
  // A mixed record comes out near its exact value too.
  const mixed = [0.3, -0.1, 0.2, 0.05, -0.25, 0.15, 0.1, 0.4, -0.05, 0.2, 0.3, -0.1];
  assert.ok(Math.abs(flipP(mixed, { exact: 4, samples: 40000 }) - flipP(mixed, { exact: 12 })) < 0.01);
});

test('p-values are judged together: a record that could be chance is not called', () => {
  const positions = (p, options) => [...calledTogether(p, options)].sort();
  // On its own a p-value stands or falls by 5%.
  assert.deepEqual(positions([0.001, 0.9, 0.9]), [0]);
  assert.deepEqual(positions([0.02, 0.9, 0.9]), [], '0.02 among three is not beyond doubt');
  // A second small one carries the first further.
  assert.deepEqual(positions([0.001, 0.02, 0.9]), [0, 1]);
  assert.deepEqual(positions([0.01, 0.01, 0.5]), [0, 1], 'ties are called together');
  // Personas without a p-value are not in the comparison.
  assert.deepEqual(positions([null, 0.001, null]), [1]);
  assert.deepEqual(positions([null]), []);
  assert.deepEqual(positions([]), []);
  // Nine runs cannot give less than one in 512: a perfect record alone is not enough among thirty-three.
  assert.deepEqual(positions([2 ** -9, ...Array(32).fill(0.5)]), []);
  // A second perfect one, and one more behind it, are.
  assert.deepEqual(positions([2 ** -9, 2 ** -9, 2 ** -8, ...Array(30).fill(0.5)]), [0, 1, 2]);
  // A laxer level calls more.
  assert.deepEqual(positions([0.02, 0.9, 0.9], { alpha: 0.5 }), [0]);
});

test('the wording follows the thresholds: ads first, then the record, then days', () => {
  const strong = { hitsTreatment: 10, nTreatment: 40, ownTreatment: 6, hitsControl: 2, nControl: 40, days: 5, ahead: 5, behind: 0, compared: 5, p: 0.01 };
  const evidence = verdictOf(strong, { called: true, checked: 10 });
  assert.equal(evidence.verdict, 'evidence');
  assert.equal(evidence.text, 'Evidence it works: ahead of the clean profile in 5 of 5 runs, behind in none. 25.0% of the ads shown to this persona were about its interest, against 5.0% for the clean profile. 6 of the 10 came from the persona\'s own sites, which follow a visitor around; 4 from other advertisers.');
  // A record that did not stand up across the personas is spelled out, not called evidence.
  const doubtful = verdictOf({ ...strong, called: false }, { checked: 10 });
  assert.equal(doubtful.verdict, 'unknown');
  assert.equal(doubtful.text, 'More than the clean profile, but not yet beyond doubt: ahead of the clean profile in 5 of 5 runs, behind in none. With 10 personas being checked, a record like this can still be chance. Give it more runs.');
  assert.match(verdictOf({ ...strong, called: false, checked: 1 }).text, /With 1 persona being checked/);
  // Days still come first: a record after two days is not believed, called or not.
  assert.equal(verdictOf({ ...strong, days: MIN_DAYS - 1 }, { called: true }).verdict, 'unknown');
  assert.match(verdictOf({ ...strong, days: 2 }, { called: true }).text, /^More ads about the interest than on the clean profile, but after only 2 days\. Give it 3 days\.$/);
  assert.equal(verdictOf({ ...strong, days: MIN_DAYS }, { called: true }).verdict, 'evidence', 'three days is enough');
  // Who paid: all from the persona's own sites, none, or not known.
  assert.match(verdictOf({ ...strong, ownTreatment: 10 }, { called: true }).text, / All 10 came from the persona's own sites, which follow a visitor around\.$/);
  assert.match(verdictOf({ ...strong, ownTreatment: 0 }, { called: true }).text, / None of the 10 came from the persona's own sites: all were from other advertisers\.$/);
  assert.doesNotMatch(verdictOf({ ...strong, ownTreatment: null }, { called: true }).text, /own sites|other advertisers/);
  // Too few adverts outranks everything else.
  const thin = verdictOf({ ...strong, nTreatment: 12, hitsTreatment: 9, nControl: 11, days: 30, called: true });
  assert.equal(thin.verdict, 'unknown');
  assert.equal(thin.text, 'Too few ads to tell: 12 read for the persona and 11 for the clean profile; 20 on each side are needed.');
  // No on-topic adverts to speak of on these pages: the check cannot see the persona, so "no effect" is not claimed however long it runs.
  const blind = { hitsTreatment: 0, nTreatment: 400, hitsControl: MIN_TOPIC - 1, nControl: 380, days: 30, ahead: 0, behind: 0, compared: 9, p: 1 };
  assert.equal(verdictOf(blind).verdict, 'unknown');
  assert.equal(verdictOf(blind).text, 'Nothing to compare: over 30 days, 19 adverts about this interest appeared on these pages, on either side. These pages carry almost no advertising about it, so this check cannot see this persona either way.');
  assert.match(verdictOf({ ...blind, hitsControl: 0, hitsTreatment: 1 }).text, /^Nothing to compare: over 30 days, 1 advert about this interest/);
  // With enough on-topic adverts, no difference is believed only once it has gone on long enough.
  const flat = { hitsTreatment: 12, nTreatment: 60, hitsControl: 10, nControl: 60, days: LONG_ENOUGH, ahead: 3, behind: 2, compared: 6, p: 0.4 };
  assert.equal(verdictOf(flat).verdict, 'none');
  assert.equal(verdictOf(flat).text, 'No effect seen: ahead of the clean profile in 3 of 6 runs, behind in 2 runs; 20.0% of the ads were about the interest, against 16.7%, over 7 days.');
  assert.match(verdictOf({ ...flat, behind: 1 }).text, /behind in 1 run;/);
  assert.equal(verdictOf({ ...flat, days: LONG_ENOUGH - 1 }).verdict, 'unknown');
  assert.equal(verdictOf({ ...flat, days: 2 }).text, 'No difference seen yet after 2 days: ahead of the clean profile in 3 of 6 runs, behind in 2 runs. Give it 7 days.');
  // A lead too small to trust is "no difference" too, whatever it was called.
  const noise = verdictOf({ ...flat, p: 0.2, ahead: 4, behind: 1, days: 9, called: true });
  assert.equal(noise.verdict, 'none');
  // A missing p-value is never a lead: with no run to compare, the plain shares decide.
  assert.equal(verdictOf({ ...strong, p: null, compared: 0, ahead: 0, behind: 0 }, { called: true }).verdict, 'unknown');
  assert.equal(verdictOf({ ...flat, p: null, compared: 0, ahead: 0, behind: 0 }).verdict, 'none');
});

test('the clean profile is compared page by page and run by run, and each advert counts once per page', () => {
  const interests = { baker: { domains: ['kingarthurbaking.com'], keywords: ['sourdough'] } };
  const obs = (runId, at, side, persona, pageId, domains) => ({ runId, at, side, persona, pageId, ads: domains.map((domain) => ({ domain })) });
  const rows = [
    // Run 1, with a clean profile: the persona is shown a mix, the clean profile is not.
    obs('r1', '2026-12-08T10:00:00', 'control', null, 'news', ['shoes.example', 'insurance.example', 'kingarthurbaking.com', 'laptops.example']),
    obs('r1', '2026-12-08T10:02:00', 'treatment', 'baker', 'news', ['kingarthurbaking.com', 'kingarthurbaking.com', 'sourdough-school.example', 'laptops.example']),
    // A page only the persona read has nothing to be set against, and is left out.
    obs('r1', '2026-12-08T10:04:00', 'treatment', 'baker', 'weather', ['shoes.example', 'flour-mills.example', 'kingarthurbaking.com']),
    // Run 2 on another day.
    obs('r2', '2026-12-09T10:00:00', 'control', null, 'news', ['shoes.example', 'insurance.example']),
    obs('r2', '2026-12-09T10:02:00', 'treatment', 'baker', 'news', ['kingarthurbaking.com', 'insurance.example']),
    // Run 3 was stopped before the clean profile could be read: it is left out on both sides.
    obs('r3', '2026-12-10T10:00:00', 'treatment', 'baker', 'news', ['kingarthurbaking.com', 'kingarthurbaking.com', 'sourdough.example']),
  ];
  const personas = [{ id: 'baker', name: 'Sourdough Baker', urls: [{ url: 'https://www.kingarthurbaking.com/' }] }];
  const summary = summarizeProbe(rows, { interests, personas });
  assert.equal(summary.runs, 3);
  assert.equal(summary.observations, 6);
  assert.equal(summary.lastRunAt, '2026-12-10T10:00:00');
  assert.equal(summary.checked, 1);
  const baker = summary.perPersona[0];
  assert.equal(baker.name, 'Sourdough Baker');
  // Treatment: "news" in run 1 has 3 distinct adverts (one about the interest by domain, one by keyword); run 2 has 2, one about the interest.
  assert.deepEqual([baker.hitsTreatment, baker.nTreatment], [3, 5]);
  // Control: the clean profile's "news" from runs 1 and 2: one about the interest out of six.
  assert.deepEqual([baker.hitsControl, baker.nControl], [1, 6]);
  // Of those, the ones from the persona's own site: two shown to the persona, one to the clean profile.
  assert.deepEqual([baker.ownTreatment, baker.ownControl], [2, 1]);
  assert.deepEqual([baker.ahead, baker.compared - baker.ahead - baker.behind, baker.behind, baker.compared], [2, 0, 0, 2]);
  assert.equal(baker.p, 0.25, 'ahead in both runs: one arrangement in four');
  assert.equal(baker.called, false, 'one in four is chance');
  assert.equal(baker.days, 2);
  assert.equal(baker.verdict, 'unknown');
  assert.equal(baker.text, 'Too few ads to tell: 5 read for the persona and 6 for the clean profile; 20 on each side are needed.');
  // Without the persona's sites, who paid is not known and is not claimed.
  const withoutSites = summarizeProbe(rows, { interests, personas: [{ id: 'baker', name: 'Sourdough Baker' }] }).perPersona[0];
  assert.deepEqual([withoutSites.ownTreatment, withoutSites.ownControl], [null, null]);
  assert.deepEqual([withoutSites.hitsTreatment, withoutSites.p], [3, 0.25]);
});

// A history of the check: a run a day, and in a run one page for each persona,
// read by the clean profile and by the persona. Each entry gives the on-topic
// adverts shown: to the clean profile, and to each persona.
//   history([{ clean: 5, skier: 9, baker: 6 }])
// The clean profile's adverts are given per persona in the entries, or by a
// function of the persona and the entry.
function history(runs, { clean = (id, run) => run.clean } = {}) {
  const personas = Object.keys(runs[0]).filter((id) => id !== 'clean');
  // Sixty adverts a reading. The on-topic ones sit on sub-domains of the persona's shop, so that each is its own advertiser.
  const ads = (id, hits) => Array.from({ length: 60 }, (_, i) => ({ domain: i < hits ? `ad${i}.${id}-shop.example` : `other${i}.example` }));
  const rows = [];
  runs.forEach((run, index) => {
    const runId = `r${index}`;
    const at = new Date(Date.UTC(2026, 11, 1 + index, 10)).toISOString();
    for (const id of personas) {
      rows.push({ runId, at, side: 'control', persona: null, pageId: id, ads: ads(id, clean(id, run)) });
      rows.push({ runId, at, side: 'treatment', persona: id, pageId: id, ads: ads(id, run[id]) });
    }
  });
  return summarizeProbe(rows, { interests: Object.fromEntries(personas.map((id) => [id, { domains: [`${id}-shop.example`], keywords: [] }])), personas: personas.map((id) => ({ id, name: id })) });
}
const byName = (summary, name) => summary.perPersona.find((r) => r.name === name);

test('a record counts as evidence only when it stands up across the personas', () => {
  // Six runs on six days. skier is ahead every time; baker is ahead five times and behind once; level is level throughout.
  const summary = history([
    { clean: 5, skier: 10, baker: 6, level: 5 },
    { clean: 5, skier: 8, baker: 6, level: 5 },
    { clean: 6, skier: 8, baker: 7, level: 6 },
    { clean: 4, skier: 9, baker: 5, level: 4 },
    { clean: 5, skier: 7, baker: 6, level: 5 },
    { clean: 5, skier: 7, baker: 4, level: 5 },
  ]);
  assert.equal(summary.checked, 3);
  assert.deepEqual([byName(summary, 'skier').ahead, byName(summary, 'skier').behind, byName(summary, 'skier').compared], [6, 0, 6]);
  assert.ok(Math.abs(byName(summary, 'skier').p - 2 ** -6) < 1e-14, 'one in sixty-four');
  assert.equal(byName(summary, 'skier').verdict, 'evidence', 'one in sixty-four stands among three');
  assert.match(byName(summary, 'skier').text, /^Evidence it works: ahead of the clean profile in 6 of 6 runs, behind in none\. /);
  // Five ahead and one behind is seven in sixty-four: no difference beyond doubt, so for now "no difference", with the record given as it stands.
  assert.ok(Math.abs(byName(summary, 'baker').p - 7 / 64) < 1e-14, 'seven of the sixty-four arrangements show as much');
  assert.equal(byName(summary, 'baker').verdict, 'unknown');
  assert.equal(byName(summary, 'baker').text, 'No difference seen yet after 6 days: ahead of the clean profile in 5 of 6 runs, behind in 1 run. Give it 7 days.');
  // Level throughout, with on-topic adverts enough to see it by.
  assert.equal(byName(summary, 'level').p, 1);
  assert.equal(byName(summary, 'level').verdict, 'unknown');
  assert.equal(byName(summary, 'level').text, 'No difference seen yet after 6 days: ahead of the clean profile in 0 of 6 runs, behind in none. Give it 7 days.');
});

test('the same record is judged by the company it keeps', () => {
  // Ahead in all six runs is one in sixty-four. Alone among nine, that could still be chance.
  const six = (perfect, few = 0) => history(Array.from({ length: 6 }, () => ({ clean: 5, ...Object.fromEntries('abcdefgh'.split('').map((id, i) => [id, i < perfect ? 9 : 5])) })));
  const alone = six(1);
  assert.equal(byName(alone, 'a').verdict, 'unknown');
  assert.equal(byName(alone, 'a').text, 'More than the clean profile, but not yet beyond doubt: ahead of the clean profile in 6 of 6 runs, behind in none. With 8 personas being checked, a record like this can still be chance. Give it more runs.');
  // Two such records do not make each other certain; four do.
  assert.deepEqual(six(2).perPersona.filter((r) => r.verdict === 'evidence'), []);
  assert.deepEqual(six(4).perPersona.filter((r) => r.verdict === 'evidence').map((r) => r.name), ['a', 'b', 'c', 'd']);
  // Level in every run is no record at all.
  const inch = history(Array.from({ length: 6 }, () => ({ clean: 5, a: 5 }))).perPersona[0];
  assert.deepEqual([inch.ahead, inch.compared, inch.p, inch.verdict], [0, 6, 1, 'unknown']);
});

test('with enough on-topic adverts and a week behind it, no difference is "no effect"; nothing to see is not', () => {
  const summary = history([
    { buyer: 5, blind: 0, sparse: 1 },
    { buyer: 6, blind: 0, sparse: 1 },
    { buyer: 3, blind: 0, sparse: 1 },
    { buyer: 5, blind: 0, sparse: 1 },
    { buyer: 4, blind: 0, sparse: 1 },
    { buyer: 6, blind: 0, sparse: 1 },
    { buyer: 3, blind: 0, sparse: 1 },
    { buyer: 5, blind: 0, sparse: 1 },
  ], { clean: (id) => ({ buyer: 5, blind: 0, sparse: 1 })[id] });
  assert.equal(byName(summary, 'buyer').verdict, 'none');
  assert.equal(byName(summary, 'buyer').text, 'No effect seen: ahead of the clean profile in 2 of 8 runs, behind in 3 runs; 7.7% of the ads were about the interest, against 8.3%, over 8 days.');
  // No advert about the blind persona's interest in eight days, on either side: not "no effect", whatever the days.
  assert.equal(byName(summary, 'blind').verdict, 'unknown');
  assert.equal(byName(summary, 'blind').text, 'Nothing to compare: over 8 days, 0 adverts about this interest appeared on these pages, on either side. These pages carry almost no advertising about it, so this check cannot see this persona either way.');
  // A trickle is not enough to say "no effect" by either: sixteen on-topic adverts in eight days, both sides together.
  assert.equal(byName(summary, 'sparse').verdict, 'unknown');
  assert.match(byName(summary, 'sparse').text, /^Nothing to compare: over 8 days, 16 adverts about this interest/);
});

test('an advert is about an interest by the advertiser or by the words shown with it', () => {
  const interest = { domains: ['kingarthurbaking.com', 'allrecipes.com'], keywords: ['sourdough', 'bread flour'] };
  assert.equal(matchesInterest({ domain: 'kingarthurbaking.com', text: '', url: '' }, interest), true);
  assert.equal(matchesInterest({ domain: 'shop.kingarthurbaking.com', text: '', url: '' }, interest), true, 'a shop on a sub-domain');
  assert.equal(matchesInterest({ domain: 'notkingarthurbaking.com.evil.example', text: '', url: '' }, interest), false, 'a look-alike name is not the site');
  assert.equal(matchesInterest({ domain: 'blog.example', text: 'The easiest sourdough starter guide', url: '' }, interest), true);
  assert.equal(matchesInterest({ domain: 'blog.example', text: 'Breadflour is not a word we use', url: '' }, interest), false, 'whole words only');
  assert.equal(matchesInterest({ domain: 'blog.example', text: 'Save on bread flour this week', url: '' }, interest), true, 'a term of two words');
  assert.equal(matchesInterest({ domain: 'blog.example', text: '', url: 'https://blog.example/a/sourdough-guide' }, interest), true, 'the address counts too');
  assert.equal(matchesInterest({ domain: 'blog.example', text: 'Cheap flights', url: '' }, interest), false);
  assert.equal(matchesInterest({ domain: 'blog.example', text: 'Cheap flights', url: '' }, undefined), false);
});

test('when the network blocks most of the advertising, the summary says so from what it saw', () => {
  const reading = (runId, side, adRequests) => ({ runId, at: '2026-12-08T10:00:00Z', side, persona: side === 'treatment' ? 'baker' : null, pageId: 'p', ads: [], adRequests });
  const quiet = summarizeProbe([reading('r1', 'control', { answered: 3, blocked: 21 }), reading('r1', 'treatment', { answered: 2, blocked: 19 })], { interests: {}, personas: [{ id: 'baker', name: 'Sourdough Baker' }] });
  assert.equal(quiet.network.filtered, true);
  assert.match(quiet.network.note, /blocked 40 of 45 advertising and tracking requests/);
  // Readings from before the requests were counted still add up; they simply add nothing.
  const open = summarizeProbe([reading('r1', 'control', { answered: 30, blocked: 2 }), reading('r1', 'treatment'), { ...reading('r2', 'control'), adRequests: undefined }], { interests: {}, personas: [{ id: 'baker', name: 'Sourdough Baker' }] });
  assert.deepEqual(open.network, { answered: 30, blocked: 2, filtered: false, note: null });
  assert.deepEqual(summarizeProbe([], {}).network, { answered: 0, blocked: 0, filtered: false, note: null });
});
