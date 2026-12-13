'use strict';
// Live: the price check on the stand-in shop page, in a real browser started
// the way the app starts it. The fresh side reads in a temporary profile that
// is deleted afterwards; the persona side reads with its own profile. Both
// read the same price. Nothing is put in a cart or bought.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFixture, HOST_ARGS, AD_ENTRIES, PRODUCT_PRICE } = require('../test/fixture-server');
const { fixtureCatalog, writeJson, tmpDir } = require('../test/helpers');
const { createRuntime } = require('../src/engine/runtime');

const before = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('emanate-price-fresh-'));

test('a price scan reads the same page with a temporary profile and with a persona, and buys nothing', { timeout: 240000 }, async (t) => {
  const server = await startFixture();
  t.after(() => server.close());
  const dir = tmpDir(t);
  const catalogPath = writeJson(path.join(dir, 'catalog.json'), fixtureCatalog(server));
  const adtechPath = writeJson(path.join(dir, 'adtech.json'), { entries: AD_ENTRIES });
  const pricePath = writeJson(path.join(dir, 'price.json'), {
    pages: [
      { id: 'flour', url: server.url('/product'), label: 'Bread Flour, 5 lb' },
      { id: 'no-price', url: server.url('/product/no-price'), label: 'Starter Jar' },
    ],
  });
  const runtime = createRuntime({ dataDir: path.join(dir, 'data'), catalogPath, adtechPath, pricePath, extraArgs: HOST_ARGS });
  runtime.settings.patch({ session: { minDwellSeconds: 1, maxDwellSeconds: 1, maxHops: 0 }, search: { enabled: false } });
  runtime.store.setEnabled('fixture-baker', true);
  assert.equal(runtime.priceSummary(), null, 'nothing has been scanned before the first run');
  const tempBefore = before();

  const report = await runtime.runPriceCheck();
  assert.equal(report.stoppedEarly, false);
  assert.equal(report.freshProfileDeleted, true, 'the temporary profile is gone afterwards');
  assert.deepEqual(before().filter((name) => !tempBefore.includes(name)), [], 'and nothing like it was left in the temp folder');
  assert.deepEqual(report.pages, ['flour', 'no-price']);
  assert.deepEqual(report.personas, ['fixture-baker']);
  const flour = report.comparisons.find((c) => c.pageId === 'flour');
  assert.equal(flour.freshPrice, PRODUCT_PRICE);
  assert.equal(flour.personaPrice, PRODUCT_PRICE);
  assert.equal(flour.diff, 0, 'the same price on both sides');
  assert.equal(flour.currency, 'USD');
  const jar = report.comparisons.find((c) => c.pageId === 'no-price');
  assert.equal(jar.diff, null, 'no machine-readable price, so nothing to compare');
  assert.match(jar.personaReason, /no machine-readable price/);
  assert.deepEqual(report.summary, { compared: 1, differences: 0, missing: 1 });
  assert.equal(runtime.isBusy(), false, 'nothing is left running');
  assert.equal(runtime.priceSummary().runId, report.runId, 'the report is kept for the window');

  const asked = server.requests.map((r) => r.path);
  assert.equal(asked.includes('/cart'), false, 'nothing was put in a cart');
  assert.equal(asked.includes('/checkout'), false, 'nothing was bought');
  assert.equal(asked.includes('/account/signin'), false, 'nobody signed in');

  // The two checks cannot use the browser at the same time.
  runtime.settings.patch({ search: { enabled: false } });
  const held = runtime.runPriceCheck();
  await assert.rejects(runtime.runEffectProbe(), /price check is running/);
  await assert.rejects(runtime.runPriceCheck(), /already running/);
  await held;
});
