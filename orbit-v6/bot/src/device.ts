// ORBIT 4.0 Phase 2 — device/task ledger core (pure logic, unit-tested).
//
// Security model (spec):
// - Action catalog is CLOSED: only catalogued actions can be requested.
//   No unrestricted remote shell, ever — `run_command` does not exist.
// - Category is server-computed from the catalog, never trusted from input.
// - SENSITIVE tasks cannot run without an approval bound to the EXACT
//   action + params (approval.params_json must equal task.params_json).
//   Approvals are single-use and expire (30 min).
// - Device tokens are random, stored only as sha256 hashes, revocable.
// - Emergency stop: while active, nothing new claims or runs.
// - Every state transition is validated against the ledger state machine;
//   terminal states are immutable (idempotent replays are no-ops).

// ---------- Action catalog (closed set) ----------

export type TaskCategory = "READ" | "PREPARE" | "EXECUTE" | "SENSITIVE";

export interface ActionDef {
  name: string;
  category: TaskCategory;
  description: string;
  // JSON-schema-lite for params (validated server-side before insert).
  params: Record<string, { type: "string" | "number" | "boolean"; required?: boolean; max?: number }>;
  // How completion is verified before COMPLETED (never claim success blind).
  verify: "result_shape" | "file_exists" | "output_nonempty" | "agent_output";
}

export const ACTIONS: Record<string, ActionDef> = {
  // --- READ (no approval; observation only) ---
  system_info: {
    name: "system_info",
    category: "READ",
    description: "OS, hostname, uptime, memory snapshot",
    params: {},
    verify: "result_shape",
  },
  list_dir: {
    name: "list_dir",
    category: "READ",
    description: "List a directory (bounded depth/count)",
    params: { path: { type: "string", required: true, max: 512 } },
    verify: "result_shape",
  },
  read_file: {
    name: "read_file",
    category: "READ",
    description: "Read a text file (size-capped)",
    params: { path: { type: "string", required: true, max: 512 } },
    verify: "result_shape",
  },
  // --- PREPARE (staged work, no external side effects) ---
  write_draft: {
    name: "write_draft",
    category: "PREPARE",
    description: "Write a draft file under the workspace drafts dir",
    params: {
      path: { type: "string", required: true, max: 512 },
      content: { type: "string", required: true, max: 100_000 },
    },
    verify: "file_exists",
  },
  // --- EXECUTE (real side effects, no approval per spec; audited + cancellable) ---
  open_app: {
    name: "open_app",
    category: "EXECUTE",
    description: "Launch an allowlisted application by name",
    params: { app: { type: "string", required: true, max: 64 } },
    verify: "result_shape",
  },
  run_script: {
    name: "run_script",
    category: "EXECUTE",
    description: "Run a pre-registered workspace script by id (NOT an arbitrary shell)",
    params: {
      script_id: { type: "string", required: true, max: 64 },
      args: { type: "string", max: 500 },
    },
    verify: "output_nonempty",
  },
  // --- SENSITIVE (explicit approval naming action/target/params required) ---
  delete_path: {
    name: "delete_path",
    category: "SENSITIVE",
    description: "Delete a file or empty directory",
    params: { path: { type: "string", required: true, max: 512 } },
    verify: "result_shape",
  },
  send_message_external: {
    name: "send_message_external",
    category: "SENSITIVE",
    description: "Send a message through an external channel (email/webhook/telegram to others)",
    params: {
      channel: { type: "string", required: true, max: 64 },
      target: { type: "string", required: true, max: 256 },
      body: { type: "string", required: true, max: 4000 },
    },
    verify: "result_shape",
  },
  // Phase 3 — coding-agent run (OpenCode adapter). SENSITIVE: the agent can
  // edit files and run checks inside ONE workspace-relative directory, so it
  // goes through the same explicit-approval gate as delete/send. Completion
  // requires a changed-files report AND the agent's verification line.
  agent_task: {
    name: "agent_task",
    category: "SENSITIVE",
    description:
      "Run a coding agent (OpenCode) in a workspace directory to build/modify files; returns session id, changed files and the agent's VERIFICATION report",
    params: {
      prompt: { type: "string", required: true, max: 2000 },
      cwd: { type: "string", max: 256 },
      session: { type: "string", max: 64 },
    },
    verify: "agent_output",
  },
};

