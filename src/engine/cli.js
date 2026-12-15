'use strict';
// Emanate from the command line. The same engine the app window uses, driven
// from a terminal:
//
//   node src/engine/cli.js personas                    the personas and their sites
//   node src/engine/cli.js on <id|all>                 switch a persona (or all) on
//   node src/engine/cli.js off <id|all>                ...or off again
//   node src/engine/cli.js run [<id>]                  one session now
//   node src/engine/cli.js watch                       background mode, in this terminal
//   node src/engine/cli.js settings [--set a.b=value]  show or change settings
//   node src/engine/cli.js stats [--days 14]           what has happened
//   node src/engine/cli.js site <id> add|reenable|forget <url>
//   node src/engine/cli.js site <id> remove           take away a persona made with your AI
//   node src/engine/cli.js forge "<brief>" [--count 2] [--pack everyday|high-value] [--dry-run]
//                                                  write personas with your own AI server
//   node src/engine/cli.js ai                        is the AI server set up; which models it offers
//   node src/engine/cli.js searches [--write] [--clear --persona <id>]
//                                                  fresh searches written with your own AI server
//   node src/engine/cli.js probe                      one round of the effect check
//   node src/engine/cli.js price                      one price-check scan
//   node src/engine/cli.js doctor                      check that everything needed is there
//
// --data <folder> keeps everything in that folder instead of Emanate's own data folder.

const fs = require('node:fs');
const path = require('node:path');
const { createRuntime, DATA_DIR } = require('./runtime');
const { createScheduler, personaChooser } = require('./scheduler');
const { sessionsOn, visitsToHostOn, summarize } = require('./stats');
const { probeRunsOn, probeSchedule } = require('./probe');
const { localDay } = require('./store');
const { findInstalledChannel, RESOLVERS } = require('./browser');
const { createIdleProbe } = require('./idle');
const { urlProblem } = require('./personas');

const HELP = `Emanate, from the command line

  personas                      the personas, their sites and what is switched off
  on <id|all>                   switch a persona (or every persona) on
  off <id|all>                  switch one, or all, off again
  run [<id>]                    one session now (a persona that is on, if none is named)
  watch                         background mode, in this terminal, until Ctrl+C
  settings [--set a.b=value]    show the settings, or change them
  stats [--days 14] [--json]    what has happened
  site <id> add <url>           add a site to a persona
  site <id> reenable <url>      put a site Emanate switched off back into rotation
  site <id> forget <url>        take a site away for good
  site <id> remove              take away a persona that was made with your AI
  forge "<brief>" [--count 2]   write personas with your own AI server (--dry-run shows drafts only)
  ai                            is the AI server set up; which models it offers
  searches                      fresh searches written by your AI server, waiting to be typed
  searches --write              write fresh searches for every persona that is on (--persona <id> for one)
  searches --clear --persona <id>  take away the ones a persona has not typed yet
  probe [--pages 4] [--json]    one round of the effect check now
  price [--json]                one price-check scan now
  doctor                        check that everything Emanate needs is there

Options: --data <folder>  keep everything in that folder instead of Emanate's own data folder
         --json          machine-readable output where it makes sense`;

const out = (line = '') => process.stdout.write(`${line}\n`);
const err = (line) => process.stderr.write(`${line}\n`);
const pad = (text, width) => String(text).padEnd(width);

function parse(args) {
  const options = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--data') options.data = args[++i];
    else if (a === '--json') options.json = true;
    else if (a === '--days') options.days = Number(args[++i]);
    else if (a === '--pages') options.pages = Number(args[++i]);
    else if (a === '--count') options.count = Number(args[++i]);
    else if (a === '--pack') options.pack = args[++i];
    else if (a === '--dry-run') options.dryRun = true;
    else if (a === '--write') options.write = true;
    else if (a === '--clear') options.clear = true;
    else if (a === '--persona') options.persona = args[++i];
    else if (a === '--set') {
      // Every following word that holds name=value belongs to it.
      (options.set = options.set || []).push(args[++i]);
      while (i + 1 < args.length && !args[i + 1].startsWith('--') && args[i + 1].includes('=')) (options.set = options.set || []).push(args[++i]);
    }
    else if (a === '--help' || a === '-h') options.help = true;
    else options._.push(a);
  }
  return options;
}

