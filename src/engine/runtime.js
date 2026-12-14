'use strict';
// Puts the pieces together for whoever is driving: the desktop window, the
// command line, or a test. Everything that can differ between runs (where
// data lives, which browser, what the clock and the dice are) arrives as
// options, so the same code runs in an app window, from a terminal, and
// against the offline stand-in site the tests use.

const fs = require('node:fs');
const path = require('node:path');
const { resolveDataDir, layout, readJson, writeJson } = require('./store');
const { sanitizeSettings } = require('./settings');
const { loadCatalog, createStore, PACKS } = require('./personas');
const { loadAdtech, indexAdtech } = require('./trackers');
const { findInstalledChannel, launchPersonaBrowser } = require('./browser');
const { runSession, visitSite } = require('./session');
const { createSearch } = require('./search');
const { recordSession } = require('./stats');
const { loadProbe, runProbe, probeSummary, probeRunsOn: countProbeRuns, lastProbeStart } = require('./probe');
const { loadPriceConfig, runPriceCheck: execPriceCheck, priceSummary: readPriceSummary } = require('./price');
const { createAi } = require('./ai');
const { forge: makePersonas, throwawayOpen } = require('./forge');
const { createStock, SYSTEM: FRESH_SYSTEM, requestFor, collect, TARGET: FRESH_TARGET, LOW: FRESH_LOW, MOST_BATCH: FRESH_MOST } = require('./fresh');

// Ships with the app, read-only: the persona list and the list of known
// advertising services.
const DATA_DIR = path.join(__dirname, '..', '..', 'data');

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

// A patch replaces only the settings it mentions.
function mergeDeep(base, patch) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? mergeDeep(base[key], value) : value;
  }
  return out;
}