export const ACTION_NAMES = Object.keys(ACTIONS);

// ---------- Task ledger state machine ----------

export type TaskStatus =
  | "QUEUED"
  | "WAITING_FOR_DEVICE"
  | "WAITING_FOR_APPROVAL"
  | "RUNNING"
  | "VERIFYING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "EXPIRED";

const TERMINAL: ReadonlySet<TaskStatus> = new Set(["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"]);

// Allowed transitions. Anything not listed is rejected — terminal states have
// no outgoing edges (idempotent replay: transitioning from terminal = no-op).
const TRANSITIONS: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
  QUEUED: new Set(["WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL", "RUNNING", "CANCELLED", "EXPIRED"]),
  WAITING_FOR_DEVICE: new Set(["QUEUED", "WAITING_FOR_APPROVAL", "RUNNING", "CANCELLED", "EXPIRED"]),
  WAITING_FOR_APPROVAL: new Set(["QUEUED", "WAITING_FOR_DEVICE", "CANCELLED", "EXPIRED"]),
  RUNNING: new Set(["VERIFYING", "FAILED", "CANCELLED", "EXPIRED"]),
  VERIFYING: new Set(["COMPLETED", "FAILED", "CANCELLED"]),
  COMPLETED: new Set(),
  FAILED: new Set(),
  CANCELLED: new Set(),
  EXPIRED: new Set(),
};

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL.has(status);
}

/** Can a task move from → to? Terminal states never move (replay = no-op). */
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return false; // same-state write is a no-op, not a transition
  return TRANSITIONS[from]?.has(to) ?? false;
}

// ---------- Validation (server-side, before any insert) ----------

export interface TaskRequest {
  action: string;
  params: Record<string, unknown>;
}

export type RequestError = { ok: false; error: string } | { ok: true; action: ActionDef; params: Record<string, unknown> };

/**
 * Workspace-relative path safety for agent cwd (and similar params).
 * Rejects anything that could escape the workspace root: absolute paths,
 * drive letters, UNC, `..` segments, null bytes. Returns a normalized
 * relative path ("" means the root itself, which IS allowed for cwd).
 */
export function isSafeWorkspacePath(p: string): string | null {
  if (typeof p !== "string" || p.length > 256) return null;
  if (p.includes("\0")) return null;
  if (p.startsWith("/") || p.startsWith("\\")) return null;
  if (/^[a-zA-Z]:/.test(p)) return null; // drive letter
  if (p.startsWith("\\\\")) return null; // UNC
  const norm = p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (norm.split("/").some((seg) => seg === "..")) return null;
  return norm; // "" = workspace root
}

/**
 * Validate an incoming task request against the closed catalog.
 * Type-checks and length-caps every param; unknown params are rejected
 * (typos must fail loud, not silently drop). Never trusts a category claim.
 */
export function validateTaskRequest(req: TaskRequest): RequestError {
  const action = ACTIONS[req.action];
  if (!action) {
    return { ok: false, error: `unknown action '${req.action}'. Allowed: ${ACTION_NAMES.join(", ")}` };
  }
  const params = req.params ?? {};
  if (typeof params !== "object" || Array.isArray(params)) {
    return { ok: false, error: "params must be an object" };
  }
  const known = new Set(Object.keys(action.params));
  for (const key of Object.keys(params)) {
    if (!known.has(key)) return { ok: false, error: `unknown param '${key}' for action '${action.name}'` };
  }
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(action.params)) {
    const value = params[key];
    if (value === undefined || value === null) {
      if (spec.required) return { ok: false, error: `missing required param '${key}'` };
      continue;
    }
    if (spec.type === "string") {
      if (typeof value !== "string") return { ok: false, error: `param '${key}' must be a string` };
      if (value.length > (spec.max ?? Infinity)) {
        return { ok: false, error: `param '${key}' exceeds ${spec.max} chars` };
      }
      out[key] = value;
    } else if (spec.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, error: `param '${key}' must be a finite number` };
      }
      out[key] = value;
    } else if (spec.type === "boolean") {
      if (typeof value !== "boolean") return { ok: false, error: `param '${key}' must be a boolean` };
      out[key] = value;
    }
  }
  // Cross-field security checks (beyond type/length).
  if (action.name === "agent_task" && typeof out.cwd === "string") {
    const safe = isSafeWorkspacePath(out.cwd);
    if (safe === null) {
      return { ok: false, error: "param 'cwd' must be a workspace-relative path (no absolute paths, drive letters or '..')" };
    }
    out.cwd = safe;
  }
  return { ok: true, action, params: out };
}

