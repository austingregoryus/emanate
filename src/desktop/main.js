'use strict';
// The app itself: one window, a tray icon, and the engine running alongside
// them in this process. The window's page is an ordinary static page with no
// access to the computer. It asks the app for things through a handful of
// messages (see preload.js), and each message is honoured only if it comes
// from that page in that window.
//
// What this process will not do: load anything from the network for its own
// interface (every request the window makes that is not a local file is
// cancelled), grant the page any permission (camera, location, notifications),
// open a new window, or browse anywhere on its own. Browsing happens only in
// the separate browser a session starts, and only when the user asks.
//
// The one thing it sends over the network itself goes to the user's own
// language model, and only once its address has been entered and a persona is
// being written with it: the brief, the names of the personas there already
// are, and nothing else.

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, powerMonitor, shell, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createRuntime } = require('../engine/runtime');
const { createScheduler, personaChooser } = require('../engine/scheduler');
const { sessionsOn, visitsToHostOn, summarize } = require('../engine/stats');
const { localDay, resolveDataDir, readJson, writeJson } = require('../engine/store');
const { probeSchedule } = require('../engine/probe');
const { findInstalledChannel } = require('../engine/browser');
const { isAppSender } = require('./trust');

const VERSION = require('../../package.json').version;
const UI_DIR = path.join(__dirname, '..', 'ui');
const TRAY_DIR = path.join(__dirname, 'tray');
const INDEX_URL = pathToFileURL(path.join(UI_DIR, 'index.html')).href;

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

// Development aid: with EMANATE_CAPTURE set to a file name, the app opens,
// saves a picture of its window there and closes again.
const CAPTURE = process.env.EMANATE_CAPTURE || null;
const CAPTURE_ROUTE = process.env.EMANATE_ROUTE || '';

