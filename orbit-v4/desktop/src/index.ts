// ORBIT 4.0 desktop agent — pairing + poll/execute/complete loop.
//
// Usage:
//   node dist/index.js pair  --server https://… --code 123456 [--name laptop]
//   node dist/index.js run                        (poll loop; config from ~/.orbit/device.json)
//
// Zero runtime dependencies: Node built-ins + global fetch only.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeAction, type ExecContext } from "./executor.js";
import { runOpencode } from "./opencode.js";

interface DeviceConfig {
  server: string;
  device_id: string;
  token: string;
  root: string;
  apps: Record<string, string>;
  scripts: Record<string, { cmd: string; args: string[] }>;
  channels?: Record<string, string>;
  agent?: { bin?: string; timeout_s?: number };
}

const CONFIG_DIR = path.join(os.homedir(), ".orbit");
const CONFIG_PATH = path.join(CONFIG_DIR, "device.json");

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

const cmd = process.argv[2];
if (cmd === "pair") {
  await pair();
} else if (cmd === "run") {
  await runLoop();
} else {
  console.log("Usage: index.js <pair|run> [--server url] [--code nnnnnn] [--name label]");
  process.exit(cmd ? 1 : 0);
}
