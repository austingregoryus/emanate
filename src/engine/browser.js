'use strict';
// How Emanate starts a browser for a persona, and stops it again. It uses the
// Chrome (or, failing that, Edge) that is already installed, started the way
// the Start menu starts it: the same program, the real user agent, the real
// screen and language, none of the switches that test tools add. Nothing
// about the browser is disguised, because nothing about it is changed. What
// Emanate adds is a profile folder of its own (one per persona, created here)
// and a control port on a random local number that lives exactly as long as
// the session. Before the browser starts, the cache in that profile is
// emptied if it has grown large (see cache.js); nothing else in it is
// touched, and no other profile is ever named.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Connection, Tab, sleep } = require('./cdp');
const { writeJson } = require('./store');
const { emptyCache } = require('./cache');

// Where the two browsers are installed on each system Emanate has a build
// for. Chrome is preferred; Edge is used when Chrome is not there. Only the
// program is looked for: never a profile.
const CHANNEL_PATHS = {
  win32: {
    chrome: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    ],
    msedge: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
  },
  darwin: {
    chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')],
    msedge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', path.join(os.homedir(), 'Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')],
  },
  linux: {
    chrome: ['/opt/google/chrome/chrome', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'],
    msedge: ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge'],
  },
};
const INSTALLED = CHANNEL_PATHS[process.platform] || {};

// Keeps a page counting as on screen even when another window is later put
// on top of it, so it keeps loading and laying out as if someone were
// reading. For Edge, the same switch also stops it signing the persona
// profile into the Microsoft account signed in to Windows. Both are features
// of the browser on Windows; the other systems need neither.
const FEATURE_SWITCHES = {
  win32: { chrome: ['CalculateNativeWinOcclusion'], msedge: ['CalculateNativeWinOcclusion', 'msImplicitSignin'] },
};

// Switched off on every system. The media router is the part of the browser
// that looks for devices to cast to on the local network and, having found
// one, connects to it. A persona never casts, and no page can see whether it
// is there. Left on, the browser connected to a device on the network it was
// started on about five seconds after every start, with only the stand-in
// site open.
const OFF_EVERYWHERE = ['MediaRouter'];

// Public resolvers that answer over HTTPS. Chosen per persona profile as the
// browser's own "Use secure DNS" setting, so that one browser, and nothing
// else on the machine or the network, looks names up through it. It is how
// advertising can reach the personas on a network whose DNS filter blocks it:
// the filter stays exactly as it is for everything else.
const RESOLVERS = {
  quad9: { name: 'Quad9', templates: 'https://dns.quad9.net/dns-query', note: 'Blocks known malicious sites. Does not block advertising.' },
  cloudflare: { name: 'Cloudflare', templates: 'https://cloudflare-dns.com/dns-query', note: 'Blocks nothing.' },
  google: { name: 'Google', templates: 'https://dns.google/dns-query', note: 'Blocks nothing.' },
};
const RESOLVER_KEY = 'dns_over_https'; // where the browser keeps its "Use secure DNS" choice

// Writes the choice into a profile of Emanate's own before its browser starts.
// 'system' (or anything unknown) takes the setting out again, which is the
// browser's normal behaviour: this network's DNS, whatever it does. Returns
// whether anything was changed.
function applyResolver(profileDir, resolver) {
  const file = path.join(profileDir, 'Local State');
  const choice = resolver && Object.prototype.hasOwnProperty.call(RESOLVERS, resolver) ? RESOLVERS[resolver] : null;
  let state = {};
  if (fs.existsSync(file)) {
    try {
      state = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      state = {}; // unreadable: nothing in it is worth keeping (it is a persona's profile)
    }
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
  const current = state[RESOLVER_KEY];
  if (choice) {
    const wanted = { mode: 'secure', templates: choice.templates };
    if (current && current.mode === wanted.mode && current.templates === wanted.templates) return false;
    state[RESOLVER_KEY] = wanted;
  } else {
    if (!Object.prototype.hasOwnProperty.call(state, RESOLVER_KEY)) return false;
    delete state[RESOLVER_KEY];
  }
  fs.mkdirSync(profileDir, { recursive: true });
  writeJson(file, state); // written whole and renamed into place, like everything Emanate keeps
  return true;
}

// Returns { channel, executablePath } for the browser to use, or null.
function findInstalledChannel(preferred = 'auto') {
  const order = preferred === 'auto' || !INSTALLED[preferred] ? Object.keys(INSTALLED) : [preferred];
  for (const channel of order) {
    const executablePath = (INSTALLED[channel] || []).find((file) => file && fs.existsSync(file));
    if (executablePath) return { channel, executablePath };
  }
  return null;
}

function profileDirFor(dirs, personaId) {
  return path.join(dirs.profiles, personaId);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// The switches the browser is started with, all of them.
function launchSwitches({ profileDir, port, channel, windowMode = 'normal', extraArgs = [], features }) {
  features = features || [...((FEATURE_SWITCHES[process.platform] || {})[channel] || []), ...OFF_EVERYWHERE];
  const switches = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run', // skips Chrome's own welcome bubble; no page can see it
    '--no-default-browser-check',
  ];
  if (features.length) switches.splice(4, 0, `--disable-features=${features.join(',')}`);
  if (channel === 'msedge') switches.push('--edge-skip-compat-layer-relaunch'); // Edge can otherwise restart itself and drop the control connection
  switches.push(windowMode === 'minimized' ? '--start-minimized' : '--window-size=1280,800');
  return [...switches, ...extraArgs, 'about:blank'];
}

async function listTabs(port, timeout = 2000) {
  const reply = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeout) });
  return reply.ok ? reply.json() : [];
}

