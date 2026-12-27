// ORBIT 4.0 desktop agent — pairing + poll/execute/complete loop.
//
// Usage:
//   node dist/index.js pair  --server https://… --code 123456 [--name laptop]
//   node dist/index.js run                        (poll loop; config from ~/.orbit/device.json)
//   node dist/index.js voice status|mute|unmute|test [secs]|say <text>|submit <wav>
//
// Zero runtime dependencies: Node built-ins + global fetch only.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { executeAction, type ExecContext } from "./executor.js";
import { runOpencode } from "./opencode.js";
import {
  VoiceSubsystem,
  createNodeVoiceDeps,
  summarizeTaskResult,
  uploadWithRetry,
  uploadUtterance,
  newUtteranceId,
  type VoiceOptions,
} from "./voice.js";

interface DeviceConfig {
  server: string;
  device_id: string;
  token: string;
  root: string;
  apps: Record<string, string>;
  scripts: Record<string, { cmd: string; args: string[] }>;
  channels?: Record<string, string>;
  agent?: { bin?: string; timeout_s?: number };
  /** Phase 6 voice: omitted = enabled with defaults; `enabled: false` opts out. */
  voice?: { enabled?: boolean; hotkey?: string; max_seconds?: number };
}

const CONFIG_DIR = path.join(os.homedir(), ".orbit");
const CONFIG_PATH = path.join(CONFIG_DIR, "device.json");

// Voice artifacts (Phase 6): scripts ship next to dist/, runtime files live
// under ~/.orbit. Recordings are transient — deleted after each upload.
const VOICE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "voice");
const VOICE_OUT_DIR = path.join(CONFIG_DIR, "voice");
const VOICE_MUTE_PATH = path.join(CONFIG_DIR, "voice.muted");
const VOICE_STATE_PATH = path.join(CONFIG_DIR, "voice-state.json");
const VOICE_MAX_SECONDS = 20;
const VOICE_HOTKEY = "Ctrl+Alt+R"; // Ctrl+Alt+Space is held by PowerToys on this machine

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function loadConfig(): DeviceConfig {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error(`Not paired yet. Run:\n  node dist/index.js pair --server <url> --code <code>`);
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as DeviceConfig;
  // Restrict perms on POSIX; best-effort on Windows.
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch { /* windows */ }
  return cfg;
}

