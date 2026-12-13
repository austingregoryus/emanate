'use strict';
// One-time site check. Opens each persona's sites once, exactly the way a
// session would (the same browser launch, the same reading of the page, no
// link following) and writes down what happened: where it ended up, the status,
// whether a bot check was shown, which advertising services answered and how
// long it took. With --prune the catalogue is then cut down to the sites that
// worked. Nothing here signs in, solves a check or clicks anything.
//   node tools/vet-sites.js [--persona id[,id...]] [--out data/site-report.json]
//                          [--prune] [--quiet]
// It can be stopped at any time and run again: addresses already in the report
// are skipped, so adding candidates to a persona and running it again checks
// only those.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { layout, readJson, writeJson } = require('../src/engine/store');
const { loadCatalog } = require('../src/engine/personas');
const { loadAdtech, indexAdtech, siteKey } = require('../src/engine/trackers');
const { visitSite, pause } = require('../src/engine/session');
const { launchPersonaBrowser } = require('../src/engine/browser');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A site is kept when the page could be read, it stayed on the same site (not
// sent to some other site or a login wall elsewhere) and it has a title.
function verdict(result) {
  if (!result.ok) return false;
  if (siteKey(result.finalUrl || '') !== siteKey(result.url)) return false;
  return Boolean(result.title && result.title.trim());
}

async function titleOf(page) {
  try {
    return String((await page.evaluate(() => document.title)) || '').slice(0, 160);
  } catch {
    return '';
  }
}

async function alive(page) {
  try {
    await page.evaluate(() => 1);
    return true;
  } catch {
    return false;
  }
}

async function vetPersona(persona, adtech, quiet, log) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emanate-vet-'));
  const ctx = {
    random: Math.random,
    sleep,
    now: () => new Date(),
    log,
    shouldStop: () => false,
    session: { minDwellSeconds: 1, maxDwellSeconds: 2, minGapSeconds: 2, maxGapSeconds: 4, maxHops: 0 },
    searchSettings: { enabled: false },
    search: null,
    adtech,
    persona,
  };
  const results = [];
  let browser = null;
  try {
    browser = await launchPersonaBrowser(layout(dataDir), persona.id);
    for (const [index, url] of persona.urls.entries()) {
      if (index > 0) await pause(ctx, ctx.session.minGapSeconds, ctx.session.maxGapSeconds);
      if (!(await alive(browser.page))) {
        // The page crashed or was closed: start the browser again rather than
        // reporting the rest of the list as broken.
        await browser.close();
        browser = await launchPersonaBrowser(layout(dataDir), persona.id);
      }
      const visit = await visitSite(browser.page, url, ctx);
      const title = await titleOf(browser.page);
      const trackers = visit.trackers || { connected: [], blocked: [], otherThirdParty: {} };
      const result = {
        url,
        finalUrl: visit.finalUrl || url,
        status: visit.status || null,
        ok: Boolean(visit.ok),
        reason: visit.reason || null,
        title,
        keep: verdict({ ...visit, title }),
        services: trackers.connected.map((c) => c.key).sort(),
        blockedServices: trackers.blocked.slice().sort(),
        otherThirdParty: trackers.otherThirdParty ? trackers.otherThirdParty.answered : 0,
        durationMs: visit.durationMs,
      };
      results.push(result);
      if (!quiet) {
        const mark = result.keep ? 'ok  ' : 'DROP';
        console.log(`  ${mark} ${String(result.durationMs).padStart(6)}ms  ${String(result.services.length).padStart(2)} ad svc  ${url.slice(0, 70).padEnd(70)}${result.keep ? '' : `  (${result.reason || (result.finalUrl !== url ? 'sent to ' + result.finalUrl.slice(0, 60) : 'no title')})`}`);
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return results;
}

function summarize(persona, results) {
  const kept = results.filter((r) => r.keep);
  const dropped = results.filter((r) => !r.keep);
  console.log(`${persona.id.padEnd(22)} ${String(kept.length).padStart(2)}/${String(results.length).padEnd(3)} kept, ${String(kept.reduce((n, r) => n + r.services.length, 0)).padStart(3)} ad services seen`);
  for (const r of dropped) console.log(`    dropped ${r.url.slice(0, 72)}  (${r.reason || (r.finalUrl !== r.url ? 'sent to ' + r.finalUrl.slice(0, 50) : 'no title')})`);
}

function prune(catalogFile, report) {
  const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  let removed = 0;
  for (const persona of catalog.personas) {
    const results = report.personas[persona.id];
    if (!results) continue; // not checked in this run: left as it is
    const keep = new Set(results.filter((r) => r.keep).map((r) => r.url));
    const before = persona.urls.length;
    persona.urls = persona.urls.filter((u) => keep.has(u));
    removed += before - persona.urls.length;
  }
  writeJson(catalogFile, catalog);
  return removed;
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const catalogFile = path.resolve(option('--catalog', path.join(ROOT, 'data', 'personas.json')));
  const outFile = path.resolve(option('--out', path.join(ROOT, 'data', 'site-report.json')));
  const quiet = args.includes('--quiet');
  const only = args.includes('--persona') ? new Set(option('--persona', '').split(',').map((s) => s.trim()).filter(Boolean)) : null; // limit the run to these personas

  const { catalog, errors } = loadCatalog(catalogFile);
  if (!catalog) {
    console.error(errors.join('\n'));
    process.exit(2);
  }
  const adtech = indexAdtech(loadAdtech(path.join(ROOT, 'data', 'adtech-domains.json')));
  const report = readJson(outFile, { version: 1, personas: {} });
  report.version = 1;
  report.personas = report.personas && typeof report.personas === 'object' ? report.personas : {};

  let checked = 0;
  for (const persona of catalog.personas) {
    if (only && !only.has(persona.id)) continue;
    const known = new Map((report.personas[persona.id] || []).map((r) => [r.url, r]));
    const fresh = args.includes('--force') ? persona.urls.slice() : persona.urls.filter((u) => !known.has(u));
    if (!fresh.length) {
      console.log(`${persona.id}: already checked`);
      continue;
    }
    console.log(`${persona.id} (${persona.name}): ${fresh.length} to check`);
    const started = Date.now();
    const results = await vetPersona({ ...persona, urls: fresh }, adtech, quiet, () => {});
    report.personas[persona.id] = persona.urls.map((u) => known.get(u) || results.find((r) => r.url === u)).filter(Boolean);
    report.checkedAt = new Date().toISOString();
    report.browser = 'installed Chrome or Edge, started as the app starts it';
    writeJson(outFile, report); // after every persona, so a stopped run resumes here
    summarize(persona, results);
    checked++;
    console.log(`  (${Math.round((Date.now() - started) / 1000)} s)`);
  }

  console.log('\nSummary');
  let totalKept = 0;
  let total = 0;
  for (const persona of catalog.personas) {
    const results = report.personas[persona.id];
    if (!results) continue;
    const kept = results.filter((r) => r.keep).length;
    totalKept += kept;
    total += results.length;
    console.log(`  ${persona.id.padEnd(22)} ${String(kept).padStart(2)}/${String(results.length).padEnd(3)}${kept < 8 ? '   under 8: needs replacements' : ''}`);
  }
  console.log(`  ${totalKept} of ${total} sites kept${checked ? '' : ' (nothing new was checked)'}`);

  if (args.includes('--prune')) {
    const removed = prune(catalogFile, report);
    const after = loadCatalog(catalogFile);
    console.log(`\nRemoved ${removed} site(s) from ${path.relative(process.cwd(), catalogFile)}.`);
    if (after.errors.length) console.log(`The catalogue is not valid yet:\n  ${after.errors.join('\n  ')}`);
    else console.log('The catalogue is valid.');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(String((err && err.stack) || err));
  process.exit(2);
});
