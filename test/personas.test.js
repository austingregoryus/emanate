'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const { validateCatalog, createStore, MAX_STRIKES } = require('../src/engine/personas');

function persona(overrides = {}) {
  return {
    id: 'home-baker',
    name: 'Home Baker',
    blurb: 'Bakes bread at weekends.',
    defaultOn: true,
    sensitive: false,
    pack: 'everyday',
    urls: ['https://a.example.com/', 'https://b.example.com/', 'https://c.example.com/', 'https://d.example.com/', 'https://e.example.com/', 'https://f.example.com/', 'https://g.example.com/', 'https://h.example.com/'],
    searches: ['sourdough starter', 'baking steel', 'oval banneton'],
    ...overrides,
  };
}
const catalogOf = (...personas) => ({ version: 1, personas });
const problems = (...p) => validateCatalog(catalogOf(...p));

test('a sound catalog has no problems, and a non-catalog is rejected', () => {
  assert.deepEqual(problems(persona()), []);
  assert.deepEqual(problems(persona(), persona({ id: 'other-one', name: 'Someone Else', urls: persona().urls.map((u) => u.replace('example.com', 'other.org')) })), []);
  assert.ok(validateCatalog(null).length === 1);
  assert.ok(validateCatalog({ personas: 'nope' }).length === 1);
});

test('catalog: identities are unique and well-formed', () => {
  const found = problems(persona(), persona({ name: 'A Copy' }));
  assert.ok(found.some((e) => /duplicate "home-baker"/.test(e)), found.join('\n'));
  const twice = problems(persona({ name: 'Same Name' }), persona({ id: 'second', name: 'Same Name' }));
  assert.ok(twice.some((e) => /duplicate "Same Name"/.test(e)));
  assert.ok(problems(persona({ id: 'Home Baker!' })).some((e) => /lowercase letters/.test(e)));
  assert.ok(problems(persona({ id: undefined })).length >= 1);
});

test('catalog: a persona may not describe a browser', () => {
  for (const key of ['userAgent', 'viewport', 'platform', 'device', 'locale', 'timezone', 'headers', 'referer']) {
    const found = problems(persona({ [key]: 'anything' }));
    assert.ok(found.some((e) => e.includes(`.${key}: a persona may not describe a browser`)), `${key} should be refused`);
  }
});

test('catalog: nothing sensitive and nothing from the high-value pack is on by default', () => {
  assert.ok(problems(persona({ sensitive: true, defaultOn: true })).some((e) => /sensitive persona is never on/.test(e)));
  assert.deepEqual(problems(persona({ sensitive: true, defaultOn: false })), []);
  assert.ok(problems(persona({ pack: 'high-value' })).some((e) => /high-value pack is never on/.test(e)));
  assert.deepEqual(problems(persona({ pack: 'high-value', defaultOn: false })), []);
  assert.ok(problems(persona({ pack: 'deluxe' })).some((e) => /must be one of/.test(e)));
});

test('catalog: every site is a clean https address that belongs to one persona only', () => {
  const using = (url) => problems(persona({ urls: [...persona().urls.slice(0, 7), url] }));
  assert.ok(using('http://plain.example.com/').some((e) => /must use https/.test(e)), 'http is refused');
  assert.ok(using('https://user:pass@example.com/').some((e) => /must not carry credentials/.test(e)));
  assert.ok(using('not a url').some((e) => /does not parse|not a clean/.test(e)));
  assert.ok(using('https://a.example.com/').some((e) => /listed twice/.test(e)));
  assert.equal(using('https://fine.example.com/some/path?x=1').length, 0);
  assert.ok(problems(persona(), persona({ id: 'second', name: 'Second', urls: [...persona().urls.slice(0, 7), 'https://a.example.com/'] })).some((e) => /already belongs to "home-baker"/.test(e)));
  assert.ok(problems(persona({ urls: persona().urls.slice(0, 7) })).some((e) => /at least 8 needed/.test(e)));
  assert.ok(problems(persona({ searches: ['only one', 'and two'] })).some((e) => /at least 3 needed/.test(e)));
  assert.ok(problems(persona({ searches: ['one', 'two', ''] })).some((e) => /1-120 characters/.test(e)));
});

test('catalog: offline tests may use http addresses, and only then', () => {
  const fixture = persona({ urls: persona().urls.map((u, i) => `http://site${i}.one.test:${8000 + i}/`) });
  assert.ok(problems(fixture).length >= 1);
  assert.deepEqual(validateCatalog(catalogOf(fixture), { allowHttp: true }), []);
});

test('store: on or off follows the catalog until the user says otherwise', (t) => {
  const dir = tmpDir(t);
  const store = createStore({ catalog: catalogOf(persona(), persona({ id: 'quiet-one', name: 'Quiet One', defaultOn: false })), stateFile: path.join(dir, 'personas.json') });
  assert.equal(store.isEnabled('home-baker'), true);
  assert.equal(store.isEnabled('quiet-one'), false);
  store.setEnabled('home-baker', false);
  store.setEnabled('quiet-one', true);
  assert.equal(store.isEnabled('home-baker'), false);
  assert.equal(store.isEnabled('quiet-one'), true);
  assert.equal(store.list().find((p) => p.id === 'quiet-one').enabled, true);
  assert.throws(() => store.setEnabled('nobody', true), /unknown persona/);
  // Still true after starting again from the same file.
  const again = createStore({ catalog: catalogOf(persona(), persona({ id: 'quiet-one', name: 'Quiet One', defaultOn: false })), stateFile: path.join(dir, 'personas.json') });
  assert.equal(again.isEnabled('home-baker'), false);
  assert.equal(again.get('nobody'), null);
});

