# ORBIT 4.0 Phase 6 — push-to-talk listener (zero dependencies).
#
# Records from the default microphone via winmm waveIn (P/Invoke) while the
# Ctrl+Alt+Space combo is held, then writes a WAV and reports it on stdout.
# The Node agent owns the policy (upload, mute flag location, TTS); this
# script only captures and speaks a tiny line protocol on stdout:
#
#   READY hotkey=Ctrl+Alt+Space max=<n>s     listener is armed
#   AUDIO <abs path> secs=<n>                one utterance captured
#   MUTED                                    press ignored (mute flag present)
#   ERROR <message>                          capture/hotkey failure
#
# Stop conditions: key release (min 0.5 s), MaxSeconds reached, mute mid-record.
# Buffers are single-pass (never requeued): re-adding a completed WAVEHDR fails
# with WAVERR_STILLPLAYING and struct write-backs clobber driver-owned fields.
param(
    [int]$MaxSeconds = 20,
    [string]$OutDir = "$env:TEMP\orbit-voice",
    [string]$MuteFile = "",
    [ValidateSet("listen", "test")][string]$Mode = "listen",
    [int]$TestSeconds = 3,
    # Global push-to-talk combo. Ctrl+Alt+Space is left as a configurable
    # option rather than the default: on this machine PowerToys already owns
    # it (RegisterHotKey fails), and grabbing a combo another tool uses would
    # silently break that tool. Ctrl+Alt+R = "record" and is free.
    [string]$Hotkey = "Ctrl+Alt+R"
)

