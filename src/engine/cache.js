'use strict';
// A persona's browser keeps more in its profile than what makes it a persona.
// Cookies, site storage, history and permissions are what a site remembers a
// visitor by, and they stay small. What grows is the browser's cache: the
// pages and scripts it has downloaded, and the compiled form of their code.
// Chrome's own limit on those is generous, and one profile's two cache
// folders came to 700 MB in four days; thirty-four of them came to 25 GB, on
// a disk with 38 GB to spare. (The browser was also started with a limit of
// its own, --disk-cache-size, of 32 MB and of 100 MB: it kept as much as
// ever.)
//
// So before a persona's browser starts, when that browser is certain to be
// shut, the two cache folders are emptied once they hold CACHE_OVER or more.
// Nothing else in the profile is touched. What is lost is only that the next
// visit downloads its pages again, as a browser on a small disk does.

const fs = require('node:fs');
const path = require('node:path');
const { ID_PATTERN } = require('./personas');

// The two folders, and no others. A link is never followed out of them.
const FOLDERS = [path.join('Default', 'Cache'), path.join('Default', 'Code Cache')];
const CACHE_OVER = 64 * 1024 * 1024; // emptied once the two hold this much

// What a folder and everything in it comes to. A link counts for nothing and
// is not followed; a folder that is not there is empty.
function bytesIn(dir) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    total += entry.isDirectory() ? bytesIn(file) : entry.isFile() ? fs.statSync(file).size : 0;
  }
  return total;
}

function remove(folder) {
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    return true;
  } catch {
    return false; // a file the browser has not let go of: the rest is gone, and the browser starts afresh with what is left
  }
}

// Empties the cache folders of one persona's profile once they hold `over`
// or more. `dirs.profiles` is the folder Emanate made for its personas and
// `personaId` is one of them, so nothing outside a profile of Emanate's own
// can be named. Returns what the folders held, or 0 when nothing was done.
// It never throws: a cache is a convenience, and the browser starts either way.
function emptyCache(dirs, personaId, { over = CACHE_OVER } = {}) {
  try {
    if (!dirs || typeof dirs.profiles !== 'string' || typeof personaId !== 'string' || !ID_PATTERN.test(personaId)) return 0;
    const folders = FOLDERS.map((parts) => path.join(dirs.profiles, personaId, parts));
    let total = 0;
    for (const folder of folders) total += bytesIn(folder);
    if (total < over) return 0;
    for (const folder of folders) remove(folder);
    return total;
  } catch {
    return 0;
  }
}

module.exports = { emptyCache, CACHE_OVER, FOLDERS };
