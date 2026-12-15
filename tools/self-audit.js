'use strict';
// The app, watched from outside. Starts the packaged app (dist\win-unpacked\
// Emanate.exe by default on Windows, dist/linux-unpacked/emanate on Linux)
// with a throwaway data folder, and records two independent pictures of what
// it did on the network:
//
//   1. Chromium's own network log of the app process (--log-net-log): every
//      request the app itself made, every name it looked up, every socket it
//      opened, and whether each request actually left the machine.
//   2. The operating system's connection tables, read from another process
//      every 200 ms (tools/netwatch.ps1 on Windows, tools/netwatch.js on
//      Linux): every TCP connection and UDP endpoint owned by the app or by
//      a browser it started.
//
// It sits idle for a while, then runs one real session from the app's own
// window (which opens the real browser and reads real sites), then quits.
// What is expected: the app's own process talks to nothing but this machine
// (the browsers it starts, over loopback), and the browser alone talks to the
// internet. On macOS there is no watcher for the second picture yet, so
// nothing is run there: half an audit is not one.
//
//   node tools/self-audit.js [--exe <path>] [--idle 20] [--no-session]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { Tab, sleep } = require('../src/engine/cdp');
const { freePort } = require('../src/engine/browser');
const { familyOf } = require('./netwatch');

const ROOT = path.join(__dirname, '..');
const WATCH = path.join(__dirname, 'netwatch.ps1');
const WATCH_LINUX = path.join(__dirname, 'netwatch.js');
// The packaged app, where each system's build leaves it.
const PACKAGED = {
  win32: path.join('win-unpacked', 'Emanate.exe'),
  darwin: path.join('mac-unpacked', 'Emanate.app', 'Contents', 'MacOS', 'Emanate'),
  linux: path.join('linux-unpacked', 'emanate'),
};

function parseArgs(argv) {
  const out = { exe: null, idle: 20, session: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--exe' && argv[i + 1]) out.exe = path.resolve(argv[++i]);
    else if (a === '--idle' && argv[i + 1]) out.idle = Number(argv[++i]);
    else if (a === '--no-session') out.session = false;
  }
  return out;
}

const until = async (what, ms, probe) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await probe();
      if (last) return last;
    } catch {
      /* not there yet */
    }
    await sleep(300);
  }
  throw new Error(`gave up waiting for ${what} (${JSON.stringify(last)})`);
};

// --- The network log -------------------------------------------------------------

// A process that did not shut down cleanly leaves the event list unfinished;
// every complete event is still kept.
function loadNetLog(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    /* unfinished */
  }
  let end = text.lastIndexOf('}') + 1;
  for (let i = 0; i < 50 && end > 0; i++) {
    try {
      return JSON.parse(`${text.slice(0, end).replace(/,\s*$/, '')}]}`);
    } catch {
      end = text.lastIndexOf('}', end - 2) + 1;
    }
  }
  return null;
}

