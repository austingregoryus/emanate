'use strict';
// Live: the effect check on the stand-in page with adverts, in a real browser
// started the way the app starts it. The adverts are read; none is opened. A
// whole run reads the same page with a clean profile and with a persona's own
// profile, and the two are counted and summed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixture, HOST_ARGS, AD_ENTRIES } = require('../test/fixture-server');
const { fixtureCatalog, writeJson, tmpDir } = require('../test/helpers');
const { launchPersonaBrowser } = require('../src/engine/browser');
const { layout, readLines, localDay } = require('../src/engine/store');
const { indexAdtech } = require('../src/engine/trackers');
const { observePage } = require('../src/engine/probe');
const { createRuntime } = require('../src/engine/runtime');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ADVERTS = ['bakery-shop.example', 'baking-steel.example', 'espresso-machines.example', 'flour-mills.example', 'kitchen-gadgets.example'];

test('adverts are read from a page, from its links and from the advertising code\'s answers, without any of them being opened', { timeout: 120000 }, async (t) => {
  const server = await startFixture();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-live-probe-'));
  const browser = await launchPersonaBrowser(layout(dataDir), 'reader', { extraArgs: HOST_ARGS });
  t.after(async () => {
    await browser.close().catch(() => {});
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const index = indexAdtech(AD_ENTRIES);
  const before = server.requests.length;
  const observation = await observePage(browser.page, { id: 'with-ads', url: server.url('/with-ads') }, { index, sleep, scrolls: 2, scrollMs: 150 });
  assert.equal(observation.ok, true, observation.reason);
  assert.deepEqual(observation.ads.map((a) => a.domain).sort(), ADVERTS);
  assert.deepEqual(observation.ads.filter((a) => a.via === 'link').map((a) => a.domain).sort(), ['bakery-shop.example', 'espresso-machines.example', 'kitchen-gadgets.example']);
  assert.match(observation.ads.find((a) => a.domain === 'bakery-shop.example').text, /sourdough starter kits/i, 'the words shown with the advert are kept');
  const asked = server.requests.slice(before).map((r) => r.path);
  assert.equal(asked.includes('/redirect'), false, 'the redirect in front of an advert was never followed');
  assert.equal(asked.includes('/click'), false, 'the click address of an advert was never followed');
  assert.equal(asked.includes('/article/sponsored-note'), false, 'the site\'s own sponsored note is not an advert and was not opened');
});

test('a whole run of the effect check reads the same page with a clean profile and with a persona, and sums it up', { timeout: 240000 }, async (t) => {
  const server = await startFixture();
  t.after(() => server.close());
  const dir = tmpDir(t);
  const catalogPath = writeJson(path.join(dir, 'catalog.json'), fixtureCatalog(server));
  const adtechPath = writeJson(path.join(dir, 'adtech.json'), { entries: AD_ENTRIES });
  const probePath = writeJson(path.join(dir, 'probe.json'), {
    pages: [{ id: 'ads', url: server.url('/with-ads'), label: 'The page with adverts' }],
    interests: { 'fixture-baker': { domains: ['flour-mills.example'], keywords: ['sourdough', 'espresso', 'steel'] } },
  });
  const runtime = createRuntime({ dataDir: path.join(dir, 'data'), catalogPath, adtechPath, probePath, extraArgs: HOST_ARGS, probeScrolls: 1, probeScrollMs: 150 });
  runtime.settings.patch({ session: { minDwellSeconds: 1, maxDwellSeconds: 1, maxHops: 0 }, search: { enabled: false } });
  runtime.store.setEnabled('fixture-baker', true);
  assert.equal(runtime.effectSummary(), null, 'nothing has been summed up before the first run');

  const summary = await runtime.runEffectProbe();
  assert.equal(summary.stoppedEarly, false);
  assert.equal(summary.controlObservations, 1);
  assert.equal(summary.treatmentObservations, 1);
  assert.equal(summary.advertsThisRun, 10, 'the same five adverts for each side');
  assert.equal(summary.seeded, 1, 'the persona read one of its own sites first');
  // Runs are counted by local day, so the run is looked for on its own local day: late in the evening that is not the date its time starts with.
  assert.equal(runtime.probeRunsOn(localDay(new Date(summary.at))), 1);
  assert.equal(runtime.isBusy(), false, 'nothing is left running');

  const baker = summary.perPersona.find((p) => p.personaId === 'fixture-baker');
  // Four of the five adverts are about the persona's interest: the sourdough kits (by their words),
  // the espresso grinders (by their words), the flour mills (by their domain), the baking steel (by its domain).
  assert.deepEqual([baker.hitsTreatment, baker.nTreatment], [4, 5]);
  // The clean profile is shown the same adverts on this stand-in page, so there is nothing to see yet.
  assert.deepEqual([baker.hitsControl, baker.nControl], [4, 5]);
  assert.equal(baker.verdict, 'unknown');
  assert.match(baker.text, /Too few ads to tell: 5 read .* and 5 .*; 20 on each side/);
  assert.equal(baker.days, 1);

  const stored = runtime.effectSummary();
  assert.equal(stored.runId, summary.runId, 'the summary is kept for the window');
  const lines = readLines(path.join(runtime.dirs.probe, 'observations.jsonl'));
  assert.equal(lines.length, 2, 'one line per reading');
  assert.deepEqual(lines.map((l) => l.side).sort(), ['control', 'treatment']);
  assert.ok(lines.every((l) => l.runId === summary.runId && l.pageId === 'ads' && l.ads.length === 5));
  assert.ok(fs.existsSync(path.join(runtime.dirs.probe, 'clean-profile')), 'the clean side has a profile of its own');
  assert.ok(fs.existsSync(path.join(runtime.dirs.profiles, 'fixture-baker')), 'and the persona read with its own profile');
  assert.equal(server.requests.some((r) => r.path === '/redirect' || r.path === '/click'), false, 'no advert was opened by either side');

  // A second run on the same day adds to the count, run by run.
  const second = await runtime.runEffectProbe();
  assert.equal(second.perPersona.find((p) => p.personaId === 'fixture-baker').nTreatment, 10);
  assert.equal(runtime.probeRunsOn(localDay(new Date(second.at))), 2);
});