// "12", "true", "null", "9-22" (active hours) or a plain word.
function valueOf(text) {
  if (/^-?\d+$/.test(text)) return Number(text);
  if (text === 'true' || text === 'false') return text === 'true';
  if (text === 'null' || text === 'off' || text === 'none') return null;
  if (/^\d{1,2}-\d{1,2}$/.test(text)) {
    const [start, end] = text.split('-').map(Number);
    return { start, end };
  }
  return text;
}

function flatten(object, prefix = '') {
  const lines = [];
  for (const [key, value] of Object.entries(object)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) lines.push(...flatten(value, name));
    else lines.push([name, value]);
  }
  return lines;
}

const show = (value) => {
  if (value === null) return 'off';
  if (typeof value === 'object') return `${value.start}-${value.end}`;
  return String(value);
};

// The settings with the AI server's key left out of anything printed.
const withoutKey = (settings) => ({ ...settings, ai: { ...settings.ai, apiKey: settings.ai.apiKey ? '<hidden>' : '' } });

function makeRuntime(options, log) {
  if (options.data) process.env.EMANATE_DATA_DIR = path.resolve(options.data);
  return createRuntime({ log, channel: undefined });
}

function hostAllowedFor(runtime) {
  return (host) => visitsToHostOn(runtime.dirs.activity, localDay(), host);
}

// The same chooser the window uses: switched on, a page left that it may read
// today, and of those the one that has waited longest.
function chooserFor(runtime) {
  const cap = runtime.settings.get().background.perHostDailyCap;
  return personaChooser({
    list: () => runtime.store.list(),
    activityFile: runtime.dirs.activity,
    roomFor: (id) => runtime.store.hasRoomFor(id, { hostAllowed: (host) => visitsToHostOn(runtime.dirs.activity, localDay(), host) < cap }),
  });
}

