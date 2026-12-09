# ORBIT 4.0 Phase 6 — text-to-speech via Windows SAPI (built-in, offline, $0).
# Text arrives base64-encoded so arbitrary content can never break quoting.
# Exit 0 on success; non-zero with a message on stderr otherwise.
param(
    [Parameter(Mandatory = $true)][string]$TextBase64,
    [string]$Voice = ""
)
$ErrorActionPreference = "Stop"
try {
    $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64))
    if ([string]::IsNullOrWhiteSpace($text)) { exit 0 }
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