// ---------- Expiry ----------

export const APPROVAL_TTL_MS = 30 * 60 * 1000;   // approvals: 30 min
export const TASK_TTL_MS = 24 * 60 * 60 * 1000;  // ordinary tasks: 24 h
export const SENSITIVE_TASK_TTL_MS = 30 * 60 * 1000; // sensitive unapproved: 30 min

/** Sensitive tasks expire fast while unapproved; others get a day. */
export function taskExpiry(category: TaskCategory, now: number): string {
  const ttl = category === "SENSITIVE" ? SENSITIVE_TASK_TTL_MS : TASK_TTL_MS;
  return new Date(now + ttl).toISOString();
}

export function isExpired(expiresAt: string, now: number): boolean {
  return Date.parse(expiresAt) <= now;
}

// ---------- Approvals ----------

export interface ApprovalBinding {
  action: string;
  params_json: string;
}

/**
 * An approval authorizes ONE task: same action AND byte-identical params.
 * params_json is canonical (stable key order) on both sides, so an approval
 * can never be replayed against different parameters or a different task.
 */
export function approvalMatchesTask(approval: ApprovalBinding, task: ApprovalBinding): boolean {
  return approval.action === task.action && approval.params_json === task.params_json;
}

/** Canonical JSON: sorted keys, so equality is byte-equality. */
export function canonicalJson(obj: Record<string, unknown>): string {
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(obj[k])}`).join(",")}}`;
}

/**
 * Human-readable approval prompt that names the EXACT action, target and
 * params (spec: approval must be explicit — no vague "allow access?").
 */
export function approvalPrompt(task: {
  id: string;
  action: string;
  params_json: string;
  reason?: string | null;
  expires_at: string;
}): string {
  let paramsLine: string;
  try {
    const p = JSON.parse(task.params_json) as Record<string, unknown>;
    const entries = Object.entries(p);
    paramsLine = entries.length
      ? entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n    ")
      : "(no params)";
  } catch {
    paramsLine = task.params_json;
  }
  const lines = [
    `⚠️ Approval required — SENSITIVE action`,
    ``,
    `Task: ${task.id}`,
    `Action: ${task.action}`,
    `Params:`,
    `    ${paramsLine}`,
  ];
  if (task.reason) lines.push(`Reason: ${task.reason}`);
  lines.push(`Expires: ${task.expires_at}`);
  lines.push(``, `Reply: /approve ${task.id}  or  /deny ${task.id}`);
  return lines.join("\n");
}

// ---------- Device tokens ----------

/** 256-bit random token, shown to the user exactly once. */
export function generateDeviceToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** sha256 hex — what we store. A DB leak yields no usable tokens. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time-ish compare of two hex hashes (length + char loop). */
export function hashEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Pairing codes ----------

/** Short numeric pairing code (Telegram-shown, typed into the desktop agent). */
export function generatePairingCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

// ---------- Emergency stop ----------

export interface EstopState {
  active: boolean;
  since?: string;
  by?: string;
}

/**
 * While estop is active: no task may be claimed, no new task may leave
 * QUEUED, and running work must be cancelled at the next opportunity.
 */
export function dispatchBlocked(estop: EstopState, status: TaskStatus): boolean {
  if (!estop.active) return false;
  // Cancellation/expiry always allowed — stop must not be blocked by stop.
  if (status === "CANCELLED" || status === "EXPIRED") return false;
  return true;
}

// ---------- Result verification (never claim success blind) ----------

export interface VerifyOutcome {
  verified: boolean;
  detail: string;
}

/**
 * Server-side completion check before a task may become COMPLETED.
 * The daemon reports a result; the ledger independently confirms the
 * shape/contract matches what the action promised.
 */