function printReport(report) {
  out(`${report.persona}: ${report.ok} of ${report.visits.length} sites read${report.stoppedEarly ? ' (stopped early)' : ''}`);
  for (const v of report.visits) {
    const where = String(v.url).replace(/^https?:\/\//, '').slice(0, 56);
    if (v.ok) out(`  read    ${pad(where, 58)} ${1 + v.hops.length} page(s)${v.via === 'search' ? `, arrived through ${v.engine}` : ''}${v.trackers ? `, ${v.trackers.connected.length} advertising services answered` : ''}`);
    else out(`  skipped ${pad(where, 58)} ${v.reason}`);
  }
}

const commands = {
  personas(options, runtime) {
    for (const p of runtime.store.list()) {
      const off = p.urls.filter((u) => u.disabled).length;
      out(`${p.enabled ? 'on ' : 'off'}  ${pad(p.id, 22)} ${p.name}${p.pack === 'high-value' ? '  [high-value]' : ''}${p.sensitive ? '  [sensitive]' : ''}${p.custom ? '  [made with AI]' : ''}`);
      out(`      ${p.blurb}`);
      out(`      ${p.urls.length} site(s)${off ? `, ${off} switched off by Emanate` : ''}; ${p.searches.length} searches${runtime.stock && runtime.stock.count(p.id) ? `, ${runtime.stock.count(p.id)} fresh in stock` : ''}`);
      if (options.json) out(JSON.stringify(p.urls));
    }
    out(`\n${runtime.store.list().filter((p) => p.enabled).length} of ${runtime.store.list().length} personas are on.`);
  },

  on(options, runtime) {
    const ids = options._[1] === 'all' ? runtime.store.list().map((p) => p.id) : [options._[1]];
    if (!ids[0]) return err('Name a persona, or "all". See: emanate personas'), 2;
    for (const id of ids) {
      runtime.store.setEnabled(id, true);
      out(`on   ${id}`);
    }
  },

  off(options, runtime) {
    const ids = options._[1] === 'all' ? runtime.store.list().map((p) => p.id) : [options._[1]];
    if (!ids[0]) return err('Name a persona, or "all". See: emanate personas'), 2;
    for (const id of ids) {
      runtime.store.setEnabled(id, false);
      out(`off  ${id}`);
    }
  },

  async run(options, runtime) {
    let id = options._[1];
    if (!id) {
      id = chooserFor(runtime)();
      if (!id) return err('No persona is switched on. Try: emanate on <id>'), 2;
    }
    const report = await runtime.session(id);
    printReport(report);
    return report.ok ? 0 : 1;
  },

  settings(options, runtime) {
    if (options.set && options.set.length) {
      const patch = {};
      for (const pair of options.set) {
        const at = pair.indexOf('=');
        if (at < 0) return err(`Use name=value, not "${pair}".`), 2;
        const key = pair.slice(0, at).trim();
        let node = patch;
        const parts = key.split('.');
        parts.slice(0, -1).forEach((part) => (node = node[part] = node[part] || {}));
        const name = parts[parts.length - 1];
        const text = pair.slice(at + 1).trim();
        // A key is kept exactly as typed, whatever it looks like.
        node[name] = name === 'apiKey' ? text : valueOf(text);
      }
      const result = runtime.settings.patch(patch);
      for (const problem of result.problems) err(`not a setting Emanate knows, or out of range: ${problem.key} = ${JSON.stringify(problem.value)}`);
      out('Settings saved.');
    }
    const settings = withoutKey(runtime.settings.get());
    if (options.json) return out(JSON.stringify(settings, null, 2));
    for (const [key, value] of flatten(settings)) out(`${pad(key, 36)} ${show(value)}`);
  },

  stats(options, runtime) {
    const days = Number(options.days) || 14;
    const summary = summarize(runtime.dirs.activity, { days });
    if (options.json) return out(JSON.stringify(summary, null, 2));
    out(`Sessions: ${summary.totals.sessions}   pages read: ${summary.totals.pages}   arrived through a search: ${summary.totals.viaSearch}`);
    out(`Distinct advertising services seen: ${summary.totals.services} from ${summary.totals.companies} companies   streak: ${summary.totals.streak} day(s)`);
    out(`\nLast ${days} days`);
    for (const d of summary.days) out(`  ${d.day}  ${String(d.sessions).padStart(3)} session(s)  ${String(d.pages).padStart(4)} page(s)  ${String(d.viaSearch).padStart(3)} via search  ${String(d.services).padStart(3)} services`);
    if (summary.personas.length) {
      out('\nPersonas');
      for (const p of summary.personas) out(`  ${pad(p.name, 24)} ${String(p.sessions).padStart(3)} session(s)  ${String(p.pages).padStart(4)} page(s)  ${String(p.skipped).padStart(3)} skipped`);
    }
    if (summary.topTrackers.length) {
      out('\nAdvertising services most often seen');
      for (const t of summary.topTrackers) out(`  ${pad(t.key, 34)} ${pad(t.company, 26)} ${pad(t.category, 13)} ${String(t.visits).padStart(4)} page(s)`);
    }
  },

  site(options, runtime) {
    const [id, action, url] = options._.slice(1);
    if (!id || !action) return err('Use: site <id> add|reenable|forget <url>, or site <id> remove'), 2;
    if (action === 'add') {
      if (!url) return err('Name the address to add.'), 2;
      const problem = urlProblem(url);
      if (problem) return err(`That address ${problem}.`), 2;
      runtime.store.addUrl(id, url);
      out(`added ${url} to ${id}`);
    } else if (action === 'reenable') {
      runtime.store.reenableUrl(id, url);
      out(`${url} is back in rotation for ${id}`);
    } else if (action === 'forget') {
      runtime.store.forgetUrl(id, url);
      out(`${url} was taken away from ${id}`);
    } else if (action === 'remove') {
      runtime.removePersona(id);
      out(`${id} was removed, with its browser profile`);
    } else return err(`Unknown action "${action}". Use add, reenable, forget or remove.`), 2;
  },

  // Whether the AI server can be used, and what it has ready.
  async ai(options, runtime) {
    const check = await runtime.checkAi();
    if (options.json) return out(JSON.stringify(check, null, 2));
    const { baseUrl, model } = runtime.settings.get().ai;
    out(`AI server: ${baseUrl || 'not set (settings ai.baseUrl=<computer:port>)'}   key: ${runtime.hasAiKey() ? 'given' : 'none (most servers on a home network need none)'}   model: ${model || 'not named'}`);
    out(check.message);
    const ready = check.models || [];
    for (const m of ready.slice(0, 40)) out(`  ${m.id}${m.name && m.name !== m.id ? `  (${m.name})` : ''}`);
    if (ready.length > 40) out(`  ... and ${ready.length - 40} more`);
    const others = (check.others || []).map((m) => m.id);
    if (others.length) out(`Loads only when asked for: ${others.slice(0, 30).join(', ')}${others.length > 30 ? `, ... and ${others.length - 30} more` : ''}`);
    return check.ok ? 0 : 1;
  },

  async forge(options, runtime) {
    // Ctrl+C ends the run after the page being checked, so nothing is left half-made.
    let stopping = false;
    const onInterrupt = () => {
      stopping = true;
      err('stopping...');
    };
    process.on('SIGINT', onInterrupt);
    let report;
    try {
      report = await runtime.forge({ brief: String(options._[1] || ''), count: Number(options.count) || 1, pack: options.pack || 'everyday', dryRun: Boolean(options.dryRun), shouldStop: () => stopping });
    } finally {
      process.off('SIGINT', onInterrupt);
    }
    if (options.json) {
      out(JSON.stringify(report, null, 2));
    } else {
      for (const d of report.drafts || []) out(`draft  ${d.id}: ${d.name}  "${d.blurb}"\n         ${d.searches.length} searches, e.g. "${d.searches[0]}"`);
      for (const c of report.created) out(`made   ${c.id}: ${c.name}  ${c.sites.length} site(s), ${c.searches.length} searches; switched off`);
      for (const s of report.skipped) out(`not made  ${s.name}: ${s.reason}`);
      for (const d of report.dropped) out(`not used  ${d.name || 'a draft'}: ${d.reason}`);
      out(`${report.created.length} of ${report.requested} made${report.stoppedEarly ? ' (stopped early)' : ''}.`);
    }
    return report.created.length ? 0 : 1;
  },

  // Fresh searches (see fresh.js): what is in stock, and writing more.
  async searches(options, runtime) {
    const one = options.persona || null;
    if (options.clear) {
      if (!one) return err('Name the persona: searches --clear --persona <id>'), 2;
      out(`${runtime.clearSearches(one)} taken away from ${one}`);
      return 0;
    }
    if (options.write) {
      // Ctrl+C ends it between one persona and the next.
      let stopping = false;
      const onInterrupt = () => {
        stopping = true;
        err('stopping...');
      };
      process.on('SIGINT', onInterrupt);
      let report;
      try {
        report = await runtime.writeSearches({ persona: one, shouldStop: () => stopping });
      } finally {
        process.off('SIGINT', onInterrupt);
      }
      if (options.json) return out(JSON.stringify(report, null, 2)), report.failed.length ? 1 : 0;
      for (const w of report.written) out(`${pad(w.name, 26)} ${String(w.added).padStart(2)} written   ${w.stock} in stock`);
      for (const f of report.full) out(`${pad(f.name, 26)} ${String(f.stock).padStart(2)} in stock   already enough`);
      for (const f of report.failed) out(`${pad(f.name, 26)} not written: ${f.reason}`);
      out(`${report.written.reduce((n, w) => n + w.added, 0)} written for ${report.written.length} persona(s), ${report.full.length} already stocked${report.stoppedEarly ? ' (stopped early)' : ''}.`);
      return report.failed.length ? 1 : 0;
    }
    const shown = runtime.store.list().filter((p) => !one || p.id === one);
    if (!shown.length) return err(`No persona is called "${one}". See: emanate personas`), 2;
    for (const p of shown) {
      const row = runtime.stock.get(p.id);
      out(`${p.enabled ? 'on ' : 'off'}  ${pad(p.id, 22)} ${p.name}   ${row ? `${row.fresh.length} fresh in stock, ${row.used.length} typed from earlier stocks` : 'no fresh searches'}`);
      for (const q of row ? row.fresh : []) out(`      ${q}`);
    }
  },

  async probe(options, runtime) {
    const settings = runtime.settings.get();
    const config = runtime.probeConfig();
    if (!config.pages.length) return err('The effect check has no pages to read (data/probe.json).'), 2;
    // Ctrl+C ends the run after the page being read, so nothing is left half-written.
    let stopping = false;
    const onInterrupt = () => {
      stopping = true;
      err('stopping after the current page...');
    };
    process.on('SIGINT', onInterrupt);
    let summary;
    try {
      summary = await runtime.runEffectProbe({
        shouldStop: () => stopping,
        pages: Number(options.pages) || undefined,
      });
    } finally {
      process.off('SIGINT', onInterrupt);
    }
    if (options.json) return out(JSON.stringify(summary, null, 2));
    out(`Run ${summary.runId}: ${summary.advertsThisRun} advert(s) read on ${summary.pages.length} page(s).`);
    out(`${summary.runs} run(s) so far, ${summary.observations} page reading(s).`);
    for (const row of summary.perPersona || []) {
      const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(0)}%`);
      out(``);
      out(`${row.name} (${row.personaId})`);
      out(`  persona ${row.hitsTreatment}/${row.nTreatment} (${pct(row.shareTreatment)})   clean ${row.hitsControl}/${row.nControl} (${pct(row.shareControl)})   ${row.days} day(s)`);
    }
    return 0;
  },

  async price(options, runtime) {
    const report = await runtime.runPriceCheck();
    if (options.json) return out(JSON.stringify(report, null, 2));
    out(`Price scan ${report.runId}: ${report.summary.compared} compared, ${report.summary.differences} difference(s), ${report.summary.missing} missing.`);
    for (const c of report.comparisons) {
      const f = c.freshPrice === null ? '—' : `${c.currency} ${c.freshPrice.toFixed(2)}`;
      const p = c.personaPrice === null ? '—' : `${c.currency} ${c.personaPrice.toFixed(2)}`;
      const d = c.diff === null ? c.personaReason || c.freshReason || '—' : c.diff === 0 ? 'same' : `${c.diff > 0 ? '+' : ''}${c.diff.toFixed(2)}`;
      out(`  ${pad(c.label.slice(0, 34), 36)} ${pad(c.personaId, 20)} fresh=${f}  persona=${p}  (${d})`);
    }
    return 0;
  },

  async doctor(options, runtime) {
    let problems = 0;
    const say = (ok, line) => (ok ? out(`ok    ${line}`) : (problems++, err(`PROBLEM  ${line}`)));
    const browser = findInstalledChannel(runtime.settings.get().browser.channel);
    say(Boolean(browser), browser ? `browser: ${browser.channel} (${browser.executablePath})` : 'no Google Chrome or Microsoft Edge found');
    say(fs.existsSync(path.join(DATA_DIR, 'personas.json')), `persona list: ${runtime.catalog.personas.length} personas, ${runtime.catalog.personas.reduce((n, p) => n + p.urls.length, 0)} sites`);
    say(runtime.adtech.hosts.size + runtime.adtech.paths.length > 0, `advertising services list: ${runtime.adtech.hosts.size + runtime.adtech.paths.length} entries`);
    const on = runtime.store.list().filter((p) => p.enabled);
    say(on.length > 0, `personas switched on: ${on.length}`);
    const dataDir = runtime.dirs.dataDir;
    let free = null;
    try {
      fs.accessSync(dataDir, fs.constants.W_OK) || fs.mkdirSync(dataDir, { recursive: true });
      const stat = fs.statfsSync(dataDir);
      free = stat.bavail * stat.bsize;
    } catch {
      /* reported below */
    }
    say(free === null || free > 1024 ** 3, `data folder: ${dataDir}${free !== null ? ` (${(free / 1024 ** 3).toFixed(1)} GB free)` : ''}`);
    const idle = await createIdleProbe()();
    // Linux is asked several ways (see idle.js), and a machine with no desktop session answers none of them.
    const how = process.platform === 'linux' ? '; a desktop session answers through its portal, or with xprintidle installed' : '';
    say(idle !== null, `idle time can be read (the keyboard and mouse have been quiet for ${idle === null ? `?${how}` : `${idle} second(s)`})`);
    out(`info  background mode: ${runtime.settings.get().background.enabled ? 'on' : 'off (nothing browses on its own)'}`);
    const resolver = runtime.settings.get().browser.resolver;
    out(`info  names: ${resolver === 'system' ? "the personas use this network's DNS" : `the personas look names up through ${(RESOLVERS[resolver] || {}).name || resolver}, so advertising reaches them (and nothing else)`}`);
    const { baseUrl, model } = runtime.settings.get().ai;
    out(`info  AI server: ${baseUrl ? `${baseUrl}, model ${model || 'not named'}` : 'not set (personas and fresh searches can only be written with AI once it is; nothing is sent to it before)'}`);
    out(problems ? `\n${problems} problem(s) found.` : '\nEverything Emanate needs is in place.');
    return problems ? 1 : 0;
  },
};

async function watch(options, runtime, log) {
  const scheduler = createScheduler({
    now: () => new Date(),
    log,
    onChange: (state) => {
      const when = state.scheduledFor ? `; next session at ${new Date(state.scheduledFor).toLocaleTimeString()}` : '';
      log(`scheduler: ${state.state}${when}`);
    },
    settings: runtime.settings.get,
    idleSeconds: createIdleProbe(),
    sessionsToday: () => sessionsOn(runtime.dirs.activity, localDay()),
    visitsToday: hostAllowedFor(runtime),
    choosePersona: chooserFor(runtime),
    run: (job) =>
      runtime.session(job.personaId, {
        hooks: { shouldStop: job.shouldStop },
        hostAllowed: (host) => visitsToHostOn(runtime.dirs.activity, localDay(), host) < runtime.settings.get().background.perHostDailyCap,
      }),
    busy: runtime.isBusy,
  });
  const probeScheduler = createScheduler({
    now: () => new Date(),
    log,
    onChange: (state) => {
      if (state.state === 'scheduled') log(`effect check: next one at ${new Date(state.scheduledFor).toLocaleTimeString()}`);
    },
    // The effect check's own limits: at most twice a day, and six hours apart (see probeSchedule).
    settings: () => probeSchedule(runtime.settings.get()),
    idleSeconds: createIdleProbe(),
    sessionsToday: () => runtime.probeRunsOn(localDay()),
    lastRunStartedAt: () => runtime.probeLastStartedAt(),
    visitsToday: () => 0,
    choosePersona: () => 'probe',
    run: (job) => runtime.runEffectProbe({ shouldStop: job.shouldStop }),
    busy: () => scheduler.busy(),
  });
  runtime.settings.patch({ background: { enabled: true } });
  log('watch: background mode is on for this terminal. Ctrl+C to stop.');
  const stopLoop = scheduler.start({ idleMs: 20000, runningMs: 3000 });
  const stopProbeLoop = probeScheduler.start({ idleMs: 30000, runningMs: 5000 });
  process.on('SIGINT', () => {
    runtime.settings.patch({ background: { enabled: false } });
    scheduler.requestStop();
    probeScheduler.requestStop();
    stopLoop();
    stopProbeLoop();
    log('watch: background mode is off again.');
    setTimeout(() => process.exit(0), 1500);
  });
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help || !options._.length) return out(HELP), 0;
  const [command] = options._;
  if (!commands[command] && command !== 'watch') return err(`Unknown command "${command}".\n\n${HELP}`), 2;
  const log = (line) => out(String(line));
  const runtime = makeRuntime(options, log);
  if (command === 'watch') return watch(options, runtime, log);
  return (await commands[command](options, runtime)) ?? 0;
}

main().then(
  (code) => process.exit(Number(code) || 0),
  (error) => {
    err(String((error && error.message) || error));
    process.exit(2);
  },
);