// What the app's own process asked for, looked up and connected to.
function netLogFacts(file) {
  if (!fs.existsSync(file) || fs.statSync(file).size < 200) return null;
  const nl = loadNetLog(file);
  if (!nl || !nl.events || !nl.events.length) return null;
  const names = Object.fromEntries(Object.entries(nl.constants.logEventTypes).map(([k, v]) => [v, k]));
  const srcTypes = Object.fromEntries(Object.entries(nl.constants.logSourceType).map(([k, v]) => [v, k]));
  const BEGIN = nl.constants.logEventPhase.PHASE_BEGIN;
  const bySource = new Map();
  for (const ev of nl.events) {
    if (!bySource.has(ev.source.id)) bySource.set(ev.source.id, { type: srcTypes[ev.source.type], events: [] });
    bySource.get(ev.source.id).events.push({ ...ev, name: names[ev.type] });
  }
  const facts = { events: nl.events.length, requests: [], sockets: [], lookups: [], proxyConfigChanges: 0 };
  for (const s of bySource.values()) {
    if (s.type === 'URL_REQUEST') {
      const start = s.events.find((e) => e.name === 'URL_REQUEST_START_JOB' && e.phase === BEGIN);
      if (!start || !start.params || !start.params.url) continue;
      const sent = s.events.filter((e) => e.name === 'HTTP_TRANSACTION_SEND_REQUEST_HEADERS');
      const resp = s.events.find((e) => e.name === 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS');
      const failed = s.events.find((e) => e.name === 'REQUEST_ALIVE' && e.phase === 2 && e.params && e.params.net_error && e.params.net_error !== 0);
      facts.requests.push({
        url: String(start.params.url).slice(0, 300),
        method: start.params.method,
        sentOverWire: sent.length > 0,
        status: resp ? resp.params.http_code : null,
        netError: failed ? failed.params.net_error : 0,
      });
    } else {
      for (const ev of s.events) {
        if (ev.phase === BEGIN && ev.params && ev.params.address !== undefined && /_CONNECT$/.test(ev.name)) {
          // How it ended: nothing (or 0) means it connected; anything else is the error it failed with.
          const end = s.events.find((e) => e.name === ev.name && e.phase !== BEGIN && e.phase !== 0 && e.phase !== undefined);
          const result = end && end.params && end.params.net_error ? end.params.net_error : 0;
          facts.sockets.push({ kind: ev.name, address: String(ev.params.address), result });
        }
      }
      if (s.type === 'HOST_RESOLVER_IMPL_JOB') {
        const job = s.events.find((e) => e.name === 'HOST_RESOLVER_MANAGER_JOB' && e.phase === BEGIN);
        if (job && job.params && job.params.host) facts.lookups.push(String(job.params.host));
      }
    }
  }
  facts.proxyConfigChanges = nl.events.filter((ev) => names[ev.type] === 'PROXY_CONFIG_CHANGED').length;
  return facts;
}

// --- The watcher -------------------------------------------------------------------

function parseWatchLine(line) {
  // <ms>|<image>|pid <n>|TCP|<state>|local <addr>:<port>|remote <addr>:<port>
  const parts = line.split('|').map((p) => p.trim());
  if (parts.length < 7 || !/^\d+$/.test(parts[0])) return null;
  const remote = parts[6].replace(/^remote\s+/i, '');
  const local = parts[5].replace(/^local\s+/i, '');
  const split = (v) => {
    const m = v.match(/^(.*):(\d+)$/);
    return m ? { address: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) } : { address: v, port: null };
  };
  return { atMs: Number(parts[0]), image: parts[1], pid: Number((parts[2].match(/\d+/) || [0])[0]), transport: parts[3], state: parts[4], local: split(local), remote: remote === '-' ? null : split(remote) };
}

// Where an address leads: this machine, the local network, or beyond.
function scopeOf(address) {
  if (address === '127.0.0.1' || address === '::1' || address === '0.0.0.0' || address === '::') return 'loopback';
  if (/^10\./.test(address) || /^192\.168\./.test(address) || /^172\.(1[6-9]|2\d|3[01])\./.test(address) || /^169\.254\./.test(address) || /^fe[89ab]/i.test(address) || /^::ffff:10\./.test(address) || /^::ffff:192\.168\./.test(address)) return 'local network';
  if (/^(224|239)\./.test(address) || /^ff/i.test(address)) return 'multicast';
  return 'internet';
}

function groupSockets(lines) {
  const by = new Map(); // image -> scope -> count
  const remotes = new Map(); // image -> "address:port" -> count
  for (const s of lines) {
    const scope = s.remote ? scopeOf(s.remote.address) : scopeOf(s.local.address);
    const key = s.transport === 'UDP' ? 'UDP endpoint' : scope;
    const image = by.get(s.image) || {};
    image[key] = (image[key] || 0) + 1;
    by.set(s.image, image);
    if (s.transport === 'TCP' && s.remote) {
      const r = remotes.get(s.image) || new Map();
      const where = `${scope}: ${s.remote.port === 443 || s.remote.port === 80 ? '' : 'port ' + s.remote.port + ' '}${s.state === 'Listen' ? 'listening' : s.state}`;
      r.set(where, (r.get(where) || 0) + 1);
      remotes.set(s.image, r);
    }
  }
  return { by, remotes };
}

