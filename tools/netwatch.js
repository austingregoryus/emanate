'use strict';
// Watches what a set of processes connect to, from outside them, on Linux.
// Standard-user safe (no administrator rights needed): everything is read
// from what the kernel lists about this user's own processes under /proc.
// Every TCP connection and UDP endpoint owned by a watched process is printed
// the first time it is seen, in the form tools/netwatch.ps1 prints it on
// Windows.
//
// Which processes are watched: any whose command line contains --match, and
// every child of those (a browser does its networking from a child process).
//
// Usage: node tools/netwatch.js --match emanate-self-audit-abc123 [--seconds 120] [--interval-ms 200] [--resolve-every-ms 1000]

const fs = require('node:fs');

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null; // gone already, or not this user's
  }
};

// Every process, with the facts the kernel's table keeps about it: who
// started it, when it started, what it was asked to run, and which program
// it is.
function processes() {
  const rows = new Map();
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = read(`/proc/${entry}/stat`);
    if (!stat) continue;
    const after = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // the program's name can hold spaces, so the fields are counted from its end
    let image = '?';
    try {
      image = fs.readlinkSync(`/proc/${entry}/exe`).split('/').pop();
    } catch {
      /* not this user's */
    }
    rows.set(Number(entry), { pid: Number(entry), parent: Number(after[1]), started: Number(after[19]), command: (read(`/proc/${entry}/cmdline`) || '').split('\0').join(' '), image });
  }
  return rows;
}

// A process and everything it started, children of children included. A
// parent's number can be reused by an unrelated process once the parent is
// gone, so a child only counts if it started no earlier than its parent.
function familyOf(rootPid) {
  const table = processes();
  const family = new Map();
  const add = (pid) => {
    const row = table.get(pid);
    if (!row || family.has(pid)) return;
    family.set(pid, row);
    for (const other of table.values()) if (other.parent === pid && other.started >= row.started) add(other.pid);
  };
  add(rootPid);
  return family;
}

// What the processes in `watched` (a Map of pid -> row) have open right now:
// TCP connections and UDP endpoints, one row each.
function socketsOf(watched) {
  const ownerOf = new Map(); // socket inode -> pid
  for (const pid of watched.keys()) {
    let fds = [];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue; // gone already
    }
    for (const fd of fds) {
      const link = (() => {
        try {
          return fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
        } catch {
          return '';
        }
      })();
      const inode = (link.match(/^socket:\[(\d+)\]$/) || [])[1];
      if (inode) ownerOf.set(inode, pid);
    }
  }
  if (!ownerOf.size) return [];
  const rows = [];
  for (const [file, transport] of [['tcp', 'TCP'], ['tcp6', 'TCP'], ['udp', 'UDP'], ['udp6', 'UDP']]) {
    for (const line of (read(`/proc/net/${file}`) || '').split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/);
      const pid = ownerOf.get(parts[9]);
      if (!pid) continue;
      rows.push({ pid, transport, state: parts[3], local: parts[1], remote: parts[2] });
    }
  }
  return rows;
}

// The kernel writes IPv4 as four bytes and IPv6 as four-byte words, each
// backwards; ports are hexadecimal.
function endPoint(text) {
  const [address, port] = text.split(':');
  const bytes = Buffer.from(address, 'hex');
  if (bytes.length === 4) return { address: [...bytes].reverse().join('.'), port: parseInt(port, 16) };
  const groups = [];
  for (let at = 0; at < 16; at += 4) groups.push([bytes[at + 3], bytes[at + 2], bytes[at + 1], bytes[at]].map((b) => b.toString(16).padStart(2, '0')).join(''));
  if (groups.slice(0, 5).every((g) => g === '0000') && groups[5] === 'ffff') return { address: `::ffff:${[...Buffer.from(groups[6] + groups[7], 'hex')].join('.')}`, port: parseInt(port, 16) };
  let zeros = { at: -1, length: 0 }; // the longest run of empty groups, written as "::"
  for (let i = 0; i < 8; ) {
    if (groups[i] !== '0000') {
      i++;
      continue;
    }
    let end = i;
    while (end < 8 && groups[end] === '0000') end++;
    if (end - i > zeros.length) zeros = { at: i, length: end - i };
    i = end;
  }
  const short = (g) => g.replace(/^0+/, '') || '0';
  if (zeros.length < 2) return { address: groups.map(short).join(':'), port: parseInt(port, 16) };
  return { address: `${groups.slice(0, zeros.at).map(short).join(':')}::${groups.slice(zeros.at + zeros.length).map(short).join(':')}`, port: parseInt(port, 16) };
}

const STATES = { '01': 'Established', '02': 'SynSent', '03': 'SynRecv', '04': 'FinWait1', '05': 'FinWait2', '06': 'TimeWait', '07': 'Close', '08': 'CloseWait', '09': 'LastAck', '0A': 'Listen', '0C': 'Closing' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Watches for `seconds`, resolving who is watched every `resolveEvery`
// milliseconds and reading the kernel's tables about every `interval`
// milliseconds. Prints each connection the first time it is seen, then one
// closing line with how it went. Resolves when the time is up.
async function watch({ match, seconds = 120, interval = 200, resolveEvery = 1000, out = (line) => fs.writeSync(1, `${line}\n`) }) {
  const started = Date.now();
  const seen = new Set();
  let watched = new Map(); // pid -> row
  let lastResolve = -Infinity;
  let lastPoll = 0;
  let longestGap = 0;
  let polls = 0;
  while (Date.now() - started < seconds * 1000) {
    const now = Date.now() - started;
    if (now - lastResolve >= resolveEvery) {
      watched = new Map();
      for (const row of processes().values()) if (row.command.includes(match)) for (const [pid, member] of familyOf(row.pid)) watched.set(pid, member);
      lastResolve = now;
    }
    // The longest gap between reads of the kernel's tables: a socket shorter than this could have been missed.
    longestGap = Math.max(longestGap, now - lastPoll);
    lastPoll = now;
    for (const socket of socketsOf(watched)) {
      const local = endPoint(socket.local);
      const remote = socket.transport === 'TCP' ? endPoint(socket.remote) : null;
      const state = socket.transport === 'TCP' ? STATES[String(socket.state).toUpperCase()] || socket.state : 'endpoint';
      const key = `${socket.pid}|${socket.transport}|${socket.local}|${socket.remote}|${state}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const image = (watched.get(socket.pid) || {}).image || '?';
      out(`${now}|${image}|pid ${socket.pid}|${socket.transport}|${state}|local ${local.address}:${local.port}|remote ${remote ? `${remote.address}:${remote.port}` : '-'}`);
    }
    polls++;
    await sleep(interval);
  }
  out(`DONE|polls ${polls}|maxGapMs ${longestGap}|watched ${watched.size}`);
}

module.exports = { processes, familyOf, socketsOf, endPoint, watch };

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const match = option('--match', '');
  if (!match) {
    console.error('Usage: node tools/netwatch.js --match <text in the command line of the processes to watch> [--seconds 120] [--interval-ms 200] [--resolve-every-ms 1000]');
    process.exit(2);
  }
  if (process.platform !== 'linux') {
    console.error('This watch reads the Linux process table. On Windows, use tools/netwatch.ps1.');
    process.exit(2);
  }
  watch({ match, seconds: Number(option('--seconds', 120)), interval: Number(option('--interval-ms', 200)), resolveEvery: Number(option('--resolve-every-ms', 1000)) }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