app.setName('Emanate');
// Everything the app keeps lives in one folder (or the one named by
// EMANATE_DATA_DIR), shared with the command line.
const dataDir = resolveDataDir();
fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);
app.setPath('sessionData', path.join(dataDir, 'window')); // the window's own storage and cache

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start() {
  let window = null;
  let tray = null;
  let runtime = null;
  let scheduler = null;
  let probeScheduler = null;
  let priceRunning = false;
  let forgeRunning = false;
  let stopForge = null;
  let forgeResult = null;
  let freshRunning = false;
  let stopFresh = null;
  let freshResult = null;
  let quitting = false;
  let lastIdle = null;
  const logLines = [];
  const logFile = path.join(dataDir, 'emanate.log');

  const time = () => new Date().toLocaleTimeString();
  function log(line) {
    const text = `${time()}  ${line}`;
    logLines.push(text);
    if (logLines.length > 400) logLines.shift();
    fs.appendFile(logFile, `${new Date().toISOString()}  ${line}\n`, () => {});
    if (window && !window.isDestroyed()) window.webContents.send('log', text);
  }

  // What the app wrote to its log last time, so the Log page does not start
  // blank after a restart. Each line in the file is "when (UTC)  what"; the
  // "when" is shown in the same local clock as new lines are.
  function loadLogTail() {
    let lines = [];
    try {
      lines = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-80);
    } catch {
      return; // no log yet: the first run
    }
    for (const line of lines) {
      const match = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/);
      if (match && match[2]) logLines.push(`${new Date(match[1]).toLocaleTimeString()}  ${match[2]}`);
    }
  }

  function runtimeOptions() {
    return { dataDir, log };
  }

  // What the window is shown of the settings: everything but the AI server's
  // key. The window is told whether there is one, and sends a key only when
  // the user types one, so the key itself never travels back out.
  function shownSettings(settings = runtime.settings.get()) {
    return { ...settings, ai: { ...settings.ai, apiKey: '', hasKey: runtime.hasAiKey() } };
  }

  // Everything the window shows, in one object.
  function snapshot() {
    const settings = runtime.settings.get();
    const status = scheduler.status();
    return {
      version: VERSION,
      dataDir,
      browser: findInstalledChannel(settings.browser.channel),
      settings: shownSettings(settings),
      scheduler: status,
      personas: runtime.store.list(),
      stats: summarize(runtime.dirs.activity, { days: 14 }),
      idleSeconds: lastIdle,
      effect: runtime.effectSummary ? runtime.effectSummary() : null,
      effectRunning: Boolean(probeScheduler && probeScheduler.busy()),
      price: runtime.priceSummary ? runtime.priceSummary() : null,
      priceRunning: Boolean(priceRunning),
      forge: forgeResult,
      forgeRunning: Boolean(forgeRunning),
      fresh: runtime.freshState ? runtime.freshState() : {},
      freshResult,
      freshRunning: Boolean(freshRunning),
      log: logLines.slice(-80),
    };
  }

  let broadcastTimer = null;
  function broadcast() {
    if (!window || window.isDestroyed()) return;
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      if (window && !window.isDestroyed()) window.webContents.send('state', snapshot());
    }, 250);
  }

  // The tray icon. macOS is given the plain black picture, which it recolours
  // for a light menu bar or a dark one; the other systems, the coloured one.
  function trayImage(on) {
    const mac = process.platform === 'darwin';
    const image = nativeImage.createFromPath(path.join(TRAY_DIR, `${on ? 'on' : 'off'}${mac ? 'Template' : ''}.png`));
    if (mac) image.setTemplateImage(true);
    return image;
  }

  function updateTray() {
    if (!tray) return;
    const settings = runtime.settings.get();
    const status = scheduler.status();
    const on = settings.background.enabled;
    tray.setImage(trayImage(on));
    let note = `Emanate — background mode ${on ? 'on' : 'off'}`;
    if (status.state === 'running') note += ` — reading as ${nameOf(status.running.personaId)}`;
    else if (status.state === 'scheduled') note += ` — next session at ${new Date(status.scheduledFor).toLocaleTimeString()}`;
    tray.setToolTip(note);
    const checked = { type: 'checkbox', label: 'Background mode', checked: on, click: (item) => runtime.settings.patch({ background: { enabled: item.checked } }) };
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Emanate', click: showWindow },
        { label: 'Run a session now', click: () => runNow().catch((err) => log(String(err.message))) },
        { type: 'separator' },
        checked,
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]),
    );
  }

  const nameOf = (id) => ((runtime.store.get(id) || {}).name) || id;

  function showWindow() {
    if (!window || window.isDestroyed()) createWindow();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  function createWindow() {
    const saved = readJson(path.join(dataDir, 'window.json'), {});
    const bounds = Number.isInteger(saved.width) ? saved : {};
    // The bar along the top is the page's own on Windows and macOS. Windows
    // draws its window buttons in the right corner, where the page leaves
    // them room; macOS draws its three at the left, where the sidebar's
    // first row makes room for them. Linux desktops differ too much in
    // whether they can draw buttons over a page, so there the system's own
    // bar is kept.
    const topBar =
      process.platform === 'win32'
        ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#141317', symbolColor: '#9a97a3', height: 48 } }
        : process.platform === 'darwin'
          ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 18 } }
          : {};
    window = new BrowserWindow({
      width: bounds.width || 1120,
      height: bounds.height || 740,
      x: Number.isInteger(bounds.x) ? bounds.x : undefined,
      y: Number.isInteger(bounds.y) ? bounds.y : undefined,
      minWidth: 880,
      minHeight: 580,
      show: false,
      title: 'Emanate',
      backgroundColor: '#141317',
      autoHideMenuBar: true,
      ...topBar,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false,
        sandbox: true,
        contextIsolation: true,
        webviewTag: false,
        spellcheck: false,
      },
    });
    window.once('ready-to-show', () => {
      window.show();
      if (CAPTURE) {
        setTimeout(async () => {
          try {
            // EMANATE_CLICK presses a button first (the server check, say),
            // and the page is given a moment to answer.
            if (process.env.EMANATE_CLICK) {
              await window.webContents.executeJavaScript(`(document.querySelector(${JSON.stringify(process.env.EMANATE_CLICK)}) || { click() {} }).click()`);
              await new Promise((resolve) => setTimeout(resolve, 3000));
            }
            // The page scrolls smoothly for its users; a picture is taken where a step left it, so the steps jump.
            // They bring one element to the top of the page, below the page's own heading, or to its middle.
            const jump = (selector, where) =>
              `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const main = document.querySelector('main'); if (!el || !main) return; const box = el.getBoundingClientRect(); const at = box.top - main.getBoundingClientRect().top + main.scrollTop; const bar = (main.querySelector('.topbar') || {}).offsetHeight || 0; main.scrollTo({ top: Math.max(0, at - bar - 8${where === 'middle' ? ' - Math.max(0, (main.clientHeight - box.height) / 2)' : ''}), behavior: 'instant' }); })()`;
            // EMANATE_SCROLL names an element to bring into the picture first.
            if (process.env.EMANATE_SCROLL) await window.webContents.executeJavaScript(jump(process.env.EMANATE_SCROLL, 'middle'));
            // EMANATE_OPEN unfolds one persona's list of sites, with the persona's
            // title at the top of the picture. The page is told at once (its own
            // event for that), so a redraw a moment later keeps it open; and the
            // page is given room to scroll, as the last persona cannot otherwise
            // reach the top.
            if (process.env.EMANATE_OPEN) {
              const list = `details.sites[data-id="${process.env.EMANATE_OPEN}"]`;
              await window.webContents.executeJavaScript(`(() => { const d = document.querySelector(${JSON.stringify(list)}); if (d) { d.open = true; d.dispatchEvent(new Event('toggle')); const main = document.querySelector('main'); main.style.paddingBottom = main.scrollHeight + 'px'; } })()`);
              await window.webContents.executeJavaScript(jump(`.persona:has(${list})`, 'top'));
            }
            // A moment for the page to draw what was just asked of it: a picture taken at once shows the frame before.
            await window.webContents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))').catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 400));
            const image = await window.webContents.capturePage();
            fs.writeFileSync(CAPTURE, image.toPNG());
            log(`saved a picture of the window to ${CAPTURE}`);
          } catch (err) {
            log(`could not save the picture: ${err.message}`);
          }
          app.quit();
        }, 2500);
      }
    });
    window.loadFile(path.join(UI_DIR, 'index.html'), { hash: CAPTURE_ROUTE });
    if (process.platform === 'darwin') {
      // macOS takes its shortcuts from the menu bar: without an Edit menu,
      // nothing can be copied or pasted into the settings.
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    } else window.removeMenu();

    // Only the app's own page is ever shown here.
    window.webContents.setWindowOpenHandler(() => {
      log('the window tried to open a second window; refused');
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(INDEX_URL)) event.preventDefault();
    });
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());

    window.on('close', (event) => {
      try {
        const [x, y] = window.getPosition();
        const [width, height] = window.getSize();
        if (!window.isMaximized() && !window.isMinimized()) writeJson(path.join(dataDir, 'window.json'), { x, y, width, height });
      } catch {
        /* where the window was is a convenience, nothing more */
      }
      if (quitting) return;
      // With background mode on, or a session still going, the app keeps running in the tray.
      const keepRunning = runtime.settings.get().background.enabled || scheduler.status().state === 'running' || forgeRunning || freshRunning;
      if (keepRunning) {
        event.preventDefault();
        window.hide();
        log('the window was closed; Emanate keeps running in the notification area');
      }
    });
    window.on('closed', () => {
      window = null;
    });
    window.on('maximize', broadcast);
    window.on('unmaximize', broadcast);
  }

  // One session now, from the window or the tray.
  async function runNow(personaId) {
    return scheduler.runNow(personaId || null);
  }

  function stopSession() {
    scheduler.requestStop();
    if (probeScheduler) probeScheduler.requestStop();
    if (stopForge) stopForge();
    if (stopFresh) stopFresh();
  }

  // Messages the page may send. Each is checked for where it came from.
  const handlers = {
    state: () => snapshot(),
    log: () => logLines.slice(-80),
    settings: (patch) => {
      const wanted = { ...(patch || {}) };
      if (wanted.ai && typeof wanted.ai === 'object' && !Array.isArray(wanted.ai)) {
        // An empty key means "keep the one there is"; clearing it is asked for by name.
        if (wanted.ai.apiKey === '') delete wanted.ai.apiKey;
        if (wanted.ai.clearKey === true) wanted.ai.apiKey = '';
        delete wanted.ai.clearKey;
        delete wanted.ai.hasKey;
      }
      const result = runtime.settings.patch(wanted);
      if (result.problems.length) log(`settings that were not accepted: ${result.problems.map((p) => p.key).join(', ')}`);
      return { settings: shownSettings(result.settings), problems: result.problems };
    },
    persona: (id, on) => {
      runtime.store.setEnabled(id, on === true);
      log(`${nameOf(id)} switched ${on ? 'on' : 'off'}`);
      return runtime.store.list();
    },
    site: (id, action, url) => {
      if (action === 'add') runtime.store.addUrl(id, url);
      else if (action === 'reenable') runtime.store.reenableUrl(id, url);
      else if (action === 'forget') runtime.store.forgetUrl(id, url);
      else if (action === 'remove-persona') return (runtime.removePersona(id), runtime.store.list());
      else if (action === 'clear-searches') {
        const gone = runtime.clearSearches(id);
        log(`${nameOf(id)}: ${gone} fresh search(es) taken away`);
        return runtime.store.list();
      }
      else throw new Error(`unknown action "${action}"`);
      log(`${nameOf(id)}: ${url} ${action === 'add' ? 'added' : action === 'reenable' ? 'put back into rotation' : 'taken away'}`);
      return runtime.store.list();
    },
    run: (personaId) => {
      // Starts the session and answers at once; progress arrives as state updates and log lines.
      scheduler.runNow(personaId || null).catch((err) => log(String(err.message)));
      return scheduler.status();
    },
    stop: () => {
      stopSession();
      return scheduler.status();
    },
    'open-data-folder': () => shell.openPath(dataDir),
    // What the personas have learned and done: the browser profiles, the activity log and the reports. Not the settings, and not personas made later.
    reset: () => {
      if (scheduler.status().state === 'running') throw new Error('wait for the session to end first');
      if (forgeRunning || freshRunning || priceRunning || (probeScheduler && probeScheduler.busy())) throw new Error('wait until nothing is running');
      const gone = [];
      for (const name of ['profiles', 'activity', 'reports', 'probe']) {
        const target = runtime.dirs[name];
        if (target && fs.existsSync(target)) {
          fs.rmSync(target, { recursive: true, force: true });
          gone.push(name);
        }
      }
      runtime.store.forgetLearning();
      runtime = createRuntime(runtimeOptions());
      log('deleted on request: ' + gone.join(', '));
      return gone;
    },
    'effect:run': () => {
      if (!probeScheduler) return Promise.reject(new Error('the effect check is not available'));
      probeScheduler.runNow('probe').catch((err) => log(String(err.message)));
      return probeScheduler.status();
    },
    'price:run': () => {
      if (!runtime.runPriceCheck) return Promise.reject(new Error('the price check is not available'));
      priceRunning = true;
      broadcast();
      runtime
        .runPriceCheck()
        .catch((err) => log(String(err.message)))
        .finally(() => {
          priceRunning = false;
          broadcast();
        });
      return { running: true };
    },
    // Asks the AI server whether it can be used. Nothing is sent until the
    // window asks, and then only to the address the user entered.
    'ai:check': () => runtime.checkAi(),
    // Starts writing personas and answers at once; progress arrives as log lines.
    'persona:forge': ({ brief = '', count = 1, pack = 'everyday' } = {}) => {
      if (forgeRunning) return Promise.reject(new Error('personas are already being made'));
      let stopped = false;
      stopForge = () => {
        stopped = true;
      };
      forgeRunning = true;
      forgeResult = null;
      broadcast();
      runtime
        .forge({ brief: String(brief || '').slice(0, 300), count, pack, shouldStop: () => stopped })
        .then((result) => {
          forgeResult = result;
          for (const row of result.skipped) log(`forge: ${row.name} was not made: ${row.reason}`);
          for (const row of result.dropped) if (row.reason) log(`forge: ${row.name ? `${row.name} was not used: ` : 'nothing was written: '}${row.reason}`);
          log(`forge: ${result.created.length} of ${result.requested} persona(s) made${result.stoppedEarly ? ' (stopped early)' : ''}`);
        })
        .catch((err) => log(String(err.message)))
        .finally(() => {
          forgeRunning = false;
          stopForge = null;
          broadcast();
        });
      return { running: true };
    },
    // Starts writing fresh searches and answers at once; progress arrives as log lines.
    'searches:write': ({ persona = null } = {}) => {
      if (freshRunning) return Promise.reject(new Error('fresh searches are already being written'));
      if (forgeRunning) return Promise.reject(new Error('personas are being made; this waits until they are done'));
      let stopped = false;
      stopFresh = () => {
        stopped = true;
      };
      freshRunning = true;
      freshResult = null;
      broadcast();
      runtime
        .writeSearches({ persona: persona ? String(persona) : null, shouldStop: () => stopped })
        .then((result) => {
          freshResult = result;
          for (const row of result.failed) log(`fresh searches: ${row.name} was passed over: ${row.reason}`);
          log(`fresh searches: ${result.written.reduce((n, w) => n + w.added, 0)} written for ${result.written.length} persona(s), ${result.full.length} already stocked${result.stoppedEarly ? ' (stopped early)' : ''}`);
        })
        .catch((err) => log(String(err.message)))
        .finally(() => {
          freshRunning = false;
          stopFresh = null;
          broadcast();
        });
      return { running: true };
    },
    quit: () => app.quit(),
  };

  function installHandlers() {
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.handle(channel, (event, ...args) => {
        const expected = window && !window.isDestroyed() ? { webContentsId: window.webContents.id, indexUrl: INDEX_URL } : null;
        if (!isAppSender(event, expected)) {
          log(`a "${channel}" request came from somewhere other than the app's own page; refused`);
          throw new Error('refused');
        }
        return handler(...args);
      });
    }
  }

  app.on('second-instance', showWindow);
  app.on('activate', showWindow);

  // Quitting while a session is going: the session is wound down first, so no
  // browser is left open behind the app.
  app.on('before-quit', (event) => {
    const busy = (scheduler && scheduler.busy()) || (probeScheduler && probeScheduler.busy()) || forgeRunning || freshRunning;
    if (busy && !quitting) {
      event.preventDefault();
      quitting = true;
      log('quitting: waiting for the browser to finish');
      if (scheduler) scheduler.requestStop();
      if (probeScheduler) probeScheduler.requestStop();
      if (stopForge) stopForge();
      if (stopFresh) stopFresh();
      const started = Date.now();
      const poll = setInterval(() => {
        const stillBusy = (scheduler && scheduler.busy()) || (probeScheduler && probeScheduler.busy()) || forgeRunning || freshRunning;
        if (!stillBusy || Date.now() - started > 20000) {
          clearInterval(poll);
          app.quit();
        }
      }, 500);
    } else {
      quitting = true;
    }
  });

  app.whenReady().then(async () => {
    // The window's own session: local files only, no permissions, a strict content policy.
    const ses = session.defaultSession;
    // Chromium's own spell checker fetches its dictionary from Google's
    // download servers the moment the first page is made, on Linux, whether
    // or not anything is spell checked. Nothing here is, so the checker is
    // switched off for the session and told to look for its dictionary in a
    // folder of the app's own that holds none: nothing is fetched, then.
    ses.setSpellCheckerEnabled(false);
    ses.setSpellCheckerDictionaryDownloadURL(`${pathToFileURL(path.join(__dirname, 'no-dictionaries')).href}/`);
    ses.webRequest.onBeforeRequest((details, callback) => {
      const local = /^(file|data|devtools|chrome-extension):/.test(details.url) || details.url.startsWith('about:');
      if (!local) log(`the window asked for ${details.url.slice(0, 100)}; cancelled`);
      callback({ cancel: !local });
    });
    ses.setPermissionRequestHandler((_contents, permission, callback) => {
      log(`the window asked for ${permission}; refused`);
      callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CONTENT_SECURITY_POLICY] } });
    });
    // The window needs no proxy for anything: it shows its own files and talks
    // to the browsers it starts over this machine. Saying so stops the browser
    // engine from looking for a proxy on the network each time it starts.
    await ses.setProxy({ mode: 'direct' }).catch((err) => log(`could not set the window to use no proxy: ${err.message}`));

    loadLogTail();
    runtime = createRuntime(runtimeOptions());
    scheduler = createScheduler({
      now: () => new Date(),
      log,
      onChange: () => {
        updateTray();
        broadcast();
      },
      settings: runtime.settings.get,
      idleSeconds: async () => {
        lastIdle = powerMonitor.getSystemIdleTime();
        return lastIdle;
      },
      sessionsToday: () => sessionsOn(runtime.dirs.activity, localDay()),
      visitsToday: (host) => visitsToHostOn(runtime.dirs.activity, localDay(), host),
      // The same chooser the command line uses (see personaChooser): switched
      // on, a page left that it may read today, and the one that has waited
      // longest, read afresh from the activity log at every choice.
      choosePersona: personaChooser({
        list: () => runtime.store.list(),
        activityFile: runtime.dirs.activity,
        roomFor: (id) => runtime.store.hasRoomFor(id, { hostAllowed: (host) => visitsToHostOn(runtime.dirs.activity, localDay(), host) < runtime.settings.get().background.perHostDailyCap }),
      }),
      run: (job) =>
        runtime.session(job.personaId, {
          hooks: { shouldStop: job.shouldStop, log },
          hostAllowed: job.hostAllowed,
        }),
      busy: () => runtime.isBusy(),
    });
    probeScheduler = createScheduler({
      now: () => new Date(),
      log,
      onChange: () => {
        updateTray();
        broadcast();
      },
      // The effect check's own limits: at most twice a day, and six hours apart (see probeSchedule).
      settings: () => probeSchedule(runtime.settings.get()),
      idleSeconds: async () => {
        lastIdle = powerMonitor.getSystemIdleTime();
        return lastIdle;
      },
      sessionsToday: () => runtime.probeRunsOn(localDay()),
      lastRunStartedAt: () => runtime.probeLastStartedAt(),
      visitsToday: () => 0,
      choosePersona: () => 'probe',
      run: (job) => runtime.runEffectProbe({ shouldStop: job.shouldStop }),
      busy: () => scheduler.busy(),
    });
    installHandlers();
    createWindow();
    tray = new Tray(trayImage(runtime.settings.get().background.enabled));
    tray.on('click', showWindow);
    updateTray();
    scheduler.start({ idleMs: 15000, runningMs: 3000 });
    probeScheduler.start({ idleMs: 30000, runningMs: 5000 });
    const settings = runtime.settings.get();
    log(`Emanate ${VERSION} started. Background mode is ${settings.background.enabled ? 'on' : 'off'}.`);
    if (!findInstalledChannel(settings.browser.channel)) log('Neither Google Chrome nor Microsoft Edge was found, so no session can run.');
    setInterval(broadcast, 30000); // keeps the countdown and the idle reading fresh
  });

  app.on('window-all-closed', () => {
    if (!runtime || !runtime.settings.get().background.enabled) app.quit();
  });
}