function createRuntime(options = {}) {
  const dataDir = options.dataDir || resolveDataDir();
  const dirs = layout(dataDir);
  const hooks = {
    random: options.random || Math.random,
    sleep: options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: options.now || (() => new Date()),
    shouldStop: options.shouldStop || (() => false),
    log: options.log || (() => {}),
  };
  const catalogFile = options.catalogPath || path.join(DATA_DIR, 'personas.json');
  const loaded = loadCatalog(catalogFile, { allowHttp: Boolean(options.allowHttp) });
  if (!loaded.catalog) throw new Error(`The persona list has problems:\n${loaded.errors.slice(0, 8).join('\n')}`);
  const adtech = indexAdtech(loadAdtech(options.adtechPath || path.join(DATA_DIR, 'adtech-domains.json')));
  let settings = sanitizeSettings(readJson(dirs.settings, {})).values;
  const store = createStore({ catalog: loaded.catalog, stateFile: dirs.personaState, now: hooks.now, random: hooks.random });
  // What each persona has waiting to type (see fresh.js).
  const stock = createStock({ file: dirs.fresh });

  function browserOptions() {
    const preferred = settings.browser.channel;
    return {
      channel: (options.channel || findInstalledChannel(preferred) || {}).channel || null,
      windowMode: options.windowMode || settings.browser.windowMode,
      // Read once per launch, so a change while a session runs applies from the next one.
      resolver: options.resolver !== undefined ? options.resolver : settings.browser.resolver,
      extraArgs: options.extraArgs || [],
    };
  }

  // How sessions arrive through a search: the real engines, unless the caller
  // (a test, say) points them somewhere else. An arrival takes its query from
  // the persona's stock of fresh searches when there is one.
  function makeSearch() {
    return createSearch({ engines: options.searchEngines, overrides: options.searchOverrides, random: hooks.random, log: hooks.log, take: (persona, url) => stock.take(String(persona.id || ''), url), suits: (persona, url) => stock.suits(String(persona.id || ''), url) });
  }

  // What is using the browser right now. Only one thing ever does.
  const activity = { session: false, probe: false, price: false, forge: false };
  const isBusy = () => activity.probe || activity.price || activity.forge;
  const WAIT_FOR_FORGE = 'personas are being made; this waits until they are done';

  // Runs one session for one persona and adds it to the activity log.
  async function session(personaId, extra = {}) {
    const launch = browserOptions();
    if (!launch.channel) throw new Error('Emanate could not find Google Chrome or Microsoft Edge. Install either one and it will be used as it is.');
    activity.session = true;
    let report;
    try {
      // With fresh searches switched on, a persona that is running short is given more first.
      await prepareSession(personaId);
      report = await runSession(
        {
          ...hooks,
          ...(extra.hooks || {}),
          store,
          settings,
          dirs,
          adtech,
          launch,
          // One arrival function per session: a search engine that asked for a
          // bot check is left alone for the rest of that session.
          search: extra.search || options.search || makeSearch(),
          hostAllowed: extra.hostAllowed || null,
          openBrowser: options.openBrowser || null,
        },
        personaId,
      );
    } finally {
      activity.session = false;
    }
    // A session that read nothing (every page was at its limit for today) is
    // said in the log, not kept as activity: it is not one, and it does not
    // use up any of the day's budget.
    if (report.visits.length) recordSession(dirs.activity, report);
    return report;
  }

  // The effect check (see probe.js): each persona that is on, and one clean
  // profile, read the same few pages; the adverts each is shown are compared.
  // It uses the personas' real profiles, and a profile of its own for the
  // clean side that nothing else ever uses.
  function probeConfig() {
    // Personas made later count too: their sites and searches are what they are interested in.
    return loadProbe(options.probePath || path.join(DATA_DIR, 'probe.json'), { personas: store.all() });
  }

  async function runEffectProbe({ shouldStop, pages } = {}) {
    if (activity.session) throw new Error('a session is running; the effect check waits until it is over');
    if (activity.probe) throw new Error('the effect check is already running');
    if (activity.price) throw new Error('the price check is running; the effect check waits until it is over');
    if (activity.forge) throw new Error(WAIT_FOR_FORGE);
    const launch = browserOptions();
    if (!launch.channel) throw new Error('Emanate could not find Google Chrome or Microsoft Edge. Install either one and it will be used as it is.');
    activity.probe = true;
    try {
      return await runProbe({
        dirs,
        config: probeConfig(),
        adtech,
        // The sites come along so that the summary can tell an advert from one of them from any other advertiser's.
        personas: store.list().map((p) => ({ id: p.id, name: p.name, enabled: p.enabled, urls: p.urls.map((u) => u.url) })),
        pagesPerRun: pages || options.probePagesPerRun,
        scrolls: options.probeScrolls,
        scrollMs: options.probeScrollMs,
        launch: (personaId) => (personaId ? launchPersonaBrowser(dirs, personaId, launch) : launchPersonaBrowser({ ...dirs, profiles: dirs.probe }, 'clean-profile', launch)),
        // A persona that has no sessions behind it still counts: it reads one of its own sites first.
        seed: async (browser, personaId) => {
          const persona = store.get(personaId);
          if (!persona) return;
          const url = persona.urls[Math.floor((hooks.random || Math.random)() * persona.urls.length)];
          await visitSite(browser.page, url, {
            ...hooks,
            store,
            settings,
            dirs,
            adtech,
            session: settings.session,
            searchSettings: { enabled: false },
            search: null,
            adtech,
            persona,
            pages: browser,
          });
        },
        log: hooks.log,
        shouldStop,
        now: hooks.now,
        random: hooks.random,
        sleep: hooks.sleep,
      });
    } finally {
      activity.probe = false;
    }
  }

  const effectSummary = () => probeSummary(dirs);
  const probeRunsOn = (day) => countProbeRuns(dirs, day);
  const probeLastStartedAt = () => lastProbeStart(dirs);

  function priceConfig() {
    return loadPriceConfig(options.pricePath || path.join(DATA_DIR, 'price.json'));
  }

  async function runPriceCheck({ shouldStop } = {}) {
    if (activity.session) throw new Error('a session is running; the price check waits until it is over');
    if (activity.probe) throw new Error('the effect check is running; the price check waits until it is over');
    if (activity.price) throw new Error('the price check is already running');
    if (activity.forge) throw new Error(WAIT_FOR_FORGE);
    const launch = browserOptions();
    if (!launch.channel) throw new Error('Emanate could not find Google Chrome or Microsoft Edge. Install either one and it will be used as it is.');
    activity.price = true;
    try {
      return await execPriceCheck({
        dirs,
        config: priceConfig(),
        personas: store.list().map((p) => ({ id: p.id, name: p.name, enabled: p.enabled })),
        launch: (personaId) => launchPersonaBrowser(dirs, personaId, launch),
        launchFresh: (tempRoot) => launchPersonaBrowser({ ...dirs, profiles: tempRoot }, 'fresh', launch),
        log: hooks.log,
        shouldStop,
        now: hooks.now,
        random: hooks.random,
        sleep: hooks.sleep,
      });
    } finally {
      activity.price = false;
    }
  }

  const priceSummary = () => readPriceSummary(dirs);

  // The user's own language model, once they have pointed Emanate at it
  // (Settings, "AI server"). Nothing is sent to it before then. The key may
  // come from the environment instead of the settings file, for anyone who
  // would rather not keep it there.
  function ai() {
    return createAi({ baseUrl: settings.ai.baseUrl, apiKey: settings.ai.apiKey || process.env.EMANATE_AI_KEY || '', model: settings.ai.model, fetch: options.fetch });
  }

  const hasAiKey = () => Boolean(settings.ai.apiKey || process.env.EMANATE_AI_KEY);

  // Asks the server whether it can be used, and what models it offers.
  async function checkAi() {
    return ai().check();
  }

  // Makes personas with the model (see forge.js). The model supplies only
  // words; the sites come from real search engines and every one is opened
  // once and checked. Whatever passes is added switched off.
  async function forge({ brief = '', count = 1, pack = 'everyday', dryRun = false, shouldStop } = {}) {
    if (activity.session) throw new Error('a session is running; new personas wait until it is over');
    if (activity.probe) throw new Error('the effect check is running; new personas wait until it is over');
    if (activity.price) throw new Error('the price check is running; new personas wait until it is over');
    if (activity.forge) throw new Error('personas are already being made');
    if (!settings.ai.baseUrl) throw new Error('No AI server is set. Put its address and a model name in Settings, under "AI server".');
    if (!settings.ai.model) throw new Error('No model is named. Put the model to use in Settings, under "AI server".');
    if (!PACKS.includes(pack)) throw new Error(`The pack must be "everyday" or "high-value", not "${pack}".`);
    activity.forge = true;
    try {
      const launch = browserOptions();
      return await makePersonas({
        ai: ai(),
        store,
        brief,
        count,
        pack,
        dryRun,
        index: adtech,
        log: hooks.log,
        shouldStop,
        random: hooks.random,
        sleep: hooks.sleep,
        now: hooks.now,
        overrides: options.searchOverrides,
        engines: options.searchEngines,
        allowLocal: Boolean(options.allowLocal || options.allowHttp),
        // Looking for sites uses a browser in a profile that is thrown away afterwards.
        open: options.openBrowser || (launch.channel ? throwawayOpen(launchPersonaBrowser, dirs, launch) : null),
      });
    } finally {
      activity.forge = false;
    }
  }

  // One line a person can read, for when the model could not be asked.
  const aiReason = (err) => String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 160);

  // Asks the model for fresh searches for one persona, up to `upTo` in its
  // stock, and keeps what passes the rules (see fresh.js). One request.
  async function refill(persona, upTo = FRESH_TARGET) {
    const want = Math.min(FRESH_MOST, upTo - stock.count(persona.id));
    if (want <= 0) return { added: 0, want: 0 };
    const typed = stock.get(persona.id);
    const answer = await ai().json({ system: FRESH_SYSTEM, user: requestFor(persona, { used: typed ? typed.used.slice(-40) : [], want }), temperature: 0.9, maxTokens: 700 });
    const { searches, repeated, refused } = collect(answer, { known: [...persona.searches, ...(typed ? [...typed.used, ...typed.fresh] : [])], limit: want });
    const added = stock.add(persona.id, searches, { at: hooks.now(), model: settings.ai.model });
    return { added: added.length, want, repeated, refused };
  }

  // Before a session, with fresh searches switched on: a persona whose stock
  // is low is given more. One small request, before any browser opens. A
  // server that does not answer costs nothing; the session goes ahead.
  async function prepareSession(personaId) {
    if (!settings.ai.freshSearches || !settings.ai.baseUrl || !settings.ai.model) return null;
    if (stock.count(personaId) >= FRESH_LOW) return null;
    const persona = store.get(personaId);
    if (!persona) return null;
    try {
      const { added } = await refill(persona, FRESH_TARGET);
      hooks.log(`fresh searches: ${added ? `${added} written for ${persona.name} before the session` : `nothing new for ${persona.name} before the session; the model repeated what was there`}`);
      return added;
    } catch (err) {
      hooks.log(`fresh searches: none could be written for ${persona.name} (${aiReason(err)}); the session uses its own searches`);
      return null;
    }
  }

  // Writes fresh searches for one persona, or for every persona that is on,
  // one request at a time. Personas whose stock is full are not asked.
  async function writeSearches({ persona: one = null, shouldStop } = {}) {
    if (activity.forge) throw new Error(WAIT_FOR_FORGE);
    if (!settings.ai.baseUrl) throw new Error('No AI server is set. Put its address and a model name in Settings, under "AI server".');
    if (!settings.ai.model) throw new Error('No model is named. Put the model to use in Settings, under "AI server".');
    const every = one ? [store.get(one)].filter(Boolean) : store.list().filter((p) => p.enabled);
    if (one && !every.length) throw new Error(`unknown persona "${one}"`);
    const report = { written: [], full: [], failed: [], stoppedEarly: false };
    for (const persona of every) {
      if (shouldStop && shouldStop()) {
        report.stoppedEarly = true;
        break;
      }
      const have = stock.count(persona.id);
      if (have >= FRESH_TARGET) {
        report.full.push({ id: persona.id, name: persona.name, stock: have });
        continue;
      }
      try {
        const { added } = await refill(persona, FRESH_TARGET);
        const now = stock.count(persona.id);
        report.written.push({ id: persona.id, name: persona.name, added, stock: now });
        hooks.log(`fresh searches: ${added ? `${added} written for ${persona.name} (${now} in stock)` : `nothing new for ${persona.name}; the model repeated what was there`}`);
      } catch (err) {
        report.failed.push({ id: persona.id, name: persona.name, reason: aiReason(err) });
        hooks.log(`fresh searches: ${persona.name} was passed over (${aiReason(err)})`);
      }
    }
    return report;
  }

  // Takes away the fresh searches a persona has not typed yet.
  function clearSearches(id) {
    const persona = store.get(id);
    if (!persona) throw new Error(`unknown persona "${id}"`);
    const gone = stock.clear(id);
    if (gone) hooks.log(`${persona.name}: ${gone} fresh search(es) taken away`);
    return gone;
  }

  // What the window shows of the stocks: the searches waiting for each persona
  // that has any, and how many were typed from earlier stocks.
  function freshState() {
    return Object.fromEntries(Object.entries(stock.all()).map(([id, row]) => [id, { fresh: row.fresh, used: row.used.length, made: row.made }]));
  }

  // Takes away a persona that was made later, together with the browser
  // profile it learned with. Nothing may be using a browser at the time.
  function removePersona(id) {
    if (activity.session || activity.probe || activity.price || activity.forge) throw new Error('wait until nothing is running');
    const found = store.get(id);
    if (!found) throw new Error(`unknown persona "${id}"`);
    store.removePersona(id);
    stock.forget(id);
    const profile = path.join(dirs.profiles, id);
    if (fs.existsSync(profile)) fs.rmSync(profile, { recursive: true, force: true });
    hooks.log(`${found.name} removed, with its browser profile`);
  }

  function getSettings() {
    return structuredClone(settings);
  }

  function patchSettings(patch) {
    const result = sanitizeSettings(mergeDeep(settings, patch));
    settings = result.values;
    writeJson(dirs.settings, settings);
    return { settings: getSettings(), problems: result.problems };
  }

  return {
    dirs,
    catalog: loaded.catalog,
    store,
    adtech,
    settings: { get: getSettings, patch: patchSettings },
    browserOptions,
    session,
    makeSearch,
    isBusy,
    probeConfig,
    runEffectProbe,
    effectSummary,
    probeRunsOn,
    probeLastStartedAt,
    priceConfig,
    runPriceCheck,
    priceSummary,
    ai,
    hasAiKey,
    checkAi,
    forge,
    stock,
    freshState,
    prepareSession,
    writeSearches,
    clearSearches,
    removePersona,
  };
}

module.exports = { createRuntime, mergeDeep, DATA_DIR };
