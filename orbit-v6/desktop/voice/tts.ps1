# ORBIT 4.0 - text-to-speech.
#   1. Piper (local neural TTS, installed by install-piper.ps1) - first choice
#   2. Windows SAPI (built-in) - always-present fallback, $0, offline
# Text arrives base64-encoded so arbitrary content can never break quoting.
# stdout: "ENGINE <piper|sapi>" diagnostics (the agent logs it)
# stderr: "TTS_FAILED ..." + exit 1 only when the chosen engine fails.
param(
    [Parameter(Mandatory = $true)][string]$TextBase64,
    [string]$Voice = "",
    [ValidateSet("auto", "piper", "sapi")][string]$Engine = "auto"
)
$ErrorActionPreference = "Stop"
try {
    $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64))
    if ([string]::IsNullOrWhiteSpace($text)) { exit 0 }

    # Devanagari (Hindi replies): no Piper voice here speaks it and espeak
    # would mangle it - go straight to SAPI, exactly as earlier releases did.
    $nonLatin = $text -match "[\u0900-\u097F]"

    if ($Engine -ne "sapi" -and -not $nonLatin) {
        $dir = if ($env:ORBIT_PIPER_DIR) { $env:ORBIT_PIPER_DIR } else { Join-Path $env:LOCALAPPDATA "Orbit\piper" }
        $piper = Join-Path $dir "piper\piper.exe"
        $model = Join-Path $dir "en_US-lessac-medium.onnx"
        if ((Test-Path $piper) -and (Test-Path $model)) {
            $wav = Join-Path $env:TEMP ("orbit-tts-" + [Guid]::NewGuid().ToString("N") + ".wav")
            try {
                # One line in, one WAV out; stdin keeps arbitrary text off argv.
                $oneLine = ($text -replace "\s+", " ").Trim()
                $ErrorActionPreference = "Continue"   # piper logs to stderr
                $oneLine | & $piper --model $model --output_file $wav 2>&1 | Out-Null
                $code = $LASTEXITCODE
                $ErrorActionPreference = "Stop"
                # Near-empty WAV = nothing audible (unphonemizable text) ->
                # failure, so auto mode falls back to SAPI instead of silence.
                $len = if (Test-Path $wav) { (Get-Item $wav).Length } else { 0 }
                if ($code -eq 0 -and $len -ge 4096) {
                    Write-Output "ENGINE piper"
                    $player = New-Object System.Media.SoundPlayer $wav
                    $player.PlaySync()
                    exit 0
                }
                if ($Engine -eq "piper") { throw "piper synthesis failed (exit=$code wav=$len bytes)" }
            } finally {
                Remove-Item $wav -Force -ErrorAction SilentlyContinue # temp audio never lingers
            }
        } elseif ($Engine -eq "piper") {
            throw "piper not installed - run voice\install-piper.ps1"
        }
    } elseif ($Engine -eq "piper") {
        throw "piper cannot speak this text (non-Latin script)"
    }

    Write-Output "ENGINE sapi"
    Add-Type -AssemblyName System.Speech
    $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
    if ($Voice -ne "") { try { $s.SelectVoice($Voice) } catch { } }  # fall back to default
    $s.Speak($text)
    $s.Dispose()
    exit 0
} catch {
    [Console]::Error.WriteLine("TTS_FAILED " + $_.Exception.Message.Replace("`n", " "))
    exit 1
}
