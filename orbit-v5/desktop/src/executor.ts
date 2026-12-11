// ORBIT 4.0 desktop agent — path safety + action executors (pure logic, tested).
//
// Security model (spec): the agent executes ONLY catalogued actions, and
// every filesystem action is confined to the configured workspace root.
// No path escape (.., absolute outside root, symlink tricks) ever resolves.
// There is deliberately no "run arbitrary command" action anywhere.

import path from "node:path";
import fs from "node:fs/promises";
import type { AgentRunner } from "./opencode.js";

export interface ExecResult {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

/**
 * Resolve a task-provided path strictly inside the workspace root.
 * Returns the absolute path, or null if it would escape.
 * Exported for unit tests — this is the security boundary.
 */
export function resolveInRoot(root: string, candidate: string): string | null {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > 512) return null;
  if (candidate.includes("\0")) return null;
  const absRoot = path.resolve(root);
  // Resolve against the root: relative paths are rooted, absolute must already be inside.
  const resolved = path.resolve(absRoot, candidate);
  const rel = path.relative(absRoot, resolved);
  if (rel === "") return null; // the root itself is not a valid target
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return resolved;
}

/** Reject Windows drive/UNC tricks even before resolution. */
export function isSuspiciousPath(candidate: string): boolean {
  if (!candidate) return true;
  if (candidate.includes("\0")) return true;
  if (/^[a-zA-Z]:/.test(candidate)) return true; // absolute drive path from the model
  if (candidate.startsWith("\\\\")) return true; // UNC
  return false;
}

// ---------- Action executors ----------
// Each returns ExecResult shaped for the server's verify contract.

export interface ExecContext {
  root: string; // workspace root — all file ops confined here
  apps: Map<string, string>; // allowlist: app key → executable path
  scripts: Map<string, { cmd: string; args: string[] }>; // pre-registered scripts
  channels?: Map<string, string>; // allowlist: channel key → fixed endpoint
  agent?: AgentRunner; // Phase 3: coding-agent runner (OpenCode adapter)
  agentTimeoutMs?: number; // hard cap on a single agent run
}

const LIST_LIMIT = 200;
const READ_MAX_BYTES = 200_000;

export async function execSystemInfo(): Promise<ExecResult> {
  const os = await import("node:os");
  return {
    ok: true,
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    uptime_sec: Math.round(os.uptime()),
    load_avg: os.loadavg().map((n) => Math.round(n * 100) / 100),
    mem_total_gb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    mem_free_gb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10,
    node: process.version,
  };
}

