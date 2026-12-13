'use strict';
// How long the keyboard and mouse have been quiet, for when Emanate runs from
// the command line. (The app window asks Electron, which is cheaper.) Windows
// answers this through GetLastInputInfo; a small PowerShell call reads it. Each
// call takes a moment, so it is polled slowly.

const { execFile } = require('node:child_process');

// Both values come from the same counter, so their difference is right even
// after the counter has wrapped round.
const SCRIPT = `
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

const idlePattern = /^[ \t]*(\d+)[ \t]*$/m;

// Returns a function that resolves to seconds of quiet, or null when Windows
// did not answer.
function createIdleProbe({ run = execFile, timeout = 15000 } = {}) {
  return () =>
    new Promise((resolve) => {
      run('powershell', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { timeout, windowsHide: true }, (err, stdout) => {
        const found = idlePattern.exec(String(stdout || ''));
        if (err || !found) resolve(null);
        else resolve(Number(found[1]) >= 0 ? Math.floor(Number(found[1]) / 1000) : null);
      });
    });
}

module.exports = { createIdleProbe };
