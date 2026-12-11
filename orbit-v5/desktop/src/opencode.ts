// ORBIT 4.0 Phase 3 — OpenCode adapter (AgentAdapter #1).
//
// Runs `opencode run --format json` (NDJSON event stream) inside a
// workspace directory, then reports: session id, the agent's summary,
// and its VERIFICATION line. The server refuses COMPLETED without all
// three (verify mode `agent_output`).
//
// The adapter appends a standing instruction to every prompt requiring
// a final "VERIFICATION:" line — if the agent never reports what it
// checked, the run fails verification. No verification, no success.
//
// Zero runtime dependencies: node built-ins only.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export interface AgentRunOpts {
  prompt: string;
  cwd: string;
  session?: string; // continue an existing opencode session
  timeoutMs: number;
  bin?: string; // default "opencode"
  binArgs?: string[] // argv prepended before opencode's own (e.g. ["opencode"] under npx)
}

export interface AgentRunResult {
  ok: boolean;
  error?: string;
  session_id: string;
  summary: string;
  verification: string;
  steps: number;
  ms: number;
  timed_out?: boolean;
}

export type AgentRunner = (opts: AgentRunOpts) => Promise<AgentRunResult>;

export interface ResolvedCmd {
  bin: string;
  binArgs: string[];
}

/**
 * Resolve a command name to something spawn() can actually execute.
 * On Windows, npm global tools are `.cmd`/`.bat` shims which spawn cannot
 * run directly (ENOENT) — this parses the shim and extracts the real
 * target (an .exe, or a .js run under node). POSIX passes through: PATH
 * resolution works there without help.
 * Exported with injectable env for unit tests.
 */
export function resolveExecutable(
  bin: string,
  opts: { platform?: NodeJS.Platform; pathEnv?: string; pathExt?: string } = {},
): ResolvedCmd {
  const platform = opts.platform ?? process.platform;
  const looksLikePath = path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\");
  if (platform !== "win32" || looksLikePath) return { bin, binArgs: [] };

  const pathExt = opts.pathExt ?? process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const dirs = (opts.pathEnv ?? process.env.PATH ?? "").split(";").filter(Boolean);
  const exts = pathExt.split(";").filter(Boolean);

  for (const dir of dirs) {
    // Prefer real executables over shims.
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      if (fsExists(candidate)) {
        const lower = ext.toUpperCase();
        if (lower === ".CMD" || lower === ".BAT") {
          const target = parseNpmShim(candidate, dir);
          if (target) return target;
        }
        return { bin: candidate, binArgs: [] };
      }
    }
    // Already has an extension?
    if (path.extname(bin) && fsExists(path.join(dir, bin))) {
      return { bin: path.join(dir, bin), binArgs: [] };
    }
  }
  // Not found — return as-is so the spawn error names the command.
  return { bin, binArgs: [] };
}

function fsExists(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

/** Extract the real target from an npm-generated .cmd/.bat shim. */
function parseNpmShim(shimPath: string, shimDir: string): ResolvedCmd | null {
  try {
    const content = readFileSync(shimPath, "utf8");
    const matches = [...content.matchAll(/"([^"]+\.(?:exe|com|js))"/gi)];
    if (!matches.length) return null;
    const raw = matches[matches.length - 1][1];
    const resolved = raw
      .replace(/%dp0%/gi, shimDir)
      .replace(/%~dp0%/gi, shimDir)
      .replace(/%~dp0/gi, shimDir);
    if (/\.(exe|com)$/i.test(resolved)) return { bin: resolved, binArgs: [] };
    if (/\.(js)$/i.test(resolved)) return { bin: process.execPath, binArgs: [resolved] };
    return null;
  } catch {
    return null;
  }
}

export const VERIFICATION_INSTRUCTION =
  '\n\nAfter completing the task, verify your work (run checks/tests or inspect the artifacts) ' +
  'and end your final message with exactly one line starting with "VERIFICATION:" stating what ' +
  "you checked and the outcome (PASS or FAIL).";

/** argv for `opencode run` — the headless NDJSON interface. */
export function buildArgs(prompt: string, session?: string): string[] {
  const args = ["run", "--format", "json", "--archived", "--auto"];
  if (session) args.push("--session", session);
  args.push(prompt + VERIFICATION_INSTRUCTION);
  return args;
}

export interface ParsedRun {
  session_id: string;
  texts: string[];
  steps: number;
}

/**
 * Parse opencode's NDJSON event stream. Tolerates non-JSON noise and
 * lines split across chunks (call push per stdout chunk, then finish).
 */
export function createRunCollector(): {
  push: (chunk: string) => void;
  finish: () => ParsedRun;
} {
  let buf = "";
  let session_id = "";
  const texts: string[] = [];
  let steps = 0;

  const handle = (line: string): void => {
    let ev: {
      type?: string;
      sessionID?: string;
      part?: { type?: string; text?: string };
    };
    try {
      ev = JSON.parse(line) as typeof ev;
    } catch {
      return; // non-JSON noise (progress banners etc.) — ignore
    }
    if (typeof ev.sessionID === "string" && ev.sessionID) session_id = ev.sessionID;
    if (ev.type === "text" && ev.part?.type === "text" && typeof ev.part.text === "string") {
      texts.push(ev.part.text);
    }
    if (ev.type === "step_finish") steps++;
  };

  return {
    push(chunk: string): void {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) handle(line);
        idx = buf.indexOf("\n");
      }
    },
    finish(): ParsedRun {
      const rest = buf.trim();
      if (rest) handle(rest);
      buf = "";
      return { session_id, texts, steps };
    },
  };
}