export function verifyCompletion(
  action: ActionDef,
  params: Record<string, unknown>,
  result: unknown,
): VerifyOutcome {
  if (result === null || result === undefined || typeof result !== "object") {
    return { verified: false, detail: "result is missing or not an object" };
  }
  const r = result as Record<string, unknown>;
  switch (action.verify) {
    case "result_shape": {
      if (typeof r.ok !== "boolean") return { verified: false, detail: "result.ok (boolean) required" };
      if (!r.ok) return { verified: false, detail: `daemon reported failure: ${String(r.error ?? "unknown")}` };
      return { verified: true, detail: "result.ok=true" };
    }
    case "file_exists": {
      if (typeof r.ok !== "boolean" || !r.ok) {
        return { verified: false, detail: `daemon reported failure: ${String(r.error ?? "unknown")}` };
      }
      const written = r.path;
      if (typeof written !== "string" || !written) return { verified: false, detail: "result.path required" };
      const expected = String(params.path ?? "");
      // Path must end with the requested relative path (no silent redirect).
      const normExpected = expected.replace(/\\/g, "/").replace(/^\.?\//, "");
      if (!written.replace(/\\/g, "/").endsWith(normExpected)) {
        return { verified: false, detail: `written path '${written}' does not match requested '${expected}'` };
      }
      if (typeof r.bytes === "number" && typeof params.content === "string") {
        if (r.bytes !== new TextEncoder().encode(params.content).length) {
          return { verified: false, detail: `byte count mismatch: wrote ${r.bytes}, expected ${params.content.length}` };
        }
      }
      return { verified: true, detail: `file written at ${written}` };
    }
    case "output_nonempty": {
      if (typeof r.ok !== "boolean" || !r.ok) {
        return { verified: false, detail: `daemon reported failure: ${String(r.error ?? "unknown")}` };
      }
      const out = r.output;
      if (typeof out !== "string" || out.trim().length === 0) {
        return { verified: false, detail: "result.output missing/empty — cannot confirm the run did anything" };
      }
      return { verified: true, detail: `output ${out.length} chars` };
    }
    case "agent_output": {
      // Contract: an agent run only succeeds with ALL of —
      //   session_id (which agent session ran), summary (what it did),
      //   changed_files (evidence of actual file effects), verification
      //   (the agent's own VERIFICATION: line — what it checked + outcome).
      if (typeof r.ok !== "boolean" || !r.ok) {
        return { verified: false, detail: `daemon reported failure: ${String(r.error ?? "unknown")}` };
      }
      if (typeof r.session_id !== "string" || r.session_id.trim().length === 0) {
        return { verified: false, detail: "missing session_id — no agent session to attribute the run to" };
      }
      if (typeof r.summary !== "string" || r.summary.trim().length === 0) {
        return { verified: false, detail: "missing summary — agent did not report what it did" };
      }
      if (!Array.isArray(r.changed_files)) {
        return { verified: false, detail: "missing changed_files report — no evidence of file effects" };
      }
      if (typeof r.verification !== "string" || r.verification.trim().length === 0) {
        return {
          verified: false,
          detail: "missing verification report — agent must end with a VERIFICATION: line; refusing to claim success",
        };
      }
      return {
        verified: true,
        detail: `session ${r.session_id}, ${r.changed_files.length} changed file(s), verified: ${r.verification.slice(0, 120)}`,
      };
    }
    default:
      return { verified: false, detail: "unknown verification mode" };
  }
}

// ---------- Task list formatting ----------

export interface TaskRow {
  id: string;
  action: string;
  category: TaskCategory;
  status: TaskStatus;
  reason: string | null;
  created_at: string;
  expires_at: string;
  error: string | null;
}

export function formatTaskList(rows: TaskRow[]): string {
  if (!rows.length) return "No tasks yet. Ask me to run something on your device.";
  return rows
    .map(
      (t) =>
        `${t.id} · ${t.status} · ${t.category}/${t.action}` +
        (t.reason ? ` — ${t.reason}` : "") +
        (t.error ? ` [${t.error.slice(0, 60)}]` : ""),
    )
    .join("\n");
}