# "Ctrl+Alt+R" / "Ctrl+Shift+F12" → @{ mods; vk } for RegisterHotKey.
function ConvertTo-Hotkey([string]$hk) {
    $mods = 0
    $key = $null
    foreach ($p in ($hk -split '\+' | ForEach-Object { $_.Trim() })) {
        switch -Regex ($p) {
            '^(ctrl|control)$' { $mods = $mods -bor 0x0002; continue }
            '^alt$'            { $mods = $mods -bor 0x0001; continue }
            '^shift$'          { $mods = $mods -bor 0x0004; continue }
            '^(win|super)$'    { $mods = $mods -bor 0x0008; continue }
            default            { $key = $p }
        }
    }
    if ([string]::IsNullOrEmpty($key)) { throw "hotkey must include a key (e.g. Ctrl+Alt+R): $hk" }
    $vk = 0
    if ($key -match '^[a-zA-Z]$')       { $vk = [int][char]::ToUpper($key[0]) }
    elseif ($key -match '^[0-9]$')      { $vk = [int][char]$key[0] }
    elseif ($key -match '^f([0-9]{1,2})$') { $n = [int]$Matches[1]; if ($n -ge 1 -and $n -le 24) { $vk = 0x6F + $n } }
    if ($vk -eq 0) { throw "unknown key '$key' in hotkey: $hk" }
    return @{ mods = [uint32]$mods; vk = [uint32]$vk }
}

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class OrbRec {
    [StructLayout(LayoutKind.Sequential)]
    public struct WAVEFORMATEX {
        public ushort wFormatTag; public ushort nChannels; public uint nSamplesPerSec;
        public uint nAvgBytesPerSec; public ushort nBlockAlign; public ushort wBitsPerSample;
        public ushort cbSize;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct WAVEHDR {
        public IntPtr lpData; public uint dwBufferLength; public uint dwBytesRecorded;
        public IntPtr dwUser; public uint dwFlags; public uint dwLoops;
        public IntPtr lpNext; public uint reserved;
    }

    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, uint uDeviceId, ref WAVEFORMATEX pwfx, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, ref WAVEHDR pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, ref WAVEHDR pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, ref WAVEHDR pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);

    static IntPtr hWave;
    static WAVEHDR[] hdrs;
    static GCHandle[] pins;
    static byte[][] bufs;
    static MemoryStream ms;
    static object lck = new object();
    static int rate;

    // Records up to `seconds` from the default mic. stopFlag (optional) ends
    // recording early; the in-flight buffer is allowed to finish (grace) so the
    // tail of the utterance is never cut. Returns "OK rate=… bytes=… secs=…".
    public static string Record(int seconds, string path, Func<bool> stopFlag) {
        int[] rates = { 16000, 44100, 48000, 22050 };
        int useRate = 0; IntPtr handle = IntPtr.Zero; int openRes = -1;
        var fx = new WAVEFORMATEX();
        fx.wFormatTag = 1; fx.nChannels = 1; fx.wBitsPerSample = 16;
        foreach (var r in rates) {
            fx.nSamplesPerSec = (uint)r;
            fx.nBlockAlign = (ushort)(fx.nChannels * fx.wBitsPerSample / 8);
            fx.nAvgBytesPerSec = fx.nSamplesPerSec * fx.nBlockAlign;
            fx.cbSize = 0;
            openRes = waveInOpen(out handle, 0xFFFFFFFF, ref fx, IntPtr.Zero, IntPtr.Zero, 0);
            if (openRes == 0) { useRate = r; break; }
        }
        if (openRes != 0) return "ERROR waveInOpen failed: " + openRes;
        hWave = handle; rate = useRate;
        int bufMs = 100;
        int bufBytes = rate * 2 * bufMs / 1000;
        int n = seconds * 1000 / bufMs + 4;
        hdrs = new WAVEHDR[n]; bufs = new byte[n][]; pins = new GCHandle[n];
        int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
        for (int i = 0; i < n; i++) {
            bufs[i] = new byte[bufBytes];
            pins[i] = GCHandle.Alloc(bufs[i], GCHandleType.Pinned);
            hdrs[i] = new WAVEHDR();
            hdrs[i].lpData = pins[i].AddrOfPinnedObject();
            hdrs[i].dwBufferLength = (uint)bufBytes;
            waveInPrepareHeader(hWave, ref hdrs[i], (uint)hdrSize);
            waveInAddBuffer(hWave, ref hdrs[i], (uint)hdrSize);
        }
        ms = new MemoryStream();
        waveInStart(hWave);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        int next = 0;
        bool stopping = false;
        double stopAt = 0;
        double grace = bufMs / 1000.0 + 0.06;
        while (next < n) {
            if (!stopping && sw.Elapsed.TotalSeconds >= seconds) { stopping = true; stopAt = sw.Elapsed.TotalSeconds; }
            if (!stopping && stopFlag != null && stopFlag()) { stopping = true; stopAt = sw.Elapsed.TotalSeconds; }
            if (stopping && sw.Elapsed.TotalSeconds >= stopAt + grace) break;
            Thread.Sleep(20);
            while (next < n && (hdrs[next].dwFlags & 0x1) != 0 && hdrs[next].dwBytesRecorded > 0) {
                lock (lck) { if (ms != null) ms.Write(bufs[next], 0, (int)hdrs[next].dwBytesRecorded); }
                next++;
            }
        }
        waveInReset(hWave);
        Thread.Sleep(150);
        while (next < n && (hdrs[next].dwFlags & 0x1) != 0 && hdrs[next].dwBytesRecorded > 0) {
            lock (lck) { if (ms != null) ms.Write(bufs[next], 0, (int)hdrs[next].dwBytesRecorded); }
            next++;
        }
        for (int i = 0; i < n; i++) {
            waveInUnprepareHeader(hWave, ref hdrs[i], (uint)hdrSize);
            if (pins[i].IsAllocated) pins[i].Free();
        }
        waveInClose(hWave); hWave = IntPtr.Zero;
        byte[] data;
        lock (lck) { data = ms.ToArray(); ms = null; }
        double secs = (double)data.Length / ((uint)rate * 2);
        if (data.Length < 1600) return "ERROR recording too short (" + data.Length + " bytes)";
        using (var f = File.Create(path))
        using (var w = new BinaryWriter(f)) {
            uint byteRate = (uint)rate * 2;
            w.Write(new char[]{'R','I','F','F'}); w.Write((uint)(36 + data.Length));
            w.Write(new char[]{'W','A','V','E'});
            w.Write(new char[]{'f','m','t',' '}); w.Write((uint)16);
            w.Write((ushort)1); w.Write((ushort)1); w.Write((uint)rate);
            w.Write(byteRate); w.Write((ushort)2); w.Write((ushort)16);
            w.Write(new char[]{'d','a','t','a'}); w.Write((uint)data.Length);
            w.Write(data);
        }
        return "OK rate=" + rate + " bytes=" + data.Length + " secs=" + Math.Round(secs, 2);
    }
}

