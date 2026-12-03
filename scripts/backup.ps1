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
} catch {
    Log "FAILED: $_"
    exit 1
}
