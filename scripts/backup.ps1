# ORBIT backup: commit the store to git, then mirror it to OneDrive (cloud-synced).
# Runs daily via Scheduled Task (see docs/plan.md). Safe to run manually.
$ErrorActionPreference = "Stop"

$orbitRoot = "C:\Users\Aarav Arora\Desktop\AI_Experiments\Orbit"
$oneDriveBackup = Join-Path $env:USERPROFILE "OneDrive\ORBIT-backup"
$logFile = Join-Path $orbitRoot "scripts\backup.log"

function Log($msg) {
    $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg
    Add-Content -Path $logFile -Value $line
}

try {
    # 1. Git commit (version history, rollback capability)
    #    NOTE: this runs whenever the script runs (incl. the daily 21:00
    #    task), so finish release commits BEFORE it - an "auto-backup"
    #    commit can pre-empt half-done work (recover: git reset --soft <tag>).
    Set-Location $orbitRoot
    # The pre-commit hook runs gitleaks, which winget installs into the
    # WinGet Links dir - present in interactive shells but NOT in the
    # registry PATH a scheduled task inherits. Add it, or every scheduled
    # commit is silently rejected by the hook (and must not log success).
    $wingetLinks = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links"
    if (Test-Path $wingetLinks) { $env:PATH = "$wingetLinks;$env:PATH" }
    git add -A
    if ($LASTEXITCODE -ne 0) {
        Log "git: add FAILED (exit $LASTEXITCODE)"
    } else {
        $pending = git status --porcelain
        if ($pending) {
            git commit -m "auto-backup $(Get-Date -Format 'yyyy-MM-dd HH:mm')" | Out-Null
            if ($LASTEXITCODE -eq 0) {
                Log "git: committed changes"
            } else {
                Log "git: COMMIT FAILED (exit $LASTEXITCODE) - see pre-commit hook output"
            }
        } else {
            Log "git: nothing to commit"
        }
    }

    # 2. Mirror the store to OneDrive (off-machine backup via cloud sync)
    New-Item -ItemType Directory -Force -Path $oneDriveBackup | Out-Null
    robocopy (Join-Path $orbitRoot "orbit") (Join-Path $oneDriveBackup "orbit") /MIR /R:1 /W:1 /NFL /NDL /NJH | Out-Null
    if ($LASTEXITCODE -lt 8) {
        Log "onedrive: mirror ok (code $LASTEXITCODE)"
    } else {
        throw "robocopy failed with code $LASTEXITCODE"
    }

    # 3. Dump the live D1 store (the serverless bot's database) to JSON.
    #    wrangler must be reachable; it lives in bot/node_modules.
    #    ORBIT 6.0 (Stage 10): +3 tables (interest_profile, interest_events,
    #    discoveries — migrations 0017/0018). Those three do not exist on
    #    REMOTE D1 until the v6 migrations are applied (deployment approval
    #    pending), so each export is now best-effort: a missing table is
    #    logged and the remaining tables still export.
    $botDir = Join-Path $orbitRoot "bot"
    $tables = @("records", "messages", "interests", "meta", "counters",
                "schedules", "schedule_exceptions", "operating_modes", "cron_runs",
                "memory", "decisions", "plans", "plan_items",
                "milestones", "followups", "voice_notes",
                "devices", "tasks", "approvals", "audit_log",
                "monitors", "watch_runs", "automation_runs", "device_voice",
                "interest_profile", "interest_events", "discoveries")
    $d1Dir = Join-Path $oneDriveBackup "d1"
    New-Item -ItemType Directory -Force -Path $d1Dir | Out-Null
    foreach ($t in $tables) {
        $out = Join-Path $d1Dir "$t.json"
        Push-Location $botDir
        try {
            npx wrangler d1 execute orbit --remote --json --command "SELECT * FROM $t" 2>$null |
                Out-File -FilePath $out -Encoding utf8
            if ($LASTEXITCODE -ne 0) { throw "wrangler exit $LASTEXITCODE" }
            Log "d1: exported $t"
        } catch {
            # Best-effort per table: one missing/unreachable table must not
            # abort the remaining exports (failure stays visible in the log).
            Log "d1: export $t FAILED: $_"
        } finally {
            Pop-Location
        }
    }
} catch {
    Log "FAILED: $_"
    exit 1
}
