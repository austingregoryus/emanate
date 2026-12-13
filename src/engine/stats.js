'use strict';
// The activity log: one line per finished session, appended and never
// edited, plus the summaries the window and the scheduler read back from it.
// It records sites and counts only; nothing about the user is in here.

const fs = require('node:fs');
const { readLines, appendLine, localDay } = require('./store');
const { siteKey } = require('./trackers');

function recordSession(file, report) {
  appendLine(file, { type: 'session', day: localDay(new Date(report.endedAt)), ...report });
}

function sessions(file) {
  return readLines(file).filter((entry) => entry && entry.type === 'session' && Array.isArray(entry.visits));
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return siteKey(url);
  }
}

function sessionsOn(file, day) {
  return sessions(file).filter((s) => s.day === day).length;
}

// When each persona last finished a session: a function from id to a time in
// milliseconds, or null for one that never ran. The window and the command
// line both choose the next persona through it (see personaChooser in
// scheduler.js), and read it again at every choice, because the window stays
// open for days.
function lastRunAt(file) {
  const at = new Map();
  for (const s of sessions(file)) {
    const ended = Date.parse(s.endedAt) || 0;
    if (!at.has(s.personaId) || at.get(s.personaId) < ended) at.set(s.personaId, ended);
  }
  return (id) => (at.has(id) ? at.get(id) : null);
}

// How many times a host was landed on in one day (the deeper pages a session
// follows on the same site are part of that one visit).
function visitsToHostOn(file, day, host) {
  const wanted = String(host).toLowerCase();
  return sessions(file).filter((s) => s.day === day).reduce((n, s) => n + s.visits.filter((v) => hostOf(v.url) === wanted).length, 0);
}

function addDays(day, n) {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localDay(d);
}

// What the window shows: per-day totals for the last `days` days, a per-persona
// table, and the streak of days with at least one session.
function summarize(file, { today = localDay(), days = 7 } = {}) {
  const all = sessions(file);
  const perDay = {};
  const perPersona = {};
  const trackerSeen = new Map(); // service key -> who it is, and on how many pages it was seen
  const companies = new Set();
  let lastSessionAt = 0;
  for (let i = days - 1; i >= 0; i--) perDay[addDays(today, -i)] = { sessions: 0, pages: 0, skipped: 0, viaSearch: 0, trackersConnected: 0, trackersBlocked: 0, services: 0 };
  for (const s of all) {
    lastSessionAt = lastSessionAt > s.endedAt ? lastSessionAt : s.endedAt;
    const row = (perPersona[s.personaId] = perPersona[s.personaId] || { personaId: s.personaId, name: s.persona, sessions: 0, pages: 0, skipped: 0, viaSearch: 0, trackersConnected: 0, trackersBlocked: 0 });
    const pages = s.visits.filter((v) => v.ok).reduce((n, v) => n + 1 + v.hops.length, 0);
    const viaSearch = s.visits.filter((v) => v.via === 'search').length;
    const connected = s.visits.reduce((n, v) => n + ((v.trackers && v.trackers.connected) || []).length, 0);
    const blocked = s.visits.reduce((n, v) => n + ((v.trackers && v.trackers.blocked) || []).length, 0);
    row.sessions++;
    row.pages += pages;
    row.skipped += s.visits.filter((v) => !v.ok).length;
    row.viaSearch += viaSearch;
    row.trackersConnected += connected;
    row.trackersBlocked += blocked;
    const day = perDay[s.day];
    if (day) {
      day.sessions++;
      day.pages += pages;
      day.skipped += s.visits.filter((v) => !v.ok).length;
      day.viaSearch += viaSearch;
      day.trackersConnected += connected;
      day.trackersBlocked += blocked;
    }
    const seenToday = new Set();
    for (const v of s.visits) {
      for (const t of (v.trackers && v.trackers.connected) || []) {
        const entry = trackerSeen.get(t.key) || { key: t.key, company: t.company || 'Unknown', category: t.category || 'unknown', visits: 0 };
        entry.visits++;
        trackerSeen.set(t.key, entry);
        companies.add(entry.company);
        seenToday.add(t.key);
      }
    }
  }
  // Distinct services per day, counted from every session of that day.
  {
    const perDayServices = new Map();
    for (const s of all) {
      if (!perDay[s.day]) continue;
      const set = perDayServices.get(s.day) || new Set();
      for (const v of s.visits) for (const t of (v.trackers && v.trackers.connected) || []) set.add(t.key);
      perDayServices.set(s.day, set);
    }
    for (const [day, set] of perDayServices) perDay[day].services = set.size;
  }
  let streak = 0;
  for (let back = perDay[today] && perDay[today].sessions ? 0 : -1; ; back--) {
    const day = perDay[addDays(today, back)];
    if (day && day.sessions > 0) streak++;
    else break;
  }
  return {
    today,
    days: Object.entries(perDay).map(([day, v]) => ({ day, ...v })),
    personas: Object.values(perPersona).sort((a, b) => b.sessions - a.sessions),
    topTrackers: [...trackerSeen.values()].sort((a, b) => b.visits - a.visits).slice(0, 12),
    totals: {
      sessions: all.length,
      pages: Object.values(perPersona).reduce((n, p) => n + p.pages, 0),
      viaSearch: Object.values(perPersona).reduce((n, p) => n + p.viaSearch, 0),
      services: trackerSeen.size,
      companies: companies.size,
      trackersConnected: Object.values(perPersona).reduce((n, p) => n + p.trackersConnected, 0),
      trackersBlocked: Object.values(perPersona).reduce((n, p) => n + p.trackersBlocked, 0),
      streak,
      lastSessionAt: lastSessionAt || null,
    },
  };
}

module.exports = { recordSession, sessions, sessionsOn, lastRunAt, visitsToHostOn, summarize };