/** Parse a complete captured stdout buffer (test helper + fallback). */
export function collectRun(out: string): ParsedRun {
  const c = createRunCollector();
  c.push(out);
  return c.finish();
}

/**
 * Split the agent's final text into summary + verification.
 * The LAST "VERIFICATION:" line wins; if none exists, verification is ""
 * and the server will refuse to mark the run successful.
 */
export function splitVerification(full: string): { summary: string; verification: string } {
  const lines = full.split("\n");
  const kept: string[] = [];
  let verification = "";
  for (const line of lines) {
    const m = line.match(/^\s*VERIFICATION:\s*(.*)$/i);
    if (m) verification = m[1].trim();
    else kept.push(line);
  }
  return { summary: kept.join("\n").trim(), verification };
}

export interface CommandOutcome {
  code: number | null;
  timedOut: boolean;
  out: string;
  err: string;
  ms: number;
}

/**
 * Spawn a command, collect stdout/stderr, enforce a hard timeout.
 * Exported separately from runOpencode so tests can drive it with a
 * stub executable (no real opencode needed).
 */
export function runCommand(
  bin: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
): Promise<CommandOutcome> {
  const t0 = Date.now();
  const MAX_OUT = 4_000_000;
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { cwd: opts.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, timedOut: false, out: "", err: e instanceof Error ? e.message : String(e), ms: 0 });
      return;
    }
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch { /* already gone */ }
    }, opts.timeoutMs);
    child.stdout?.on("data", (d: Buffer) => {
      if (out.length < MAX_OUT) out += String(d);
    });
    child.stderr?.on("data", (d: Buffer) => {
      err = (err + String(d)).slice(-4000);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, timedOut: false, out, err: e.message, ms: Date.now() - t0 });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, out, err, ms: Date.now() - t0 });
    });
  });
}

/**
 * Run a coding-agent task in `cwd` via the OpenCode CLI.
 * Creates the directory if missing (workspace-relative, already
 * path-checked by the caller).
 */
export async function runOpencode(opts: AgentRunOpts): Promise<AgentRunResult> {
  try {
    await fs.mkdir(opts.cwd, { recursive: true });
  } catch (e) {
    return {
      ok: false,
      error: `cannot create cwd: ${e instanceof Error ? e.message : String(e)}`,
      session_id: "",
      summary: "",
      verification: "",
      steps: 0,
      ms: 0,
    };
  }
  const resolved = resolveExecutable(opts.bin ?? "opencode");
  const res = await runCommand(
    resolved.bin,
    [...(opts.binArgs ?? []), ...resolved.binArgs, ...buildArgs(opts.prompt, opts.session)],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
    },
  );
  const run = collectRun(res.out);
  const { summary, verification } = splitVerification(run.texts.join("\n"));
  const base = { session_id: run.session_id, summary, verification, steps: run.steps, ms: res.ms };

  if (res.timedOut) {
    return {
      ...base,
      ok: false,
      timed_out: true,
      error: `agent timed out after ${Math.round(opts.timeoutMs / 1000)}s`,
    };
  }
  if (res.code !== 0) {
    const detail = res.err.trim() ? `: ${res.err.trim().slice(-300)}` : "";
    return { ...base, ok: false, error: `opencode exited with code ${res.code ?? "null"}${detail}` };
  }
  if (!summary) {
    return { ...base, ok: false, error: "agent produced no output" };
  }
  return { ...base, ok: true };
}