async function pair(): Promise<void> {
  const server = arg("server");
  const code = arg("code");
  const name = arg("name", os.hostname().slice(0, 32));
  if (!server || !code) {
    console.error("Usage: pair --server <url> --code <6-digit> [--name <label>]");
    process.exit(1);
  }
  const res = await fetch(`${server.replace(/\/$/, "")}/device/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name, platform: `${os.platform()}-${os.arch()}` }),
  });
  const data = (await res.json()) as { ok: boolean; error?: string; device_id?: string; token?: string };
  if (!data.ok || !data.token || !data.device_id) {
    console.error(`Pairing failed: ${data.error ?? res.status}`);
    process.exit(1);
  }
  const root = path.join(os.homedir(), "OrbitWorkspace");
  fs.mkdirSync(root, { recursive: true });
  const cfg: DeviceConfig = {
    server: server.replace(/\/$/, ""),
    device_id: data.device_id,
    token: data.token, // shown once by the server; stored here (0600) as bearer
    root,
    // Allowlist — add/remove apps here. Keys are what the model may request.
    apps: {
      notepad: "notepad.exe",
      explorer: "explorer.exe",
      calculator: "calc.exe",
    },
    // Pre-registered scripts — the model can only reference these ids.
    scripts: {
      "git-status": { cmd: "git", args: ["status", "--short"] },
      "disk-usage": { cmd: "powershell.exe", args: ["-NoProfile", "-Command", "Get-PSDrive -PSProvider FileSystem | Select-Object Name,Free,Used | Format-Table -AutoSize | Out-String"] },
    },
    channels: {},
    // Coding-agent adapter (Phase 3): `opencode` from PATH, hard30-min cap.
    agent: { bin: "opencode", timeout_s: 1800 },
  };
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch { /* windows */ }
  console.log(`Paired as ${data.device_id}. Config: ${CONFIG_PATH}`);
  console.log(`Workspace root: ${root}`);
  console.log(`Start the agent with: node dist/index.js run`);
}

async function complete(cfg: DeviceConfig, taskId: string, result: unknown): Promise<void> {
  const res = await fetch(`${cfg.server}/device/complete`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify({ task_id: taskId, result }),
  });
  const data = (await res.json()) as { status?: string; detail?: string };
  console.log(`[complete] ${taskId} → ${data.status ?? res.status} (${data.detail ?? ""})`);
}

/** Build voice options from config; `null` when the device opted out. */
function voiceOptions(cfg: DeviceConfig): VoiceOptions | null {
  if (cfg.voice?.enabled === false) return null;
  return {
    server: cfg.server,
    token: cfg.token,
    pttPath: path.join(VOICE_DIR, "ptt.ps1"),
    ttsPath: path.join(VOICE_DIR, "tts.ps1"),
    outDir: VOICE_OUT_DIR,
    mutePath: VOICE_MUTE_PATH,
    statePath: VOICE_STATE_PATH,
    hotkey: cfg.voice?.hotkey ?? VOICE_HOTKEY,
    maxSeconds: cfg.voice?.max_seconds ?? VOICE_MAX_SECONDS,
  };
}

async function runLoop(): Promise<void> {
  const cfg = loadConfig();
  const ctx: ExecContext = {
    root: cfg.root,
    apps: new Map(Object.entries(cfg.apps)),
    scripts: new Map(Object.entries(cfg.scripts)),
    channels: new Map(Object.entries(cfg.channels ?? {})),
    agent: (opts) => runOpencode({ ...opts, bin: cfg.agent?.bin ?? "opencode" }),
    agentTimeoutMs: (cfg.agent?.timeout_s ?? 1800) * 1000,
  };

  // Voice (Phase 6): best-effort subsystem in this process. Every method
  // swallows its own failures — a dead mic or TTS must never stop polling.
  const vOpts = voiceOptions(cfg);
  const voice = vOpts ? new VoiceSubsystem(vOpts, createNodeVoiceDeps(vOpts, (m) => console.log(m))) : null;
  voice?.start();
  process.on("SIGINT", () => {
    voice?.stop();
    process.exit(0);
  });

  console.log(`Agent ${cfg.device_id} → ${cfg.server} (root: ${cfg.root})`);
  let backoffMs = 2_000;
  while (true) {
    try {
      const res = await fetch(`${cfg.server}/device/poll`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 401) {
        console.error("Token rejected — re-pair (this device may have been revoked).");
        process.exit(1);
      }
      const data = (await res.json()) as {
        ok: boolean;
        estop?: boolean;
        tasks?: Array<{ id: string; action: string; params: Record<string, unknown> }>;
      };
      if (!data.ok) throw new Error("poll not ok");
      voice?.setEstop(!!data.estop);
      if (data.estop) {
        console.log("[estop] Emergency stop active — idling, not claiming.");
        await sleep(5_000);
        continue;
      }
      for (const task of data.tasks ?? []) {
        console.log(`[task] ${task.id} ${task.action} ${JSON.stringify(task.params).slice(0, 120)}`);
        // Heartbeat while executing: long runs (agent tasks) must not look
        // like a dead claim to stale-claim recovery.
        const hb = setInterval(() => {
          void fetch(`${cfg.server}/device/heartbeat`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${cfg.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ task_id: task.id }),
            signal: AbortSignal.timeout(5_000),
          }).catch(() => {});
        }, 30_000);
        try {
          const result = await executeAction(task.action, task.params, ctx);
          console.log(`[task] ${task.id} → ${result.ok ? "ok" : `failed: ${result.error}`}`);
          await complete(cfg, task.id, result);
          // Speak the verified result — but only for tasks this voice turn
          // created (notifyTaskResult ignores anything else).
          voice?.notifyTaskResult(task.id, summarizeTaskResult(task.action, result));
        } finally {
          clearInterval(hb);
        }
      }
      backoffMs = 2_000;
      await sleep(data.tasks?.length ? 500 : 4_000);
    } catch (e) {
      console.error(`[poll error] ${e instanceof Error ? e.message : String(e)} — retry in ${backoffMs}ms`);
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30_000);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------- voice CLI (Phase 6) ----------

/** Run a PowerShell helper with inherited stdio; resolves with its exit code. */
function runPs(script: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const exe = process.env.SystemRoot
      ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
      : "powershell.exe";
    const child = spawn(
      exe,
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
      { stdio: "inherit", windowsHide: false },
    );
    child.on("error", (e) => {
      console.error(`powershell failed: ${e.message}`);
      resolve(1);
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function voiceCli(): Promise<void> {
  const sub = process.argv[3];
  const muted = fs.existsSync(VOICE_MUTE_PATH);
  switch (sub) {
    case "status": {
      let state: unknown = null;
      try {
        state = JSON.parse(fs.readFileSync(VOICE_STATE_PATH, "utf8"));
      } catch { /* no state yet */ }
      console.log(JSON.stringify({ muted, state_path: VOICE_STATE_PATH, state }, null, 2));
      return;
    }
    case "mute": {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(VOICE_MUTE_PATH, new Date().toISOString());
      console.log("muted — push-to-talk presses are ignored (voice unmute to restore)");
      return;
    }
    case "unmute": {
      fs.rmSync(VOICE_MUTE_PATH, { force: true });
      console.log("unmuted");
      return;
    }
    case "test": {
      const secs = Number(process.argv[4] ?? 3);
      if (!Number.isFinite(secs) || secs <= 0) {
        console.error("Usage: voice test [seconds]");
        process.exit(1);
      }
      const code = await runPs(path.join(VOICE_DIR, "ptt.ps1"), [
        "-Mode", "test", "-TestSeconds", String(secs), "-OutDir", VOICE_OUT_DIR, "-MuteFile", VOICE_MUTE_PATH,
      ]);
      process.exit(code);
      return;
    }
    case "say": {
      const text = process.argv.slice(4).join(" ").trim();
      if (!text) {
        console.error("Usage: voice say <text>");
        process.exit(1);
      }
      const code = await runPs(path.join(VOICE_DIR, "tts.ps1"), [
        "-TextBase64", Buffer.from(text, "utf8").toString("base64"),
      ]);
      process.exit(code);
      return;
    }
    case "submit": {
      const wav = process.argv[4];
      if (!wav) {
        console.error("Usage: voice submit <wav>  (standalone upload; speaks the reply)");
        process.exit(1);
      }
      const cfg = loadConfig();
      const outcome = await uploadWithRetry(() =>
        uploadUtterance({
          server: cfg.server,
          token: cfg.token,
          wavPath: path.resolve(wav),
          utteranceId: newUtteranceId(),
          secs: null,
        }),
      );
      console.log(JSON.stringify(outcome, null, 2));
      // Speak what the server said — the same path the running agent uses.
      const spoken =
        outcome.kind === "reply"
          ? outcome.reply
          : outcome.kind === "failed"
            ? outcome.reply
            : "";
      if (spoken.trim()) {
        await runPs(path.join(VOICE_DIR, "tts.ps1"), [
          "-TextBase64",
          Buffer.from(spoken, "utf8").toString("base64"),
        ]);
      }
      process.exit(outcome.kind === "reply" || outcome.kind === "silent" ? 0 : 1);
      return;
    }
    default:
      console.log("Usage: voice <status|mute|unmute|test [secs]|say <text>|submit <wav>>");
      process.exit(sub ? 1 : 0);
  }
}

const cmd = process.argv[2];
if (cmd === "pair") {
  await pair();
} else if (cmd === "run") {
  await runLoop();
} else if (cmd === "voice") {
  await voiceCli();
} else {
  console.log("Usage: index.js <pair|run|voice> [--server url] [--code nnnnnn] [--name label]");
  process.exit(cmd ? 1 : 0);
}
