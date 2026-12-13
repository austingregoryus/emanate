'use strict';
// Puts the Electron program in place for development. npm can be told not to
// run install scripts (ignore-scripts), and then the electron package is
// installed without its program. This does what that package's own install
// step would: take the
// official download (already in Electron's download cache from an earlier
// install, otherwise fetched from Electron's own release page), check it
// against the checksum that ships inside the package, and unpack it.
//   node tools/setup-electron.js [--force]
// It touches nothing else: no npm setting is read or changed.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');

const ROOT = path.join(__dirname, '..');
const PACKAGE = path.join(ROOT, 'node_modules', 'electron');

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
      .pipe(hash);
  });
}

// The same cache the electron package uses, so a download made by either is
// there for the other.
function cacheRoot() {
  if (process.env.electron_config_cache) return path.resolve(process.env.electron_config_cache);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron', 'Cache');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'electron');
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'electron');
}

function cachedFile(url, fileName) {
  const parsed = new URL(url);
  parsed.hash = '';
  parsed.search = '';
  parsed.pathname = path.posix.dirname(parsed.pathname);
  const folder = crypto.createHash('sha256').update(parsed.toString()).digest('hex');
  return path.join(cacheRoot(), folder, fileName);
}

async function download(url, target, expected) {
  console.log(`  downloading ${url}`);
  const reply = await fetch(url, { redirect: 'follow' });
  if (!reply.ok) throw new Error(`the download failed: HTTP ${reply.status}`);
  const partial = `${target}.part`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await pipeline(Readable.fromWeb(reply.body), fs.createWriteStream(partial));
  const actual = await sha256(partial);
  if (actual !== expected) {
    fs.rmSync(partial, { force: true });
    throw new Error(`the download does not match the published checksum (${actual.slice(0, 16)}… instead of ${expected.slice(0, 16)}…); it was deleted`);
  }
  fs.renameSync(partial, target);
}

async function main() {
  const force = process.argv.includes('--force');
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'));
  const checksums = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'checksums.json'), 'utf8'));
  const fileName = `electron-v${pkg.version}-${process.platform}-${process.arch}.zip`;
  const expected = checksums[fileName];
  if (!expected) throw new Error(`no published checksum for ${fileName} in this version of the electron package`);
  const url = `https://github.com/electron/electron/releases/download/v${pkg.version}/${fileName}`;
  const dist = path.join(PACKAGE, 'dist');
  const marker = path.join(PACKAGE, 'path.txt');
  const program = path.join(dist, process.platform === 'win32' ? 'electron.exe' : 'electron');

  if (!force && fs.existsSync(program) && fs.existsSync(marker)) {
    console.log(`Electron ${pkg.version} is already in place (${path.relative(ROOT, dist)}).`);
    return;
  }

  let zip = cachedFile(url, fileName);
  let actual = fs.existsSync(zip) ? await sha256(zip) : null;
  console.log(actual === expected ? `  found the official download in the cache: ${fileName}` : `  the cache does not have ${fileName}`);
  if (actual !== expected) {
    zip = cachedFile(url, fileName);
    await download(url, zip, expected);
    actual = await sha256(zip);
    if (actual !== expected) throw new Error('the saved download does not match the published checksum');
    console.log('  downloaded and checked against the published checksum');
  }

  fs.rmSync(dist, { recursive: true, force: true });
  const { extract } = await import('@electron-internal/extract-zip');
  await extract(zip, { dir: dist });
  fs.writeFileSync(marker, process.platform === 'win32' ? 'electron.exe' : path.relative(PACKAGE, program));
  console.log(`Electron ${pkg.version} is in place: ${path.relative(ROOT, program)}`);
}

main().catch((error) => {
  console.error(String((error && error.stack) || error));
  process.exit(1);
});
