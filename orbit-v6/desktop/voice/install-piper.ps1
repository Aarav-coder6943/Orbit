# ORBIT 4.0 - installs local Piper TTS (binary + one voice) for tts.ps1.
# Idempotent: existing files are kept unless -Force. Nothing lands in the
# repository - everything lives in %LOCALAPPDATA%\Orbit\piper (~90 MB).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-piper.ps1
#
# Sources:
#   piper 2023.11.14-2   github.com/rhasspy/piper (MIT, standalone Windows
#                        build - no Python required; repo is archived but the
#                        binary is stable)
#   en_US-lessac-medium  huggingface.co/rhasspy/piper-voices (voice model -
#                        see its model card for licensing; personal use)
param(
    [string]$Dest = (Join-Path $env:LOCALAPPDATA "Orbit\piper"),
    [switch]$Force
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = "SilentlyContinue" # no per-percent UI spam

$zipUrl = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip"
$voiceBase = "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium"
$voiceName = "en_US-lessac-medium"

New-Item -ItemType Directory -Force -Path $Dest | Out-Null

function Get-File([string]$Url, [string]$Out) {
    if ((Test-Path $Out) -and -not $Force) {
        Write-Output "have  $Out"
        return
    }
    Write-Output "get   $Url"
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Out
}

# 1. Binary (zip root is a single piper/ folder: piper.exe + DLLs + espeak data)
Get-File $zipUrl (Join-Path $Dest "piper_windows_amd64.zip")

# 2. Voice model + config - the .json must sit beside the .onnx
Get-File "$voiceBase/$voiceName.onnx" (Join-Path $Dest "$voiceName.onnx")
Get-File "$voiceBase/$voiceName.onnx.json" (Join-Path $Dest "$voiceName.onnx.json")

# 3. Extract
$piperExe = Join-Path $Dest "piper\piper.exe"
if ((Test-Path $piperExe) -and -not $Force) {
    Write-Output "have  $piperExe"
} else {
    Expand-Archive -Path (Join-Path $Dest "piper_windows_amd64.zip") -DestinationPath $Dest -Force
    Write-Output "unzip $piperExe"
}

# 4. Smoke test: synthesize one word to a temp file, no playback
$smoke = Join-Path $Dest "smoke.wav"
$ErrorActionPreference = "Continue"          # piper logs to stderr
"test" | & $piperExe --model (Join-Path $Dest "$voiceName.onnx") --output_file $smoke 2>&1 | Out-Null
$code = $LASTEXITCODE
$ErrorActionPreference = "Stop"
$len = if (Test-Path $smoke) { (Get-Item $smoke).Length } else { 0 }
Remove-Item $smoke -Force -ErrorAction SilentlyContinue
if ($code -ne 0 -or $len -lt 4096) {
    throw "piper smoke test failed (exit=$code wav=$len bytes)"
}
Write-Output "OK    piper smoke test ($len bytes) - tts.ps1 will use Piper automatically"
