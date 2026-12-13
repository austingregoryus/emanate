# Watches what a set of processes connect to, from outside them. Standard-user
# safe (no administrator rights needed). Every TCP connection and UDP endpoint
# owned by a watched process is printed the first time it is seen.
#
# Which processes are watched: any whose command line matches -CommandLineMatch,
# and every child of those (a browser does its networking from a child process).
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools/netwatch.ps1 -CommandLineMatch emanate-self-audit-abc123 -Seconds 120
param([string]$CommandLineMatch = '', [int]$Seconds = 120, [int]$IntervalMs = 200, [int]$ResolveEveryMs = 1000)
$ErrorActionPreference = 'SilentlyContinue'
$sw = [Diagnostics.Stopwatch]::StartNew()
$seen = @{}
$ids = @{}
$names = @{}
$lastResolve = -99999
$polls = 0
$lastPoll = 0
$maxGap = 0

function Resolve-Ids {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='Emanate.exe' OR Name='electron.exe' OR Name='chrome.exe' OR Name='msedge.exe'")
  $roots = @($all | Where-Object { $_.CommandLine -match $CommandLineMatch } | ForEach-Object { [int]$_.ProcessId })
  $set = @{}
  foreach ($p in $roots) { $set[$p] = 1 }
  # Children, and children of children.
  for ($i = 0; $i -lt 4; $i++) {
    foreach ($p in $all) {
      $parent = [int]$p.ParentProcessId
      if ($set.ContainsKey($parent) -and -not $set.ContainsKey([int]$p.ProcessId)) {
        # A parent id can be reused by an unrelated process after the parent is gone;
        # only a child started no later than its parent counts.
        $parentProc = $all | Where-Object { $_.ProcessId -eq $parent } | Select-Object -First 1
        if ($parentProc -and $p.CreationDate -ge $parentProc.CreationDate) { $set[[int]$p.ProcessId] = 1 }
      }
    }
  }
  foreach ($p in $all) {
    $id = [int]$p.ProcessId
    if ($set.ContainsKey($id)) {
      $ids[$id] = 1
      if (-not $names.ContainsKey($id)) { $names[$id] = $p.Name }
    }
  }
}

function Get-Name([int]$procId) {
  if (-not $names.ContainsKey($procId)) { $n = (Get-Process -Id $procId | Select-Object -First 1).ProcessName; $names[$procId] = $(if ($n) { "$n.exe" } else { '?' }) }
  return $names[$procId]
}

while ($sw.Elapsed.TotalSeconds -lt $Seconds) {
  $gap = $sw.Elapsed.TotalMilliseconds - $lastResolve
  if ($gap -ge $ResolveEveryMs) {
    Resolve-Ids
    $lastResolve = $sw.Elapsed.TotalMilliseconds
  }
  # Longest gap between connection-table reads: a socket shorter than this could have been missed.
  $since = $sw.Elapsed.TotalMilliseconds - $lastPoll
  if ($since -gt $maxGap) { $maxGap = [math]::Round($since) }
  $lastPoll = $sw.Elapsed.TotalMilliseconds
  if ($ids.Count -gt 0) {
    foreach ($c in (Get-NetTCPConnection)) {
      $owner = [int]$c.OwningProcess
      if ($ids.ContainsKey($owner)) {
        $k = "TCP|$($c.State)|$($c.LocalAddress)|$($c.LocalPort)|$($c.RemoteAddress)|$($c.RemotePort)"
        if (-not $seen.ContainsKey($k)) {
          $seen[$k] = 1
          [Console]::Out.WriteLine(('{0}|{1}|pid {2}|TCP|{3}|local {4}:{5}|remote {6}:{7}' -f [math]::Round($sw.Elapsed.TotalMilliseconds), (Get-Name $owner), $owner, $c.State, $c.LocalAddress, $c.LocalPort, $c.RemoteAddress, $c.RemotePort))
        }
      }
    }
    foreach ($u in (Get-NetUDPEndpoint)) {
      $owner = [int]$u.OwningProcess
      if ($ids.ContainsKey($owner)) {
        $k = "UDP|$($u.LocalAddress)|$($u.LocalPort)"
        if (-not $seen.ContainsKey($k)) {
          $seen[$k] = 1
          [Console]::Out.WriteLine(('{0}|{1}|pid {2}|UDP|endpoint|local {3}:{4}|remote -' -f [math]::Round($sw.Elapsed.TotalMilliseconds), (Get-Name $owner), $owner, $u.LocalAddress, $u.LocalPort))
        }
      }
    }
    [Console]::Out.Flush()
  }
  $polls++
  Start-Sleep -Milliseconds $IntervalMs
}
[Console]::Out.WriteLine("DONE|polls $polls|maxGapMs $maxGap|watched $($ids.Count)")
