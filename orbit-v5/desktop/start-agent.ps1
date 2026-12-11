# ORBIT 4.0 desktop agent — start (and register auto-start).
# Usage:
#   .\start-agent.ps1            # start now + register logon task
#   .\start-agent.ps1 -NoTask    # start now only (no auto-start registration)
#   .\start-agent.ps1 -Stop      # stop the running agent
param(
    [switch]$NoTask,
    [switch]$Stop
)

$ErrorActionPreference = "Stop"
$agentDir = $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "node not found on PATH" }

if ($Stop) {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
        Where-Object { $_.CommandLine -like "*dist/index.js run*" }
    foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force }
    Write-Output "stopped $(@($procs).Count) agent process(es)"
    exit 0
}

# Kill any previous instance (single agent per machine). The command line is
# relative ("node dist/index.js run"), so match on that exact suffix.
$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -like "*dist/index.js run*" }
foreach ($p in $existing) { Stop-Process -Id $p.ProcessId -Force }
if (@($existing).Count -gt 0) { Write-Output "stopped $(@($existing).Count) stale agent process(es)" }

$out = Join-Path $env:TEMP "orbit-agent.log"
$err = Join-Path $env:TEMP "orbit-agent.err"
Start-Process -FilePath $node -ArgumentList "dist/index.js", "run" -WorkingDirectory $agentDir `
    -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
Write-Output "agent started (log: $out)"

if (-not $NoTask) {
    # Auto-start at logon: survives reboots without any cloud-side change.
    $action = New-ScheduledTaskAction -Execute $node -Argument "dist/index.js run" -WorkingDirectory $agentDir
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 3650)
    Register-ScheduledTask -TaskName "ORBIT-Desktop-Agent" -Action $action -Trigger $trigger `
        -Settings $settings -Force | Out-Null
    Write-Output "auto-start task 'ORBIT-Desktop-Agent' registered (remove with: Unregister-ScheduledTask -TaskName 'ORBIT-Desktop-Agent')"
}
