'use strict';
// The scheduler on a fake clock: nothing happens before background mode is
// switched on; after that, sessions wait for an idle computer, sit a random
// while, give way the moment the user comes back, and respect the budget.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createScheduler, choosePersona, personaChooser, inActiveHours } = require('../src/engine/scheduler');
const { lastRunAt } = require('../src/engine/stats');
const { probeSchedule } = require('../src/engine/probe');
const { sanitizeSettings } = require('../src/engine/settings');
const { tmpDir } = require('./helpers');

const MINUTE = 60000;

// A clock that only moves when told, and timers that only fire when told.
function world(overrides = {}) {
  const w = {
    time: new Date(2026, 11, 8, 14, 0, 0).getTime(),
    idle: 3 * 3600,
    enabled: false,
    sessions: 0,
    visits: {},
    timers: new Map(),
    nextTimer: 1,
    runs: [],
    log: [],
    changes: [],
    finish: null,
  };
  w.now = () => new Date(w.time);
  w.settings = () => sanitizeSettings({ background: { enabled: w.enabled, ...(overrides.background || {}) } }).values;
  w.setTimer = (fn, ms) => {
    const id = w.nextTimer++;
    w.timers.set(id, { fn, at: w.time + ms });
    return id;
  };
  w.clearTimer = (id) => w.timers.delete(id);
  w.idleSeconds = async () => w.idle;
  w.sessionsToday = () => w.sessions;
  w.visitsToday = (host) => w.visits[host] || 0;
  w.choosePersona = () => 'baker';
  w.run = async (job) => {
    w.runs.push(job);
    w.sessions++;
    if (w.finish) await w.finish(job);
    return { visits: [{ ok: true }, { ok: false }], stoppedEarly: Boolean(job.shouldStop()) };
  };
  const scheduler = createScheduler({
    ...overrides.deps,
    now: w.now,
    random: overrides.random || (() => 0.5),
    log: (line) => w.log.push(line),
    onChange: (state) => w.changes.push(state.state),
    setTimer: w.setTimer,
    clearTimer: w.clearTimer,
    settings: w.settings,
    idleSeconds: w.idleSeconds,
    sessionsToday: w.sessionsToday,
    visitsToday: w.visitsToday,
    // Read at call time, so a test can change how a session goes.
    choosePersona: () => w.choosePersona(),
    run: (job) => w.run(job),
  });
  w.scheduler = scheduler;
  // Moves the clock forward in steps, ticking as the app would.
  w.advance = async (ms, step = 30000) => {
    for (let t = 0; t < ms; t += step) {
      w.time += Math.min(step, ms - t);
      await scheduler.tick();
      await w.fireDue();
    }
  };
  // Lets the earliest timer fire: the clock jumps to its moment.
  w.fireFirst = async () => {
    const earliest = [...w.timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!earliest) return;
    w.time = Math.max(w.time, earliest[1].at);
    w.timers.delete(earliest[0]);
    await earliest[1].fn();
  };
  w.fireDue = async () => {
    for (const [id, timer] of [...w.timers]) {
      if (timer.at <= w.time) {
        w.timers.delete(id);
        await timer.fn();
      }
    }
  };
  return w;
}

test('nothing at all happens while background mode is off', async () => {
  const w = world();
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'off');
  assert.equal(w.timers.size, 0, 'no session is arranged');
  await w.advance(24 * 3600 * 1000, 5 * 60000);
  assert.equal(w.runs.length, 0, 'nothing ran all day');
});

test('once on, an idle computer gets one session after a random wait inside the configured range', async () => {
  for (const [roll, minutes] of [[0, 5], [0.5, 22.5], [0.999, 40]]) {
    const w = world({ random: () => roll });
    w.enabled = true;
    await w.scheduler.tick();
    assert.equal(w.scheduler.status().state, 'scheduled');
    const arranged = [...w.timers.values()][0].at - w.time;
    assert.ok(Math.abs(arranged - (5 + roll * 35) * MINUTE) < 100, `roll ${roll}: ${arranged / MINUTE} minutes`);
    assert.equal(w.runs.length, 0, 'not straight away');
  }
});

test('a computer in use is left alone until it has been idle long enough', async () => {
  const w = world();
  w.enabled = true;
  w.idle = 60; // a minute
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'waiting');
  w.idle = 119;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'waiting', 'idle time has not reached the threshold');
  w.idle = 120;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
});

