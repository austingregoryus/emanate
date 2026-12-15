'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const store = require('../src/engine/store');
const { DEFAULTS, sanitizeSettings } = require('../src/engine/settings');
const { nextHealth, MAX_STRIKES } = require('../src/engine/health');
const { mergeDeep } = require('../src/engine/runtime');

test('settings: an empty input gives the documented defaults', () => {
  const { values, problems } = sanitizeSettings({});
  assert.deepEqual(problems, []);
  assert.deepEqual(values, DEFAULTS);
  assert.equal(sanitizeSettings(null).values.background.enabled, false);
  assert.equal(sanitizeSettings('nonsense').values.background.enabled, false);
});

test('settings: background mode is off by default and the high-level switches are in range', () => {
  const { values } = sanitizeSettings({});
  assert.equal(values.background.enabled, false);
  assert.ok(values.background.minDelayMinutes <= values.background.maxDelayMinutes);
  assert.ok(values.session.minLandings <= values.session.maxLandings);
  assert.ok(values.session.minDwellSeconds <= values.session.maxDwellSeconds);
});

test('settings: wrong types, out-of-range numbers and unknown settings are rejected', () => {
  const { values, problems } = sanitizeSettings({
    background: { enabled: 'yes', dailySessionBudget: 100000, idleMinutes: 3.5, activeHours: { start: 25, end: 5 } },
    browser: { channel: 'firefox', windowMode: 'offscreen' },
    search: { arrivalFraction: 'often' },
    telemetry: true,
  });
  const rejected = problems.map((p) => p.key).sort();
  assert.deepEqual(rejected, ['background.activeHours', 'background.dailySessionBudget', 'background.enabled', 'background.idleMinutes', 'browser.channel', 'browser.windowMode', 'search.arrivalFraction']);
  assert.equal(values.background.enabled, false);
  assert.equal(values.background.dailySessionBudget, DEFAULTS.background.dailySessionBudget);
  assert.equal(values.background.activeHours, null);
  assert.equal(values.browser.channel, 'auto');
  assert.equal('telemetry' in values, false);
});

test('settings: a pair arriving the wrong way round is swapped, not rejected', () => {
  const { values, problems } = sanitizeSettings({ background: { minDelayMinutes: 40, maxDelayMinutes: 5 } });
  assert.deepEqual(problems, []);
  assert.equal(values.background.minDelayMinutes, 5);
  assert.equal(values.background.maxDelayMinutes, 40);
});

test('settings: a valid change is kept and a partial input keeps everything else', () => {
  const { values, problems } = sanitizeSettings({ background: { enabled: true, activeHours: { start: 9, end: 22 } } });
  assert.deepEqual(problems, []);
  assert.equal(values.background.enabled, true);
  assert.deepEqual(values.background.activeHours, { start: 9, end: 22 });
  assert.equal(values.background.perHostDailyCap, 3);
});

test('merge: a patch replaces only what it mentions', () => {
  const merged = mergeDeep({ a: { x: 1, y: 2 }, list: [1, 2], keep: true }, { a: { y: 3 }, list: [9] });
  assert.deepEqual(merged, { a: { x: 1, y: 3 }, list: [9], keep: true });
  assert.deepEqual(mergeDeep({ a: 1 }, null), { a: 1 });
  const base = { a: { b: { c: 1 } } };
  mergeDeep(base, { a: { b: { d: 2 } } });
  assert.deepEqual(base, { a: { b: { c: 1 } } }, 'the base object is not changed');
});

test('health: three failures in a row switch a site off, one success resets the count', () => {
  let record;
  for (let i = 1; i < MAX_STRIKES; i++) {
    record = nextHealth(record, false, 'the site could not be reached', 't');
    assert.equal(record.strikes, i);
    assert.equal(record.disabled, false);
  }
  record = nextHealth(record, false, 'the site could not be reached', 't');
  assert.equal(record.strikes, MAX_STRIKES);
  assert.equal(record.disabled, true);
  record = nextHealth(undefined, false, 'x', 't');
  record = nextHealth(record, true, null, 't');
  assert.equal(record.strikes, 0);
  assert.equal(record.disabled, false);
  assert.equal(record.reason, null);
});

test('store: a file is read back whole, a missing file reads as the fallback, and a torn log line is skipped', (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, 'nested', 'state.json');
  assert.equal(store.readJson(file, 'fallback'), 'fallback');
  store.writeJson(file, { a: [1, 2], b: 'text' });
  assert.deepEqual(store.readJson(file), { a: [1, 2], b: 'text' });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'nested')), ['state.json'], 'no temporary file is left behind');
  store.writeJson(file, { a: 1 });
  assert.deepEqual(store.readJson(file), { a: 1 });

  const log = path.join(dir, 'log.jsonl');
  store.appendLine(log, { n: 1 });
  store.appendLine(log, { n: 2 });
  fs.appendFileSync(log, '{"n":3,"trun');
  assert.deepEqual(store.readLines(log), [{ n: 1 }, { n: 2 }]);
  assert.equal(store.readJson(path.join(dir, 'absent.json'), 7), 7);
  fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');
  assert.equal(store.readJson(path.join(dir, 'broken.json'), 'fallback'), 'fallback');
});

test('store: local days and the layout of the data folder', (t) => {
  assert.equal(store.localDay(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(store.localDay(new Date(2026, 11, 31)), '2026-12-31');
  const dirs = store.layout(path.join('data', 'of', 'test'));
  assert.equal(dirs.profiles, path.join('data', 'of', 'test', 'profiles'));
  assert.equal(dirs.activity, path.join('data', 'of', 'test', 'activity.jsonl'));
  // A folder named on the command line wins, wherever it is.
  assert.equal(store.resolveDataDir({ EMANATE_DATA_DIR: path.join('elsewhere', 'x') }), path.resolve('elsewhere', 'x'));
  // Without one, each system's own place for an application's settings.
  const home = os.homedir();
  if (process.platform === 'win32') assert.equal(store.resolveDataDir({ APPDATA: path.join('C:', 'roaming') }), path.join('C:', 'roaming', 'Emanate'));
  else if (process.platform === 'darwin') assert.equal(store.resolveDataDir({ HOME: home }), path.join(home, 'Library', 'Application Support', 'Emanate'));
  else assert.equal(store.resolveDataDir({ XDG_CONFIG_HOME: path.join(home, 'settings') }), path.join(home, 'settings', 'emanate'));
});
