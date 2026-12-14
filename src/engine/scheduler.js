'use strict';
// When a session happens while nobody is at the computer. Background mode is
// off until it is switched on. Once it is on: when the keyboard and mouse have
// been quiet for a while, one session is arranged a few minutes ahead. If the
// user comes back before then it is quietly dropped, and a session that has
// already started is wound down. Only one session runs at a time, and a daily
// budget and a per-site cap keep the whole thing modest.
//
// Nothing here reads a clock or starts a timer by itself: both arrive in
// `deps`, so the tests can drive a minute at a time.

const { lastRunAt } = require('./stats');

const clock = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// Whether a session may run now, given the optional active hours
// ({ start, end } in whole local hours; a span that passes midnight is fine).
function inActiveHours(span, date) {
  if (!span) return true;
  const hour = date.getHours();
  const { start, end } = span;
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

// Which persona runs next: one that is switched on, and of those the one that
// has gone longest without a session (never-run ones first). `lastRunAt` maps
// an id to when it last ran, or null.
function choosePersona({ personas, lastRunAt = () => null, random = Math.random }) {
  const candidates = personas.filter((p) => p.on);
  if (!candidates.length) return null;
  const keyed = candidates.map((p) => ({ id: p.id, at: lastRunAt(p.id) || 0, roll: random() }));
  keyed.sort((a, b) => a.at - b.at || a.roll - b.roll);
  return keyed[0].id;
}

// The chooser the window and the command line share: who is switched on, has
// a page left that it may read today, and has waited longest. When each one
// last ran is read from the activity log at every choice, so it stays right
// however long the window has been open. `list` gives the personas (with
// `enabled`); `roomFor` says whether a persona may still read a page today
// (the per-host limit in the settings). A persona with nothing left is left
// out; if that is every one of them, the one that has waited longest is
// chosen all the same, and its session says why it read nothing.
//
// The window once kept a table of its own here and compared a time with the
// text it was written as, so the table never moved on: after one round every
// scheduled session fell to the same persona.
function personaChooser({ list, activityFile, roomFor = () => true }) {
  return () => {
    const personas = list().map((p) => ({ id: p.id, on: p.enabled }));
    const able = personas.filter((p) => p.on && roomFor(p.id));
    return choosePersona({ personas: able.length ? able : personas, lastRunAt: lastRunAt(activityFile) });
  };
}

function createScheduler(deps) {
  const now = deps.now || (() => new Date());
  const random = deps.random || Math.random;
  const log = deps.log || (() => {});
  const setTimer = deps.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer || ((handle) => clearTimeout(handle));
  const background = () => deps.settings().background;

  let pending = null; // { at, timer, reason }
  let running = null; // { personaId, reason, startedAt }
  let stopRequested = false;
  let lastIdle = null;
  let lastOutcome = null;
  let loop = null;

  function status() {
    return {
      state: running ? 'running' : pending ? 'scheduled' : background().enabled ? 'waiting' : 'off',
      scheduledFor: pending ? new Date(pending.at).toISOString() : null,
      running: running ? { ...running } : null,
      stopping: Boolean(running) && stopRequested,
      idleSeconds: lastIdle,
      sessionsToday: deps.sessionsToday ? deps.sessionsToday() : null,
      lastOutcome,
    };
  }

  function changed() {
    if (deps.onChange) deps.onChange(status());
  }

  const budgetOk = (bg) => !deps.sessionsToday || deps.sessionsToday() < bg.dailySessionBudget;
  const stillIdle = (bg, idle) => idle >= bg.idleMinutes * 60;
  // Whether enough time has passed since this scheduler's last run began.
  // `minSpacingMinutes` is a limit of the effect check's alone (see
  // probeSchedule): its two runs a day were landing an hour apart, in the
  // same quiet stretch of the night, which made them less like two readings
  // than like one. `deps.lastRunStartedAt` gives that moment in
  // milliseconds, or null when nothing has run yet.
  const spacedOk = (bg) => {
    if (!deps.lastRunStartedAt || !(bg.minSpacingMinutes > 0)) return true;
    const last = deps.lastRunStartedAt();
    return !last || now().getTime() - last >= bg.minSpacingMinutes * 60000;
  };

  function cancel(reason) {
    if (!pending) return;
    clearTimer(pending.timer);
    pending = null;
    if (reason) log(`scheduler: ${reason}`);
    changed();
  }

  // Decides what to do next. Called every so often by whoever runs the
  // scheduler. Returns the state after deciding.
  async function tick() {
    const bg = background();
    const idle = await deps.idleSeconds();
    lastIdle = idle;
    if (running) {
      // Only a session of the scheduler's own gives way when the computer is
      // used again. One asked for by hand was started by someone sitting at
      // the computer: it runs to its end. (Both used to be wound down the
      // moment the keyboard or mouse moved, so a session started from the
      // window always ended after its first page.)
      if (running.reason === 'idle' && !stillIdle(bg, idle)) requestStop();
      return status();
    }
    if (deps.busy && deps.busy()) return status(); // something else is using the browser right now
    if (!bg.enabled) {
      cancel('background mode is off, so the arranged session was dropped'); // switched off with a session still arranged
      return status();
    }
    if (pending) {
      if (!stillIdle(bg, idle)) cancel('the computer is in use again, so the arranged session was dropped');
      else if (!budgetOk(bg)) cancel("today's session budget is reached, so the arranged session was dropped");
      else if (!inActiveHours(bg.activeHours, now())) cancel('outside the active hours, so the arranged session was dropped');
      return status();
    }
    if (!stillIdle(bg, idle) || !budgetOk(bg) || !inActiveHours(bg.activeHours, now()) || !spacedOk(bg)) return status();
    const minutes = bg.minDelayMinutes + random() * (bg.maxDelayMinutes - bg.minDelayMinutes);
    const at = now().getTime() + Math.round(minutes * 60000);
    pending = { at, reason: 'idle', timer: null };
    // The promise is returned for whoever fires the timer by hand (a test); a real timer ignores it.
    pending.timer = setTimer(() => fire().catch((err) => log(`scheduler: ${String((err && err.message) || err)}`)), Math.max(0, at - now().getTime()));
    log(`scheduler: a session is arranged for ${clock(at)}`);
    changed();
    return status();
  }

  // The arranged moment has come.
  async function fire() {
    const planned = pending;
    pending = null;
    if (!planned || running) return status();
    if (deps.busy && deps.busy()) {
      // Something else is using the browser; tick() arranges another once that is over.
      log('scheduler: something else is running, so the arranged session was dropped');
      changed();
      return status();
    }
    const bg = background();
    const idle = await deps.idleSeconds();
    lastIdle = idle;
    // Whatever is checked again here also keeps tick() from arranging another.
    if (!bg.enabled) log('scheduler: background mode is off, so nothing was run');
    else if (!stillIdle(bg, idle)) log('scheduler: the computer is in use again, so the session was dropped');
    else if (!spacedOk(bg)) log('scheduler: the session was dropped: too soon after the last one');
    else if (!budgetOk(bg) || !inActiveHours(bg.activeHours, now())) log('scheduler: the session was dropped: budget or active hours');
    else return execute('idle'); // it reports its own start and end
    changed();
    return status();
  }

  async function execute(reason, personaId) {
    const bg = background();
    const id = personaId || (deps.choosePersona ? deps.choosePersona() : null);
    if (!id) {
      lastOutcome = { at: now().toISOString(), ok: false, note: 'no persona is switched on' };
      log('scheduler: no persona is switched on');
      return null;
    }
    running = { personaId: id, reason, startedAt: now().toISOString() };
    stopRequested = false;
    changed();
    try {
      const report = await deps.run({
        personaId: id,
        reason,
        shouldStop: () => stopRequested,
        hostAllowed: (host) => !deps.visitsToday || deps.visitsToday(host) < bg.perHostDailyCap,
      });
      lastOutcome = { at: now().toISOString(), ok: true, personaId: id, pages: report ? (report.visits || []).filter((v) => v.ok).length : 0, stoppedEarly: Boolean(report && report.stoppedEarly) };
      return report;
    } catch (err) {
      lastOutcome = { at: now().toISOString(), ok: false, personaId: id, note: String((err && err.message) || err).slice(0, 200) };
      log(`scheduler: the session failed: ${lastOutcome.note}`);
      return null;
    } finally {
      running = null;
      changed();
    }
  }

  // Asks the running session to wind down. It finishes the page it is on.
  function requestStop() {
    if (!running || stopRequested) return;
    stopRequested = true;
    log('scheduler: the computer is in use, so the session is being wound down');
    changed();
  }

  return {
    tick,
    fire,
    status,
    requestStop,
    busy: () => Boolean(running),
    // `deps.busy` says when something else is using the browser (the effect
    // check, say), so that only one thing ever runs at a time.
    // One session now, whatever the keyboard and mouse are doing. An arranged
    // session gives way to it.
    async runNow(personaId) {
      if (running || (deps.busy && deps.busy())) throw new Error(running ? 'a session is already running' : 'something else is already running');
      if (pending) {
        clearTimer(pending.timer);
        pending = null;
      }
      return execute('manual', personaId || null);
    },
    // Keeps deciding: every `idleMs` while waiting, every `runningMs` while a session runs.
    start({ idleMs = 15000, runningMs = 3000 } = {}) {
      let stopped = false;
      const step = async () => {
        if (stopped) return;
        await tick().catch((err) => log(`scheduler: ${String((err && err.message) || err)}`));
        if (stopped) return;
        loop = setTimer(step, running ? runningMs : idleMs);
      };
      loop = setTimer(step, 0);
      return () => {
        stopped = true;
        clearTimer(loop);
      };
    },
    inActiveHours: (span, date) => inActiveHours(span, date || now()),
  };
}

module.exports = { createScheduler, choosePersona, personaChooser, inActiveHours };