test('coming back before the arranged moment drops the session; leaving again arranges a new one', async () => {
  const w = world();
  w.enabled = true;
  await w.scheduler.tick();
  const first = [...w.timers.values()][0];
  w.time += 2 * MINUTE;
  w.idle = 20; // the mouse moved
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'waiting');
  assert.equal(w.timers.size, 0, 'the arranged session is gone');
  w.idle = 3600;
  await w.scheduler.tick();
  const second = [...w.timers.values()][0];
  assert.ok(second.at >= first.at + 2 * MINUTE - 1000, 'the new wait starts from now, not from the old moment');
  await w.fireFirst();
  assert.equal(w.runs.length, 1, 'exactly one session ran');
});

test('the arranged session runs when its moment comes, as long as the computer is still idle', async () => {
  const w = world();
  w.enabled = true;
  await w.scheduler.tick();
  await w.fireFirst();
  assert.equal(w.runs.length, 1);
  assert.equal(w.runs[0].personaId, 'baker');
  assert.equal(w.runs[0].reason, 'idle');
  assert.equal(w.runs[0].shouldStop(), false);
  assert.deepEqual(w.changes.slice(-3), ['scheduled', 'running', 'waiting']);
  assert.equal(w.scheduler.status().sessionsToday, 1);
  // Still idle: the next one is arranged after a fresh wait, never back to back.
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
  assert.equal(w.runs.length, 1);
});

test('if the user comes back just as the moment arrives, nothing runs', async () => {
  const w = world();
  w.enabled = true;
  await w.scheduler.tick();
  w.time += 40 * MINUTE;
  w.idle = 5;
  await w.fireDue();
  assert.equal(w.runs.length, 0);
  assert.equal(w.scheduler.status().state, 'waiting');
});

test('a session that has started is wound down when the user comes back', async () => {
  const w = world();
  w.enabled = true;
  let stopped = false;
  w.finish = async (job) => {
    for (let i = 0; i < 50 && !job.shouldStop(); i++) await new Promise((r) => setTimeout(r, 5));
    stopped = job.shouldStop();
  };
  await w.scheduler.tick();
  const running = w.fireFirst();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.scheduler.status().state, 'running');
  w.idle = 3; // the user is back, while the session is still going
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().stopping, true);
  await running;
  assert.equal(stopped, true);
  assert.equal(w.scheduler.status().lastOutcome.stoppedEarly, true);
  assert.equal(w.scheduler.status().state, 'waiting');
  // And no new session is arranged while the user is about.
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'waiting');
  assert.equal(w.timers.size, 0);
});

test('a session asked for by hand is not wound down when the computer is in use: whoever asked for it is sitting there', async () => {
  const w = world();
  w.idle = 1; // the keyboard was touched a second ago
  let stopped = null;
  w.finish = async (job) => {
    for (let i = 0; i < 20 && !job.shouldStop(); i++) await new Promise((r) => setTimeout(r, 5));
    stopped = job.shouldStop();
  };
  const running = w.scheduler.runNow('knitter');
  await new Promise((r) => setTimeout(r, 10));
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().stopping, false, 'the session is not being wound down');
  await running;
  assert.equal(stopped, false);
  assert.equal(w.scheduler.status().lastOutcome.stoppedEarly, false);
});