async function waitForPage(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const page = (await listTabs(port)).find((t) => t.type === 'page');
      if (page) return page;
    } catch {
      /* not listening yet */
    }
    await sleep(150);
  }
  return null;
}

function exited(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

// Starts the browser for one persona and connects to its window. Resolves to
// { page, adopt, opened, waitFor, shutStrayPages, close, port, channel }.
// `page` is the tab being read; a visit that moved to a second tab (a search
// result opens one) calls `adopt`. Always call close().
async function launchPersonaBrowser(dirs, personaId, options = {}) {
  const found = findInstalledChannel(options.channel);
  if (!found) throw new Error('Emanate could not find Google Chrome or Microsoft Edge. Install either one and it is used as it is.');
  const { channel, executablePath } = found;
  const profileDir = profileDirFor(dirs, personaId);
  fs.mkdirSync(profileDir, { recursive: true });
  // The browser for this profile is shut now (one browser at a time, see the
  // runtime), so this is the moment its cache can be emptied if it has grown.
  const cacheCleared = emptyCache(dirs, personaId);
  applyResolver(profileDir, options.resolver); // before the browser starts: it reads the file once, at start
  const port = await freePort();
  const child = spawn(executablePath, launchSwitches({ profileDir, port, channel, windowMode: options.windowMode, extraArgs: options.extraArgs, features: options.features }), { stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  const target = await waitForPage(port, options.startupTimeout || 30000);
  if (!target) {
    child.kill();
    throw new Error(`The browser (${channel}) did not start.`);
  }
  // A second connection to the browser as a whole, used for two things:
  // refusing file downloads, and closing it cleanly at the end.
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5000) })).json();
  const browser = await Connection.connect(version.webSocketDebuggerUrl);
  browser.send('Browser.setDownloadBehavior', { behavior: 'deny' }, { timeout: 5000 }).catch(() => {});
  const page = await Tab.connect(target.webSocketDebuggerUrl, { port, targetId: target.id, channel });
  let reading = { tab: page, targetId: target.id };

  // Second tabs. A search result opens the site in one, and a click is a user
  // gesture, so any page can open one. Each is watched from its very first
  // request (the browser holds it for a moment until it is being listened to),
  // which is what lets a search arrival be checked on the request itself and
  // every advertising call be counted.
  const tabs = new Map(); // targetId -> { tab, targetId }
  browser.on('Target.attachedToTarget', (p) => {
    const info = p.targetInfo || {};
    if (info.type !== 'page' || info.targetId === target.id) return;
    // A held tab starts loading the moment this is called, so it is called
    // only once the listening is in place (see Tab.attach).
    const resume = p.waitingForDebugger ? () => browser.send('Runtime.runIfWaitingForDebugger', {}, { sessionId: p.sessionId }) : null;
    Tab.attach(browser.session(p.sessionId), { port, targetId: info.targetId, channel, sessionId: p.sessionId }, resume)
      .then((tab) => {
        tabs.set(info.targetId, { tab, targetId: info.targetId });
      })
      .catch(() => {
        if (resume) resume().catch(() => {}); // it could not be watched; it must not be left hanging
      });
  });
  browser.on('Target.detachedFromTarget', (p) => {
    for (const [id, t] of tabs) if (t.targetId === p.targetId || t.tab.info.sessionId === p.sessionId) tabs.delete(id);
  });
  browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }, { exclude: true }] }, { timeout: 5000 }).catch(() => {});

  // Resolves to the first tab (other than `from`) that satisfies `test`, as
  // soon as one does; null if none does within `ms`.
  async function waitFor(test, ms, from = reading.targetId) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      for (const t of tabs.values()) {
        if (t.targetId === from) continue;
        let ok = false;
        try {
          ok = Boolean(test(t.tab));
        } catch {
          /* the tab is on its way out */
        }
        if (ok) return t.tab;
      }
      await sleep(150);
    }
    return null;
  }

  // Makes a second tab the one being read and closes the one before it.
  // The browser answers the request to close a tab before the tab is really
  // gone: it stays listed for some milliseconds more (seen in two of fourteen
  // arrivals), so the end is waited for.
  async function adopt(tab) {
    if (!tab || tab === reading.tab) return;
    const previous = reading;
    reading = { tab, targetId: tab.info.targetId };
    try {
      await fetch(`http://127.0.0.1:${port}/json/close/${previous.targetId}`, { signal: AbortSignal.timeout(2000) });
    } catch {
      /* already gone */
    }
    previous.tab.close();
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      let listed = true;
      try {
        listed = (await listTabs(port)).some((t) => t.id === previous.targetId);
      } catch {
        listed = false; // the browser is on its way out
      }
      if (!listed) return;
      await sleep(20);
    }
  }

  // Any tab other than the one being read is closed again.
  async function shutStrayPages() {
    try {
      for (const t of await listTabs(port)) {
        if (t.type === 'page' && t.id !== reading.targetId) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`, { signal: AbortSignal.timeout(2000) }).catch(() => {});
      }
    } catch {
      /* the browser is on its way out */
    }
  }

  async function close() {
    for (const t of tabs.values()) t.tab.close();
    tabs.clear();
    reading.tab.close();
    await browser.send('Browser.close', {}, { timeout: 3000 }).catch(() => {});
    browser.close();
    if (!(await exited(child, 10000))) child.kill();
  }

  return {
    get page() {
      return reading.tab;
    },
    get targetId() {
      return reading.targetId;
    },
    adopt,
    waitFor,
    close,
    shutStrayPages,
    port,
    channel,
    profileDir,
    cacheCleared, // bytes of cache that stood in the way and were emptied (see cache.js); 0 if none
  };
}

module.exports = { findInstalledChannel, profileDirFor, launchSwitches, launchPersonaBrowser, applyResolver, RESOLVERS, freePort, CHANNEL_PATHS };