test('store: a site that keeps failing is switched off with its reason, and can be switched back on', (t) => {
  const dir = tmpDir(t);
  const store = createStore({ catalog: catalogOf(persona()), stateFile: path.join(dir, 'personas.json') });
  const url = 'https://a.example.com/';
  for (let i = 1; i < MAX_STRIKES; i++) assert.equal(store.recordOutcome('home-baker', url, false, 'the site could not be reached').disabled, false);
  const last = store.recordOutcome('home-baker', url, false, 'the site could not be reached');
  assert.equal(last.disabled, true);
  assert.equal(last.reason, 'the site could not be reached');
  const shown = store.list()[0].urls.find((u) => u.url === url);
  assert.equal(shown.disabled, true);
  assert.equal(shown.reason, 'the site could not be reached');
  assert.equal(store.pickSessionUrls('home-baker', { minLandings: 8, maxLandings: 8 }).includes(url), false);
  // A success clears the record.
  store.recordOutcome('home-baker', 'https://b.example.com/', false, 'x');
  store.recordOutcome('home-baker', 'https://b.example.com/', true);
  assert.equal(store.list()[0].urls.find((u) => u.url === 'https://b.example.com/').strikes, 0);
  store.reenableUrl('home-baker', url);
  assert.equal(store.pickSessionUrls('home-baker', { minLandings: 8, maxLandings: 8 }).includes(url), true);
  store.forgetUrl('home-baker', url);
  assert.equal(store.pickSessionUrls('home-baker', { minLandings: 8, maxLandings: 8 }).includes(url), false);
});

test('store: a session gets the requested number of sites, one per host, least-visited first', (t) => {
  const dir = tmpDir(t);
  let roll = 0;
  const store = createStore({ catalog: catalogOf(persona()), stateFile: path.join(dir, 'personas.json'), random: () => (roll = (roll + 0.37) % 1) });
  for (let i = 0; i < 5; i++) store.recordOutcome('home-baker', 'https://a.example.com/', true);
  const picks = store.pickSessionUrls('home-baker', { minLandings: 5, maxLandings: 5 });
  assert.equal(picks.length, 5);
  assert.equal(new Set(picks.map((u) => new URL(u).hostname)).size, 5);
  assert.equal(picks.includes('https://a.example.com/'), false, 'the most-visited site waits until the others catch up');
  const fewer = store.pickSessionUrls('home-baker', { minLandings: 20, maxLandings: 20 }, { hostAllowed: (h) => h !== 'b.example.com' && h !== 'c.example.com' });
  assert.equal(fewer.length, 6);
  assert.equal(fewer.includes('https://a.example.com/'), true, 'with everything else ruled out, the busy site is still used');
});

test('store: whether a persona has a page left that it may read today', (t) => {
  const dir = tmpDir(t);
  const store = createStore({ catalog: catalogOf(persona()), stateFile: path.join(dir, 'personas.json') });
  assert.equal(store.hasRoomFor('home-baker'), true);
  assert.equal(store.hasRoomFor('home-baker', { hostAllowed: () => false }), false, 'every host is at its limit');
  assert.equal(store.hasRoomFor('home-baker', { hostAllowed: (host) => host === 'a.example.com' }), true, 'one host that may still be read is enough');
  // A page switched off after failures does not count, so a limit on every other host leaves nothing.
  for (let i = 0; i < MAX_STRIKES; i++) store.recordOutcome('home-baker', 'https://a.example.com/', false, 'the site asked to sign in first');
  assert.equal(store.hasRoomFor('home-baker', { hostAllowed: (host) => host === 'a.example.com' }), false);
  assert.equal(store.hasRoomFor('home-baker'), true, 'the other pages are still there');
  assert.equal(store.hasRoomFor('nobody'), false);
});

test('store: the user can add a site, with the same rules as the catalog', (t) => {
  const dir = tmpDir(t);
  const store = createStore({ catalog: catalogOf(persona()), stateFile: path.join(dir, 'personas.json') });
  store.addUrl('home-baker', 'https://added.example.com/bread');
  assert.ok(store.get('home-baker').urls.includes('https://added.example.com/bread'));
  assert.throws(() => store.addUrl('home-baker', 'http://insecure.example.com/'), /must use https/);
  assert.throws(() => store.addUrl('home-baker', 'https://a.example.com/'), /already on the list/);
  const again = createStore({ catalog: catalogOf(persona()), stateFile: path.join(dir, 'personas.json') });
  assert.ok(again.get('home-baker').urls.includes('https://added.example.com/bread'), 'added sites survive a restart');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'personas.json'), 'utf8'));
  assert.deepEqual(saved.added['home-baker'], ['https://added.example.com/bread']);
});