test('the effect check is held to twice a day by the same scheduler, under the names the scheduler reads, and keeps no active hours', async () => {
  const settings = probeSchedule(sanitizeSettings({ probe: { enabled: true }, background: { enabled: true, idleMinutes: 1, activeHours: { start: 9, end: 22 } } }).values);
  assert.equal(settings.background.dailySessionBudget, 2, "the day's limit, under the name the scheduler reads");
  assert.equal(settings.background.enabled, true, 'on when background mode and the check both are');
  assert.equal(probeSchedule(sanitizeSettings({ probe: { enabled: false }, background: { enabled: true } }).values).background.enabled, false, 'off when the check itself is switched off');
  assert.deepEqual([settings.background.minDelayMinutes, settings.background.maxDelayMinutes, settings.background.idleMinutes, settings.background.minSpacingMinutes], [20, 90, 1, 6 * 60], 'twenty to ninety minutes after idleness, and six hours after the last run began');
  // The active hours are for sessions. The check is a measurement, and runs whenever the computer is idle.
  assert.equal(settings.background.activeHours, null, 'the active hours are not carried over to the check');
  // (The limit was once written under another name, so the scheduler never saw it: the check ran as often as idle time allowed, five or six times a night, half an hour each.)
  const arranged = [];
  const schedulerFor = (runsToday, lastRunStartedAt) =>
    createScheduler({
      now: () => new Date(2026, 11, 10, 1, 4),
      log: () => {},
      random: () => 0.5,
      setTimer: (fn, ms) => (arranged.push(ms), arranged.length),
      clearTimer: () => {},
      settings: () => settings,
      idleSeconds: async () => 3600,
      sessionsToday: () => runsToday,
      lastRunStartedAt,
      choosePersona: () => 'probe',
      run: async () => ({ visits: [] }),
    });
  await schedulerFor(2).tick();
  assert.deepEqual(arranged, [], 'two runs today already: no third is arranged');
  await schedulerFor(1).tick();
  assert.equal(arranged.length, 1, 'one run today: the second is arranged, at one in the morning, outside the active hours');
  assert.ok(arranged[0] >= 20 * MINUTE && arranged[0] <= 90 * MINUTE, 'twenty to ninety minutes ahead');
  // (The day's two runs were landing an hour apart, both in the small hours: two readings of the same hour.)
  const midnight = new Date(2026, 11, 10, 0, 0).getTime();
  await schedulerFor(1, () => midnight).tick();
  assert.equal(arranged.length, 1, 'a run began an hour ago: the next is not arranged yet');
  await schedulerFor(1, () => null).tick();
  assert.equal(arranged.length, 2, 'nothing has run yet, as far as the scheduler is told: one is arranged');
  const spaced = createScheduler({ now: () => new Date(2026, 11, 10, 8, 0), log: () => {}, random: () => 0.5, setTimer: (fn, ms) => (arranged.push(ms), arranged.length), clearTimer: () => {}, settings: () => settings, idleSeconds: async () => 3600, sessionsToday: () => 1, lastRunStartedAt: () => midnight, choosePersona: () => 'probe', run: async () => ({ visits: [] }) });
  await spaced.tick();
  assert.equal(arranged.length, 3, 'eight hours after a run began, the next may be arranged again');
  // A run asked for by hand is not held back, and a session is never spaced.
  const w = world();
  w.enabled = true;
  const spacedSettings = () => ({ ...w.settings(), background: { ...w.settings().background, minSpacingMinutes: 6 * 60 } });
  const byHand = createScheduler({ ...w, settings: spacedSettings, now: () => new Date(2026, 11, 10, 2, 30), lastRunStartedAt: () => midnight });
  await byHand.tick();
  assert.equal(byHand.status().state, 'waiting', 'within the spacing nothing is arranged');
  await byHand.runNow();
  assert.equal(w.runs.length, 1, 'and by hand it runs all the same');
  assert.equal(sanitizeSettings({ background: { enabled: true } }).values.background.minSpacingMinutes, undefined, 'sessions have no spacing of their own');
  // The sessions on the same settings keep the hours.
  const before = arranged.length;
  const sessions = createScheduler({ now: () => new Date(2026, 11, 10, 1, 4), log: () => {}, setTimer: (fn, ms) => (arranged.push(ms), arranged.length), clearTimer: () => {}, settings: () => sanitizeSettings({ background: { enabled: true, idleMinutes: 1, activeHours: { start: 9, end: 22 } } }).values, idleSeconds: async () => 3600, run: async () => ({ visits: [] }) });
  await sessions.tick();
  assert.equal(arranged.length, before, 'no session is arranged at one in the morning');
});

test('only one session runs at a time', async () => {
  const w = world();
  w.enabled = true;
  let release;
  w.finish = () => new Promise((r) => (release = r));
  await w.scheduler.tick();
  const running = w.fireFirst();
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(w.scheduler.runNow(), /already running/);
  w.time += 60 * MINUTE;
  await w.scheduler.tick();
  await w.fireDue();
  assert.equal(w.runs.length, 1, 'a second session did not start');
  release();
  await running;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled', 'one is arranged once the first is over');
});

test('a session can be run by hand at any time, and it takes the place of an arranged one', async () => {
  const w = world();
  w.enabled = true;
  w.idle = 1; // the user is at the computer
  await w.scheduler.tick();
  assert.equal(w.timers.size, 0);
  await w.scheduler.runNow('knitter');
  assert.equal(w.runs.length, 1);
  assert.equal(w.runs[0].reason, 'manual');
  assert.equal(w.runs[0].personaId, 'knitter', 'the persona asked for');
  w.idle = 3600; // later, the computer is idle long enough
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
  await w.scheduler.runNow();
  assert.equal(w.timers.size, 0, 'the arranged session gave way');
  assert.equal(w.runs[1].reason, 'manual');
});

