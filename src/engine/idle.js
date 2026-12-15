'use strict';
// How long the keyboard and mouse have been quiet, for when Emanate runs from
// the command line. (The app window asks Electron, which is cheaper.) Each
// system is asked its own way, with a small command that prints a number of
// milliseconds. A command that fails, or prints nothing usable, counts as no
// answer. Each call takes a moment, so it is polled slowly.

const { execFile } = require('node:child_process');

// Windows answers through GetLastInputInfo. Both values come from the same
// counter, so their difference is right even after the counter has wrapped
// round. Nothing is printed when the question itself failed.
const WINDOWS = `
Add-Type -Namespace Emanate -Name Input -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint GetTickCount();
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
'@
$i = New-Object Emanate.Input+LASTINPUTINFO
$i.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($i)
if ([Emanate.Input]::GetLastInputInfo([ref]$i)) {
  $idle = [long][Emanate.Input]::GetTickCount() - [long]$i.dwTime
  if ($idle -lt 0) { $idle += 4294967296 }
  $idle
} else { -1 }
`;

// The command to ask, how its answer is found, and how many of the answer's
// units make a millisecond. Linux has no single way to ask, so its ways are
// tried in turn: the desktop portal (which works on both of its display
// systems and is what the desktops themselves answer through), the X11
// utility xprintidle where it is installed, and GNOME's own monitor.
const ASK = {
  win32: [{ command: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS], pattern: /^[ \t]*(\d+)[ \t]*$/m, perMillisecond: 1 }],
  darwin: [{ command: 'ioreg', args: ['-c', 'IOHIDSystem'], pattern: /"HIDIdleTime"\s*=\s*(\d+)/, perMillisecond: 1e6 }],
  linux: [
    { command: 'gdbus', args: ['call', '--session', '--dest', 'org.freedesktop.portal.Desktop', '--object-path', '/org/freedesktop/portal/desktop', '--method', 'org.freedesktop.portal.Inhibit.GetSessionIdleTime'], pattern: /\(uint32\s+(\d+)/, perMillisecond: 1 },
    { command: 'xprintidle', args: [], pattern: /^[ \t]*(\d+)[ \t]*$/m, perMillisecond: 1 },
    { command: 'gdbus', args: ['call', '--session', '--dest', 'org.gnome.Mutter.IdleMonitor', '--object-path', '/org/gnome/Mutter/IdleMonitor/Core', '--method', 'org.gnome.Mutter.IdleMonitor.GetIdletime'], pattern: /\(uint32\s+(\d+)/, perMillisecond: 1 },
  ],
};

// Returns a function that resolves to seconds of quiet, or null when the
// system did not answer.
function createIdleProbe({ run = execFile, timeout = 15000, platform = process.platform } = {}) {
  const ways = ASK[platform] || [];
  let answered = 0; // the way that answered last time is asked first from then on
  return () =>
    new Promise((resolve) => {
      if (!ways.length) {
        resolve(null);
        return;
      }
      const order = ways.slice(answered).concat(ways.slice(0, answered));
      const ask = (n) => {
        const way = order[n];
        if (!way) {
          resolve(null);
          return;
        }
        run(way.command, way.args, { timeout, windowsHide: true }, (err, stdout) => {
          const found = err ? null : way.pattern.exec(String(stdout || ''));
          if (!found) {
            ask(n + 1);
            return;
          }
          answered = ways.indexOf(way);
          resolve(Math.floor(Number(found[1]) / way.perMillisecond / 1000));
        });
      };
      ask(0);
    });
}

module.exports = { createIdleProbe };
