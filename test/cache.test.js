'use strict';
// What is emptied from a persona's browser profile before its browser starts,
// and what is never touched, on made-up profile folders.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { emptyCache, CACHE_OVER, FOLDERS } = require('../src/engine/cache');

const MB = 1024 * 1024;
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-test-cache-'));
// A profile folder with something in every part a browser keeps.
function profile(root, personaId, { cacheMB = 0, codeMB = 0 } = {}) {
  const dir = path.join(root, 'profiles', personaId);
  const put = (parts, content) => {
    const file = path.join(dir, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  put(['Local State'], '{"browser": {"enabled_labs_experiments": []}}');
  // A cache is many files: one file per megabyte keeps the count low and the size exact.
  for (const [name, mb] of [['Cache', cacheMB], ['Code Cache', codeMB]]) for (let i = 0; i < mb; i++) put(['Default', name, 'Cache_Data', `data_${i}`], Buffer.alloc(MB, 7));
  put(['Default', 'History'], 'the pages read');
  put(['Default', 'Network', 'Cookies'], 'the cookies');
  put(['Default', 'Local Storage', 'leveldb', '000003.log'], 'what sites remember');
  put(['Default', 'IndexedDB', 'https_example.com_0.indexeddb.leveldb', '000003.log'], 'more of it');
  put(['Default', 'Preferences'], '{}');
  put(['Default', 'Cache Poetry', 'a poem'], 'a folder that merely starts with the same word');
  return dir;
}
// Every file in a folder, by name, in order.
const listing = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).replace(/\\/g, '/'))
    .sort();
// The names of the two folders, written the way listing() writes them.
const CACHED = FOLDERS.map((folder) => folder.replace(/\\/g, '/'));

test('a small cache is left alone; one that has reached the limit is emptied', () => {
  const root = temp();
  try {
    const dirs = { profiles: path.join(root, 'profiles') };
    const small = profile(root, 'reader', { cacheMB: CACHE_OVER / MB - 1, codeMB: 0 });
    const before = listing(small);
    assert.equal(emptyCache(dirs, 'reader'), 0, 'a byte under the limit: nothing done');
    assert.deepEqual(listing(small), before);
    // The two folders are taken together: each on its own is under the limit, both are at it.
    const both = profile(root, 'both', { cacheMB: CACHE_OVER / MB / 2, codeMB: CACHE_OVER / MB / 2 });
    assert.equal(emptyCache(dirs, 'both'), CACHE_OVER, 'what the two held');
    assert.equal(fs.existsSync(path.join(both, 'Default', 'Cache')), false);
    assert.equal(fs.existsSync(path.join(both, 'Default', 'Code Cache')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a grown cache is emptied, and nothing else in the profile is touched', () => {
  const root = temp();
  try {
    const dirs = { profiles: path.join(root, 'profiles') };
    const dir = profile(root, 'reader', { cacheMB: 50, codeMB: 20 });
    const kept = listing(dir).filter((file) => !CACHED.some((folder) => file.startsWith(`${folder}/`)));
    assert.equal(emptyCache(dirs, 'reader'), 70 * MB, 'what the two folders held');
    for (const folder of FOLDERS) assert.equal(fs.existsSync(path.join(dir, folder)), false, `${folder} is gone`);
    assert.deepEqual(listing(dir), kept, 'history, cookies, site storage, settings and a look-alike folder are all as they were');
    assert.equal(fs.readFileSync(path.join(dir, 'Default', 'Network', 'Cookies'), 'utf8'), 'the cookies');
    // A second call finds nothing to do.
    assert.equal(emptyCache(dirs, 'reader', { over: 1 }), 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('nothing outside a persona profile of Emanate\'s own is named, and a link is not followed', () => {
  const root = temp();
  try {
    const dirs = { profiles: path.join(root, 'profiles') };
    // A profile that has never been started has no cache folders, and that is not an error.
    assert.equal(emptyCache(dirs, 'never-started'), 0);
    // An id that could climb out of the profiles folder is refused, and so is anything that is not an id.
    const outside = path.join(root, 'elsewhere');
    fs.mkdirSync(path.join(outside, 'Default', 'Cache'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'Default', 'Cache', 'data_0'), Buffer.alloc(5 * MB));
    for (const bad of ['../elsewhere', '..', 'a/b', 'C:\\', '', 'Reader', 'skier ', 'x;y', null, undefined, 7]) assert.equal(emptyCache(dirs, bad, { over: MB }), 0, String(bad));
    assert.deepEqual(listing(outside), ['Default/Cache/data_0'], 'the folder next to the profiles is untouched');
    assert.equal(emptyCache({}, 'reader'), 0, 'no profiles folder given');
    assert.equal(emptyCache(null, 'reader'), 0);
    // A link placed inside a cache folder is not followed, and what it points to stays.
    const real = path.join(root, 'real');
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, 'precious'), 'not a cache');
    const dir = profile(root, 'linker', { cacheMB: 1 });
    try {
      fs.symlinkSync(real, path.join(dir, 'Default', 'Cache', 'elsewhere'), 'junction');
    } catch {
      return; // this machine does not let a link be made: the rest is shown by the other tests
    }
    assert.equal(emptyCache(dirs, 'linker', { over: MB }), MB, 'the megabyte of cache, and no more');
    assert.equal(fs.existsSync(path.join(real, 'precious')), true, 'the folder the link pointed to is still there');
    assert.equal(fs.readFileSync(path.join(real, 'precious'), 'utf8'), 'not a cache');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