test('the daily budget stops sessions for the day, and only for that day', async () => {
  const w = world({ background: { dailySessionBudget: 2 } });
  w.enabled = true;
  await w.advance(3 * 3600 * 1000, 60000);
  assert.equal(w.runs.length, 2, 'the budget is two');
  assert.equal(w.scheduler.status().state, 'waiting');
  assert.equal(w.timers.size, 0);
  // Past midnight the count starts again.
  w.time = new Date(2026, 11, 9, 1, 0, 0).getTime();
  w.sessions = 0;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
});

test('a site that has had its share of visits today is left out of the session', async () => {
  const w = world({ background: { perHostDailyCap: 2 } });
  w.enabled = true;
  w.visits = { 'busy.example': 2, 'quiet.example': 1 };
  await w.scheduler.tick();
  await w.scheduler.fire();
  const allowed = w.runs[0].hostAllowed;
  assert.equal(allowed('busy.example'), false);
  assert.equal(allowed('quiet.example'), true);
  assert.equal(allowed('unvisited.example'), true);
});

test('active hours are respected, including a span that passes midnight', async () => {
  const w = world({ background: { activeHours: { start: 9, end: 8 } } });
  w.enabled = true;
  assert.equal(inActiveHours({ start: 9, end: 8 }, new Date(2026, 0, 1, 23, 30)), true);
  assert.equal(inActiveHours({ start: 9, end: 8 }, new Date(2026, 0, 1, 8, 30)), false);
  assert.equal(inActiveHours({ start: 9, end: 22 }, new Date(2026, 0, 1, 8, 59)), false);
  assert.equal(inActiveHours({ start: 9, end: 22 }, new Date(2026, 0, 1, 21, 59)), true);
  assert.equal(inActiveHours(null, new Date(2026, 0, 1, 4, 0)), true);
  // The clock starts at 14:00, which the span above allows.
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
  const night = world({ background: { activeHours: { start: 9, end: 22 } } });
  night.enabled = true;
  night.time = new Date(2026, 11, 8, 23, 0, 0).getTime();
  await night.scheduler.tick();
  assert.equal(night.scheduler.status().state, 'waiting', 'outside the hours');
  // An arranged session is dropped if the hours end before it is due.
  const evening = world({ background: { activeHours: { start: 9, end: 15 } } });
  evening.enabled = true;
  evening.time = new Date(2026, 11, 8, 14, 50, 0).getTime();
  await evening.scheduler.tick();
  assert.equal(evening.scheduler.status().state, 'scheduled');
  evening.time += 15 * MINUTE;
  await evening.scheduler.tick();
  assert.equal(evening.scheduler.status().state, 'waiting', 'dropped once the hours ended');
});

test('switching background mode off drops whatever was arranged', async () => {
  const w = world();
  w.enabled = true;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
  w.enabled = false;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'off');
  assert.equal(w.timers.size, 0);
  await w.advance(12 * 3600 * 1000, 5 * 60000);
  assert.equal(w.runs.length, 0);
});

test('a failed session is reported and does not stop the scheduler', async () => {
  const w = world();
  w.enabled = true;
  w.run = async () => {
    throw new Error('Emanate could not find Google Chrome or Microsoft Edge.');
  };
  await w.scheduler.tick();
  await w.scheduler.fire();
  assert.equal(w.scheduler.status().state, 'waiting');
  assert.match(w.scheduler.status().lastOutcome.note, /Chrome/);
  assert.equal(w.scheduler.status().lastOutcome.ok, false);
  assert.ok(w.log.some((line) => /the session failed/.test(line)));
});

test('with no persona switched on, the moment passes without a session', async () => {
  const w = world();
  w.enabled = true;
  w.choosePersona = () => null;
  await w.scheduler.tick();
  await w.scheduler.fire();
  assert.equal(w.runs.length, 0);
  assert.equal(w.scheduler.status().lastOutcome.note, 'no persona is switched on');
  assert.equal(w.scheduler.status().state, 'waiting');
});

test('the next persona is one that is on, and the one that has waited longest', () => {
  const personas = [{ id: 'a', on: true }, { id: 'b', on: true }, { id: 'c', on: false }, { id: 'd', on: true }];
  const last = { a: 300, b: 100, d: null };
  assert.equal(choosePersona({ personas, lastRunAt: (id) => last[id], random: () => 0.4 }), 'd', 'never run comes first');
  last.d = 500;
  assert.equal(choosePersona({ personas, lastRunAt: (id) => last[id], random: () => 0.4 }), 'b', 'then the one that waited longest');
  assert.equal(choosePersona({ personas: [{ id: 'c', on: false }], random: () => 0.4 }), null);
  assert.equal(choosePersona({ personas: [], random: () => 0.4 }), null);
});

