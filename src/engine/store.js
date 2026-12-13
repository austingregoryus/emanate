'use strict';
// Where Emanate keeps its own files, and the only ways it reads or writes
// them. Nothing here points at, or looks inside, the user's own browser
// profile: every persona lives in a profile folder Emanate created itself,
// under Emanate's data folder.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_DIR_NAME = 'Emanate';

// EMANATE_DATA_DIR wins when set (a throwaway folder for tests and manual
// runs); otherwise the per-OS application-data folder, the same one Electron
// resolves for the app. The desktop shell passes its own path in explicitly.
function resolveDataDir(env = process.env) {
  if (env.EMANATE_DATA_DIR) return path.resolve(env.EMANATE_DATA_DIR);
  if (process.platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), APP_DIR_NAME);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', APP_DIR_NAME);
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'emanate');
}

// Every file Emanate uses, by role, all derived from one root so that nothing
// can end up somewhere else by accident.
function layout(dataDir) {
  return {
    dataDir,
    settings: path.join(dataDir, 'settings.json'),
    personaState: path.join(dataDir, 'personas.json'),
    fresh: path.join(dataDir, 'fresh-searches.json'),
    activity: path.join(dataDir, 'activity.jsonl'),
    profiles: path.join(dataDir, 'profiles'),
    reports: path.join(dataDir, 'reports'),
    probe: path.join(dataDir, 'probe'),
  };
}

// A missing or unreadable file reads as `fallback`; nothing here throws on
// one, so a half-written file from a power cut cannot stop the app starting.
function readJson(file, fallback = null) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// Written to a sibling file first and renamed into place, so a reader only
// ever sees the old complete file or the new complete file.
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
  fs.renameSync(tmp, file);
}

// The activity log is append-only: each line is one finished session.
function appendLine(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`);
}

function readLines(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return text.split('\n').filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null; // a torn last line from a crash is skipped, not fatal
    }
  }).filter(Boolean);
}

// The calendar day in the machine's own time zone, as 'YYYY-MM-DD'.
function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

module.exports = { resolveDataDir, layout, readJson, writeJson, appendLine, readLines, localDay };