public static class OrbListen {
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern bool PeekMessage(out MSG m, IntPtr hWnd, uint min, uint max, uint remove);

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int x; public int y; }

    const uint WM_HOTKEY = 0x0312;
    const uint MOD_NOREPEAT = 0x4000;
    const uint PM_REMOVE = 0x0001;
    const int HOTKEY_ID = 0x4F52; // "OR"

    public static void Run(int maxSeconds, string outDir, string muteFile, uint mods, uint vk, string label) {
        if (!RegisterHotKey(IntPtr.Zero, HOTKEY_ID, mods | MOD_NOREPEAT, vk)) {
            Console.WriteLine("ERROR RegisterHotKey failed (" + label + " already taken?)");
            return;
        }
        Directory.CreateDirectory(outDir);
        Console.WriteLine("READY hotkey=" + label + " max=" + maxSeconds + "s");
        try {
            while (true) {
                MSG m;
                bool haveMsg = false;
                while (PeekMessage(out m, IntPtr.Zero, 0, 0, PM_REMOVE)) {
                    haveMsg = true;
                    if (m.message == WM_HOTKEY && m.wParam.ToInt32() == HOTKEY_ID) { HandlePress(maxSeconds, outDir, muteFile, vk); }
                }
                if (!haveMsg) Thread.Sleep(15);
            }
        } finally {
            UnregisterHotKey(IntPtr.Zero, HOTKEY_ID);
        }
    }

    static void HandlePress(int maxSeconds, string outDir, string muteFile, uint vk) {
        if (muteFile.Length > 0 && File.Exists(muteFile)) { Console.WriteLine("MUTED"); return; }
        string path = Path.Combine(outDir, "utt-" + Guid.NewGuid().ToString("N") + ".wav");
        var sw = System.Diagnostics.Stopwatch.StartNew();
        string res;
        try {
            res = OrbRec.Record(maxSeconds, path, () => {
                bool released = (GetAsyncKeyState((int)vk) & 0x8000) == 0;
                if (muteFile.Length > 0 && File.Exists(muteFile)) return true;   // muted mid-record
                return released && sw.Elapsed.TotalSeconds >= 0.5;              // min utterance 0.5s
            });
        } catch (Exception e) {
            Console.WriteLine("ERROR " + e.Message.Replace('\n', ' '));
            return;
        }
        if (res.StartsWith("OK")) Console.WriteLine("AUDIO " + path + " " + res);
        else Console.WriteLine("ERROR " + res);
        // Swallow re-presses made while recording (must release first).
        MSG m;
        while (PeekMessage(out m, IntPtr.Zero, 0, 0, PM_REMOVE)) { /* drop */ }
    }
}
"@

if ($Mode -eq "test") {
    $dir = $OutDir
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $path = Join-Path $dir ("utt-test-" + [Guid]::NewGuid().ToString("N") + ".wav")
    $res = [OrbRec]::Record($TestSeconds, $path, $null)
    if ($res.StartsWith("OK")) { Write-Output ("AUDIO " + $path + " " + $res) }
    else { Write-Output ("ERROR " + $res) }
} else {
    try {
        $hk = ConvertTo-Hotkey $Hotkey
        [OrbListen]::Run($MaxSeconds, $OutDir, $MuteFile, $hk.mods, $hk.vk, $Hotkey)
    } catch {
        Write-Output ("ERROR " + $_.Exception.Message.Replace("`n", " "))
        exit 1
    }
}