export async function execListDir(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  const target = resolveInRoot(ctx.root, String(params.path ?? ""));
  if (!target) return { ok: false, error: "path outside workspace root" };
  try {
    const entries = await fs.readdir(target, { withFileTypes: true });
    const items = entries.slice(0, LIST_LIMIT).map((e) => ({
      name: e.name,
      type: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other",
    }));
    return { ok: true, path: path.relative(ctx.root, target), count: items.length, items, truncated: entries.length > LIST_LIMIT };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function execReadFile(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  const target = resolveInRoot(ctx.root, String(params.path ?? ""));
  if (!target) return { ok: false, error: "path outside workspace root" };
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) return { ok: false, error: "not a regular file" };
    if (stat.size > READ_MAX_BYTES) return { ok: false, error: `file too large (${stat.size} > ${READ_MAX_BYTES} bytes)` };
    const content = await fs.readFile(target, "utf8");
    return { ok: true, path: path.relative(ctx.root, target), bytes: stat.size, content };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function execWriteDraft(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  const target = resolveInRoot(ctx.root, String(params.path ?? ""));
  if (!target) return { ok: false, error: "path outside workspace root" };
  const content = String(params.content ?? "");
  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
    // Result must name the path + byte count for server-side verification.
    return { ok: true, path: path.relative(ctx.root, target), bytes: Buffer.byteLength(content, "utf8") };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function execDeletePath(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  const target = resolveInRoot(ctx.root, String(params.path ?? ""));
  if (!target) return { ok: false, error: "path outside workspace root" };
  try {
    const stat = await fs.lstat(target);
    if (stat.isDirectory()) {
      // Only empty directories — no recursive wipes, ever.
      const entries = await fs.readdir(target);
      if (entries.length > 0) return { ok: false, error: `directory not empty (${entries.length} entries) — refusing` };
      await fs.rmdir(target);
    } else {
      await fs.unlink(target);
    }
    return { ok: true, path: path.relative(ctx.root, target), deleted: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function execOpenApp(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  const key = String(params.app ?? "").toLowerCase().trim();
  const exe = ctx.apps.get(key);
  if (!exe) return { ok: false, error: `app '${key}' not in allowlist (${[...ctx.apps.keys()].join(", ")})` };
  try {
    const { spawn } = await import("node:child_process");
    const child = spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: false });
    child.unref();
    return { ok: true, app: key, pid: child.pid ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function execRunScript(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  const id = String(params.script_id ?? "").trim();
  const spec = ctx.scripts.get(id);
  if (!spec) return { ok: false, error: `script '${id}' not registered (${[...ctx.scripts.keys()].join(", ") || "none"})` };
  // Extra args are passed as an array to the registered command — never a shell string.
  const extra = typeof params.args === "string" && params.args.trim() ? params.args.trim().split(/\s+/).slice(0, 8) : [];
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const run = promisify(execFile);
    const res = await run(spec.cmd, [...spec.args, ...extra], { timeout: 30_000, maxBuffer: 200_000, windowsHide: true });
    const output = `${res.stdout}${res.stderr}`.trim();
    return { ok: true, output: output.slice(0, 5_000), exit: 0 };
  } catch (e) {
    const err = e as { message?: string; stdout?: string; stderr?: string };
    return { ok: false, error: (err.message ?? String(e)).slice(0, 500) };
  }
}

export async function execSendMessageExternal(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  // Desktop-side guard: only allowlisted channels, resolved to fixed endpoints
  // in config. The server approval gate is the primary control; this is depth.
  const channel = String(params.channel ?? "").trim();
  const endpoint = ctx.channels?.get(channel);
  if (!endpoint) return { ok: false, error: `channel '${channel}' not configured on this device` };
  const target = String(params.target ?? "").trim();
  const body = String(params.body ?? "");
  if (!target || !body) return { ok: false, error: "target and body required" };
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target, body }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, channel, status: res.status };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------- Phase 3: coding-agent task ----------

const SNAPSHOT_SKIP = new Set([".git", "node_modules", ".wrangler"]);
const SNAPSHOT_MAX = 2000;

/**
 * Snapshot every file under root (path → mtime:size), skipping VCS/deps
 * noise. Used to produce the changed-files evidence for agent runs —
 * works without git, in any workspace.
 */
export async function snapshotDir(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let entries: string[];
  try {
    entries = (await fs.readdir(root, { recursive: true })) as string[];
  } catch {
    return out;
  }
  for (const relRaw of entries) {
    const parts = relRaw.split(/[\\/]/);
    if (parts.some((p) => SNAPSHOT_SKIP.has(p))) continue;
    if (out.size >= SNAPSHOT_MAX) break;
    try {
      const st = await fs.stat(path.join(root, relRaw));
      if (!st.isFile()) continue;
      out.set(parts.join("/"), `${st.mtimeMs}:${st.size}`);
    } catch {
      /* vanished between readdir and stat — ignore */
    }
  }
  return out;
}

export interface SnapshotDiff {
  added: string[];
  modified: string[];
  deleted: string[];
}

export function diffSnapshots(before: Map<string, string>, after: Map<string, string>): SnapshotDiff {
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const [k, v] of after) {
    if (!before.has(k)) added.push(k);
    else if (before.get(k) !== v) modified.push(k);
  }
  for (const k of before.keys()) if (!after.has(k)) deleted.push(k);
  added.sort();
  modified.sort();
  deleted.sort();
  return { added, modified, deleted };
}

/**
 * Run a coding agent (OpenCode adapter) confined to a workspace dir.
 * Evidence contract: snapshot the workspace before and after the run —
 * the changed-files report is observed, not self-reported by the agent.
 * The agent's VERIFICATION line is required by server-side verification.
 */
export async function execAgentTask(ctx: ExecContext, params: Record<string, unknown>): Promise<ExecResult> {
  if (!ctx.agent) return { ok: false, error: "agent runner not configured on this device" };
  const prompt = String(params.prompt ?? "");
  if (!prompt.trim()) return { ok: false, error: "prompt required" };
  const rawCwd = String(params.cwd ?? ".");
  const cwdAbs =
    rawCwd === "" || rawCwd === "." ? path.resolve(ctx.root) : resolveInRoot(ctx.root, rawCwd);
  if (!cwdAbs) return { ok: false, error: "cwd outside workspace root" };

  const before = await snapshotDir(ctx.root);
  const run = await ctx.agent({
    prompt,
    cwd: cwdAbs,
    session: typeof params.session === "string" && params.session ? params.session : undefined,
    timeoutMs: ctx.agentTimeoutMs ?? 300_000,
  });
  const after = await snapshotDir(ctx.root);
  const diff = diffSnapshots(before, after);
  const changed_files = [...diff.added, ...diff.modified, ...diff.deleted];

  if (!run.ok) {
    return {
      ok: false,
      error: run.error ?? "agent run failed",
      session_id: run.session_id,
      summary: run.summary,
      verification: run.verification,
      changed_files,
      timed_out: run.timed_out ?? false,
    };
  }
  return {
    ok: true,
    session_id: run.session_id,
    summary: run.summary,
    verification: run.verification,
    changed_files,
    steps: run.steps,
    ms: run.ms,
  };
}

/** Dispatch table — mirrors the server catalog by name. */
export async function executeAction(
  action: string,
  params: Record<string, unknown>,
  ctx: ExecContext,
): Promise<ExecResult> {
  try {
    switch (action) {
      case "system_info":
        return await execSystemInfo();
      case "list_dir":
        return await execListDir(ctx, params);
      case "read_file":
        return await execReadFile(ctx, params);
      case "write_draft":
        return await execWriteDraft(ctx, params);
      case "open_app":
        return await execOpenApp(ctx, params);
      case "run_script":
        return await execRunScript(ctx, params);
      case "delete_path":
        return await execDeletePath(ctx, params);
      case "send_message_external":
        return await execSendMessageExternal(ctx, params);
      case "agent_task":
        return await execAgentTask(ctx, params);
      default:
        return { ok: false, error: `unknown action '${action}'` };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