// --- The run ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!PACKAGED[process.platform]) {
    console.error('This audit has a watcher for the app from outside on Windows and Linux only.');
    return 2;
  }
  const exe = args.exe || path.join(ROOT, 'dist', PACKAGED[process.platform]);
  if (!fs.existsSync(exe)) {
    console.error(`The packaged app is not there: ${exe}\nBuild it first with: npm run dist   (or name one with --exe <path>)`);
    return 2;
  }
  const marker = `emanate-self-audit-${Math.random().toString(36).slice(2, 8)}`;
  const outDir = path.join(ROOT, 'dist', 'self-audit', `${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(outDir, { recursive: true });
  const dataDir = path.join(outDir, `${marker}-data`);
  const netLog = path.join(outDir, 'netlog.json');
  const watchLog = path.join(outDir, 'watch.log');
  const port = await freePort();
  const phases = [];
  const mark = (name) => phases.push({ name, at: Date.now() });
  console.log(`Emanate self-audit`);
  console.log(`  app:  ${exe}`);
  console.log(`  data: ${dataDir}`);

  const watcher =
    process.platform === 'win32'
      ? spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WATCH, '-CommandLineMatch', marker, '-Seconds', '900', '-IntervalMs', '200'], { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(process.execPath, [WATCH_LINUX, '--match', marker, '--seconds', '900', '--interval-ms', '200'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let watchText = '';
  watcher.stdout.on('data', (chunk) => (watchText += chunk.toString('utf8')));
  watcher.stderr.on('data', () => {});
  const watchStarted = Date.now();
  await sleep(1500); // let it take its first reading

  const app = spawn(exe, [`--log-net-log=${netLog}`, `--remote-debugging-port=${port}`, `--audit-mark=${marker}`], {
    cwd: path.dirname(exe),
    env: { ...process.env, EMANATE_DATA_DIR: dataDir },
    stdio: 'ignore',
  });
  app.on('error', () => {});
  let tab = null;
  let outcome = null;
  let pageRequests = null;
  try {
    mark('idle');
    const target = await until('the window', 60000, async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url)));
    tab = await Tab.connect(target.webSocketDebuggerUrl, { port, targetId: target.id });
    await until('the page to draw itself', 30000, async () => (await tab.evaluate(() => Boolean(window.emanate && document.querySelector('.hero'))) ? true : false));
    const first = await tab.evaluate(() => window.emanate.state());
    console.log(`\nThe app opened: Emanate ${first.version}, background mode ${first.settings.background.enabled ? 'on' : 'off'}, scheduler "${first.scheduler.state}".`);
    console.log(`\nPhase 1: idle for ${args.idle} s (nothing was asked for)...`);
    await sleep(args.idle * 1000);

    if (args.session) {
      mark('session');
      // One short but real session, asked for from the window the way a click would.
      await tab.evaluate(() => window.emanate.settings({ session: { minLandings: 3, maxLandings: 3, minDwellSeconds: 2, maxDwellSeconds: 4, minGapSeconds: 2, maxGapSeconds: 4, maxHops: 1 }, search: { enabled: true, arrivalFraction: 1 } }));
      const started = await tab.evaluate(() => window.emanate.run());
      console.log(`\nPhase 2: a session from the window, as ${started.running && started.running.personaId}...`);
      outcome = await until('the session to finish', 300000, async () => {
        const s = await tab.evaluate(() => window.emanate.state());
        return s.scheduler.state === 'running' ? false : s;
      });
      const last = outcome.scheduler.lastOutcome || {};
      console.log(`  finished: ${last.ok ? 'ok' : 'not ok'}; ${outcome.stats.totals.pages} page(s) read, ${outcome.stats.totals.viaSearch} through a search, ${outcome.stats.totals.services} advertising services answered`);
      // What the session made of each page, so that a page not read says why
      // here. Each line of the window's log starts with the time; a page's line
      // follows with "name: read, then…" or "name: skipped, reason".
      for (const line of (outcome.log || []).filter((line) => /\s{2}\S+: (read, then|skipped, )/.test(line)).slice(-10)) console.log(`  ${line}`);
    }
    mark('settle');
    await sleep(5000);
    mark('quit');
    // Everything the window's page asked for, as the browser itself recorded it.
    pageRequests = [...tab.requests.values()].map((r) => r.url()).filter((u) => !u.startsWith('data:'));
    // The answer never arrives: the window that would answer is the thing being closed.
    await tab.evaluate(() => window.emanate.quit()).catch(() => {});
    await until('the app to close', 30000, async () => (app.exitCode !== null ? true : false));
    tab.close();
    tab = null;
  } finally {
    if (tab) tab.close();
    if (app.exitCode === null) {
      // Only the tree that was started here, by its own process id.
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {
          /* already gone */
        }
      } else {
        // The app and everything it started, from the process table's own parent links.
        for (const pid of [...familyOf(app.pid).keys()].reverse()) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* already gone */
          }
        }
      }
    }
    await sleep(1500);
    watcher.kill();
  }
  fs.writeFileSync(watchLog, watchText);
  if (watchText.includes('DONE|')) {
    const tail = watchText.slice(watchText.lastIndexOf('DONE|')).trim();
    console.log(`\nThe watcher: ${tail}`);
  }

  // --- What was seen ---------------------------------------------------------------
  const lines = watchText.split(/\r?\n/).map(parseWatchLine).filter(Boolean);
  const relative = (s) => {
    const at = watchStarted + 250 + s.atMs;
    let name = phases[0].name;
    for (const p of phases) if (p.at <= at) name = p.name;
    return name;
  };
  const report = { exe, at: new Date().toISOString(), phases: phases.map((p) => p.name), app: { image: path.basename(exe), pid: app.pid }, session: outcome ? { pages: outcome.stats.totals.pages, viaSearch: outcome.stats.totals.viaSearch, ok: Boolean((outcome.scheduler.lastOutcome || {}).ok) } : null };

  console.log(`\n1. The app's own process, from its network log`);
  const facts = netLogFacts(netLog);
  const unexpected = [];
  const onThisMachine = (address) => /^(127\.0\.0\.1|\[?::1\]?):/.test(address);
  if (!facts) {
    console.log('  The network log is empty or unreadable. The app may not have shut down cleanly.');
    unexpected.push('network log missing');
    report.netLog = null;
  } else {
    const own = facts.requests.filter((r) => /^(file|data|devtools|chrome-extension|chrome|edge|about):/i.test(r.url));
    const other = facts.requests.filter((r) => !own.includes(r));
    const sentOwn = facts.requests.filter((r) => r.sentOverWire);
    // A socket that connected, as against a "connect" that failed at once (the
    // browser engine's start-up checks do this; nothing is sent).
    const live = facts.sockets.filter((s) => !s.result);
    const wentNowhere = facts.sockets.filter((s) => s.result);
    const outside = live.filter((s) => !onThisMachine(s.address));
    const nowhereOffMachine = wentNowhere.filter((s) => !onThisMachine(s.address));
    // Looking for a proxy on the network ("wpad") is the browser engine's
    // start-up routine on a machine whose Windows has "automatically detect
    // settings" switched on. It is one name, and it says nothing about Emanate.
    const housekeeping = facts.lookups.filter((h) => /^wpad([.:]|$)/.test(h));
    const names = facts.lookups.filter((h) => !/^wpad([.:]|$)/.test(h));
    console.log(`  requests: ${facts.requests.length}, of which ${own.length} for its own files`);
    console.log(`  requests actually sent over the wire: ${sentOwn.length}`);
    console.log(`  sockets that connected: ${live.length}, of which ${outside.length} not to this machine`);
    console.log(`  sockets that connected nowhere: ${wentNowhere.length}${nowhereOffMachine.length ? ` (${nowhereOffMachine.length} of them to an address off this machine: the engine's check for an IPv6 route; nothing is sent)` : ''}`);
    console.log(`  names looked up: ${facts.lookups.length}${facts.lookups.length ? ` (${[...new Set(facts.lookups)].slice(0, 12).join(', ')})` : ''}${housekeeping.length ? `; ${housekeeping.length} of them "wpad", the engine looking for a proxy on this network before the window was told to use none` : ''}`);
    for (const r of sentOwn.slice(0, 20)) console.log(`    SENT: ${r.method} ${r.url} -> ${r.status || 'no response'}${r.netError ? ` (net error ${r.netError})` : ''}`);
    for (const r of other.slice(0, 20)) console.log(`    asked for, not its own: ${r.method} ${r.url} -> ${r.status || 'no response'} (net error ${r.netError})`);
    for (const s of outside.slice(0, 20)) console.log(`    UNEXPECTED: socket to ${s.address} (${s.kind})`);
    for (const s of wentNowhere.slice(0, 6)) console.log(`    tried and failed, nothing sent: ${s.kind} ${s.address} (net error ${s.result})`);
    if (sentOwn.length) unexpected.push(`${sentOwn.length} request(s) sent over the wire by the app itself`);
    if (outside.length) unexpected.push(`${outside.length} socket(s) to another machine by the app itself`);
    if (names.length) unexpected.push(`${names.length} name lookup(s) by the app itself (${[...new Set(names)].slice(0, 5).join(', ')})`);
    report.netLog = { events: facts.events, requests: facts.requests.length, ownFiles: own.length, sentOverWire: sentOwn, other, socketsConnected: live.length, socketsOffMachine: outside, socketsThatWentNowhere: wentNowhere, lookups: [...new Set(facts.lookups)], lookupsOtherThanProxyDiscovery: [...new Set(names)] };
  }

  console.log(`\n1b. What the window's own page asked for`);
  if (!pageRequests) {
    console.log('  Not recorded (the window did not open).');
    unexpected.push('the window never opened');
  } else {
    const own = pageRequests.filter((u) => /^file:\/\/\/.*\/src\/ui\/[^?#]+$/.test(u.split('\\').join('/')));
    const other = pageRequests.filter((u) => !own.includes(u));
    console.log(`  requests: ${pageRequests.length}, of which ${own.length} for its own files`);
    for (const u of other.slice(0, 20)) console.log(`    UNEXPECTED: ${u.slice(0, 160)}`);
    if (other.length) unexpected.push(`${other.length} request(s) by the window for something that is not its own`);
    report.window = { requests: pageRequests.length, ownFiles: own.length, other: other.slice(0, 50) };
  }

  console.log(`\n2. Every connection and endpoint seen from outside, by program`);
  const { by, remotes } = groupSockets(lines);
  const appName = path.basename(exe).toLowerCase();
  for (const [image, scopes] of [...by].sort()) {
    const parts = Object.entries(scopes).map(([k, n]) => `${n} ${k}`);
    console.log(`  ${image.padEnd(16)} ${parts.join(', ')}`);
  }
  const perPhase = {};
  for (const s of lines) {
    const p = (perPhase[relative(s)] = perPhase[relative(s)] || {});
    p[s.image] = (p[s.image] || 0) + 1;
  }
  console.log(`\n  by phase: ${Object.entries(perPhase).map(([phase, images]) => `${phase}: ${Object.entries(images).map(([i, n]) => `${n} by ${i}`).join(', ') || 'nothing'}`).join(';  ')}`);
  const appSockets = lines.filter((s) => s.image.toLowerCase() === appName);
  const appOff = appSockets.filter((s) => scopeOf(s.remote ? s.remote.address : s.local.address) !== 'loopback');
  const appUdp = appSockets.filter((s) => s.transport === 'UDP');
  for (const s of appOff.slice(0, 20)) console.log(`    UNEXPECTED: ${appName} ${s.transport} ${s.state} ${s.local.address}:${s.local.port} -> ${s.remote ? `${s.remote.address}:${s.remote.port}` : '-'}`);
  for (const s of appUdp.slice(0, 20)) console.log(`    UNEXPECTED: ${appName} UDP endpoint ${s.local.address}:${s.local.port}`);
  const browsers = lines.filter((s) => s.image.toLowerCase() !== appName);
  if (args.session && !browsers.length) {
    console.log('    UNEXPECTED: the session ran but no browser connection was seen at all');
    unexpected.push('no browser traffic seen during the session');
  }
  for (const [image, r] of remotes) {
    if (image.toLowerCase() === appName) continue;
    console.log(`  ${image} connected to: ${[...r].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([where, n]) => `${n} ${where}`).join('; ')}`);
  }
  if (appOff.length) unexpected.push(`${appOff.length} connection(s) by the app itself to something other than this machine`);
  if (appUdp.length) unexpected.push(`${appUdp.length} UDP endpoint(s) opened by the app itself`);
  report.watcher = { sockets: lines.length, byImage: Object.fromEntries(by), appOffMachine: appOff.length, appUdp: appUdp.length, perPhase };
  report.unexpected = unexpected;

  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  // The profile folders are large and hold nothing but what the sites set; they are not worth keeping.
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* a file still held */
  }
  console.log(`\nVerdict: ${unexpected.length ? 'NOT as expected' : 'as expected'}`);
  for (const u of unexpected) console.log(`  - ${u}`);
  console.log(`\nKept: ${outDir}`);
  return unexpected.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(2);
  },
);