// An activity log that grows one line at a time, the way the app writes it.
function activityLog(t) {
  const file = path.join(tmpDir(t), 'activity.jsonl');
  const ran = (personaId, at) => fs.appendFileSync(file, `${JSON.stringify({ type: 'session', day: '2026-12-09', personaId, persona: personaId, startedAt: at, endedAt: at, visits: [{ url: 'https://a.test/', ok: true, hops: [] }] })}\n`);
  return { file, ran };
}

test('when each persona last ran is the latest line for each, as a time, whatever order the lines are in', (t) => {
  const { file, ran } = activityLog(t);
  ran('a', '2026-12-09T10:20:00.000Z');
  ran('a', '2026-12-09T09:00:00.000Z'); // an older session, written after a newer one
  ran('b', '2026-12-09T10:10:00.000Z');
  const at = lastRunAt(file);
  assert.equal(at('a'), Date.parse('2026-12-09T10:20:00.000Z'));
  assert.equal(typeof at('a'), 'number', 'a time, not the text it was written as');
  assert.equal(at('b'), Date.parse('2026-12-09T10:10:00.000Z'));
  assert.equal(at('never-ran'), null);
});

test('the shared chooser reads who ran last afresh at every choice, so the turn moves on', (t) => {
  const { file, ran } = activityLog(t);
  const list = () => [{ id: 'a', name: 'A', enabled: true }, { id: 'b', name: 'B', enabled: true }, { id: 'off', name: 'Off', enabled: false }];
  const choose = personaChooser({ list, activityFile: file });
  ran('a', '2026-12-09T10:00:00.000Z');
  assert.equal(choose(), 'b', 'one that never ran goes first');
  ran('b', '2026-12-09T10:10:00.000Z');
  assert.equal(choose(), 'a', 'then the one that has waited longest');
  // a runs again. All night the window went on answering "a" from here.
  ran('a', '2026-12-09T10:20:00.000Z');
  assert.equal(choose(), 'b', 'a ran a moment ago, so it is b\'s turn');
  ran('off', '2026-12-09T09:00:00.000Z');
  assert.equal(choose(), 'b', 'whoever is switched off is never chosen, however long ago it ran');
  // A persona with no page left that it may read today is left out.
  assert.equal(personaChooser({ list, activityFile: file, roomFor: (id) => id !== 'b' })(), 'a');
  // If that is every one of them, the one that has waited longest is chosen all the same: its session says why it read nothing.
  assert.equal(personaChooser({ list, activityFile: file, roomFor: () => false })(), 'b');
  assert.equal(personaChooser({ list: () => [{ id: 'off', enabled: false }], activityFile: path.join(path.dirname(file), 'not-there.json') })(), null, 'nobody switched on');
});

test('the background defaults are cautious', () => {
  const bg = sanitizeSettings({}).values.background;
  assert.equal(bg.enabled, false);
  assert.equal(bg.idleMinutes, 2);
  assert.equal(bg.dailySessionBudget, 24);
  assert.equal(bg.perHostDailyCap, 3);
  assert.equal(bg.activeHours, null);
});

test('while something else is using the browser, nothing is arranged or run', async () => {
  let busy = true;
  const w = world({ deps: { busy: () => busy } });
  w.enabled = true;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'waiting', 'idle, but something else is on: nothing is arranged');
  assert.equal(w.timers.size, 0);
  await assert.rejects(w.scheduler.runNow(), /something else is already running/);
  busy = false;
  await w.scheduler.tick();
  assert.equal(w.scheduler.status().state, 'scheduled');
  busy = true; // something else started just before the arranged moment
  await w.fireFirst();
  assert.equal(w.runs.length, 0, 'the arranged session gave way');
  assert.equal(w.scheduler.status().state, 'waiting');
  assert.equal(w.scheduler.busy(), false, 'and this scheduler is not what is busy');
  busy = false;
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  w.run = async (opts) => {
    w.runs.push(opts);
    await hold;
    return { ok: true };
  };
  const running = w.scheduler.runNow();
  assert.equal(w.scheduler.busy(), true, 'busy while its own session runs');
  release();
  await running;
  assert.equal(w.scheduler.busy(), false);
  assert.equal(w.runs.length, 1);
});
