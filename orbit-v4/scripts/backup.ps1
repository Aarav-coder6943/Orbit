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
    Set-Location $orbitRoot
    git add -A
    $pending = git status --porcelain
    if ($pending) {
        git commit -m "auto-backup $(Get-Date -Format 'yyyy-MM-dd HH:mm')" | Out-Null
        Log "git: committed changes"
    } else {
        Log "git: nothing to commit"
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
    $botDir = Join-Path $orbitRoot "bot"
    $tables = @("records", "messages", "interests", "meta", "counters",
                "schedules", "schedule_exceptions", "operating_modes", "cron_runs",
                "memory", "decisions", "plans", "plan_items",
                "milestones", "followups", "voice_notes",
                "devices", "tasks", "approvals", "audit_log",
                "monitors", "watch_runs", "automation_runs", "device_voice")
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
        } finally {
            Pop-Location
        }
    }
} catch {
    Log "FAILED: $_"
    exit 1
}
