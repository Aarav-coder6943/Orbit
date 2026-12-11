// Tests for the task ledger core (ORBIT 4.0 Phase 2) — pure logic only.

import { describe, it, expect } from "vitest";
import {
  ACTIONS,
  ACTION_NAMES,
  validateTaskRequest,
  canTransition,
  isTerminal,
  isExpired,
  taskExpiry,
  approvalMatchesTask,
  approvalPrompt,
  canonicalJson,
  generateDeviceToken,
  hashToken,
  hashEquals,
  generatePairingCode,
  dispatchBlocked,
  verifyCompletion,
  formatTaskList,
  APPROVAL_TTL_MS,
  TASK_TTL_MS,
  SENSITIVE_TASK_TTL_MS,
  type TaskStatus,
} from "../src/device";

describe("action catalog", () => {
  it("is a closed set of known actions", () => {
    expect(ACTION_NAMES.length).toBeGreaterThanOrEqual(8);
    for (const name of ACTION_NAMES) expect(ACTIONS[name].name).toBe(name);
  });

  it("covers all four categories", () => {
    const cats = new Set(Object.values(ACTIONS).map((a) => a.category));
    expect(cats).toEqual(new Set(["READ", "PREPARE", "EXECUTE", "SENSITIVE"]));
  });

  it("has NO arbitrary shell action (spec hard rule)", () => {
    expect(ACTION_NAMES).not.toContain("run_command");
    expect(ACTION_NAMES).not.toContain("shell");
    expect(ACTION_NAMES).not.toContain("exec");
    // run_script is registry-bound by design (script_id, not a command line)
    expect(ACTIONS.run_script.params).toHaveProperty("script_id");
    expect(ACTIONS.run_script.params).not.toHaveProperty("command");
  });
});

describe("validateTaskRequest", () => {
  it("accepts a valid READ action", () => {
    const v = validateTaskRequest({ action: "list_dir", params: { path: "docs" } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.action.category).toBe("READ");
  });

  it("rejects unknown actions with the allowed list", () => {
    const v = validateTaskRequest({ action: "rm_rf", params: {} });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("unknown action");
  });

  it("rejects missing required params", () => {
    const v = validateTaskRequest({ action: "read_file", params: {} });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("missing required param 'path'");
  });

  it("rejects unknown params (typo fails loud)", () => {
    const v = validateTaskRequest({ action: "list_dir", params: { path: "x", recursive: true } });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("unknown param 'recursive'");
  });

  it("rejects wrong types", () => {
    expect(validateTaskRequest({ action: "list_dir", params: { path: 42 } }).ok).toBe(false);
    expect(validateTaskRequest({ action: "open_app", params: { app: true } }).ok).toBe(false);
  });

  it("enforces string length caps", () => {
    const v = validateTaskRequest({ action: "list_dir", params: { path: "x".repeat(513) } });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("exceeds 512");
  });

  it("drops optional params that are absent, keeps present ones", () => {
    const v = validateTaskRequest({ action: "run_script", params: { script_id: "git-status" } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.params).toEqual({ script_id: "git-status" });
  });

  it("rejects non-object params", () => {
    expect(validateTaskRequest({ action: "system_info", params: [] as unknown as Record<string, unknown> }).ok).toBe(false);
  });

  it("never trusts a category from input — category comes from the catalog", () => {
    const v = validateTaskRequest({ action: "delete_path", params: { path: "a.txt" } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.action.category).toBe("SENSITIVE"); // not whatever the caller claims
  });
});

describe("state machine", () => {
  it("allows the happy path QUEUED → RUNNING → VERIFYING → COMPLETED", () => {
    expect(canTransition("QUEUED", "RUNNING")).toBe(true);
    expect(canTransition("RUNNING", "VERIFYING")).toBe(true);
    expect(canTransition("VERIFYING", "COMPLETED")).toBe(true);
  });

  it("allows approval routing", () => {
    expect(canTransition("QUEUED", "WAITING_FOR_APPROVAL")).toBe(true);
    expect(canTransition("WAITING_FOR_APPROVAL", "QUEUED")).toBe(true); // approved
    expect(canTransition("WAITING_FOR_APPROVAL", "CANCELLED")).toBe(true); // denied
  });

  it("allows device waiting", () => {
    expect(canTransition("QUEUED", "WAITING_FOR_DEVICE")).toBe(true);
    expect(canTransition("WAITING_FOR_DEVICE", "RUNNING")).toBe(true);
  });

  it("allows cancellation and expiry from active states", () => {
    expect(canTransition("QUEUED", "CANCELLED")).toBe(true);
    expect(canTransition("RUNNING", "CANCELLED")).toBe(true);
    expect(canTransition("QUEUED", "EXPIRED")).toBe(true);
  });

  it("terminal states have NO outgoing edges (idempotent replay)", () => {
    for (const t of ["COMPLETED", "FAILED", "CANCELLED", "EXPIRED"] as TaskStatus[]) {
      expect(isTerminal(t)).toBe(true);
      for (const to of ["QUEUED", "RUNNING", "VERIFYING", "COMPLETED", "FAILED"] as TaskStatus[]) {
        expect(canTransition(t, to)).toBe(false);
      }
    }
  });

  it("rejects same-state writes (no-op, not a transition)", () => {
    expect(canTransition("RUNNING", "RUNNING")).toBe(false);
  });

  it("rejects skipping verification (RUNNING → COMPLETED is illegal)", () => {
    expect(canTransition("RUNNING", "COMPLETED")).toBe(false);
  });

  it("rejects failed → completed and other illegal edges", () => {
    expect(canTransition("FAILED", "COMPLETED")).toBe(false);
    expect(canTransition("CANCELLED", "RUNNING")).toBe(false);
    expect(canTransition("WAITING_FOR_APPROVAL", "RUNNING")).toBe(false); // must pass through QUEUED after approval
  });
});

describe("expiry", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");

  it("sensitive tasks get the 30-minute window", () => {
    expect(taskExpiry("SENSITIVE", now)).toBe(new Date(now + SENSITIVE_TASK_TTL_MS).toISOString());
    expect(SENSITIVE_TASK_TTL_MS).toBe(APPROVAL_TTL_MS);
  });

  it("ordinary tasks get 24 hours", () => {
    expect(taskExpiry("READ", now)).toBe(new Date(now + TASK_TTL_MS).toISOString());
    expect(taskExpiry("EXECUTE", now)).toBe(new Date(now + TASK_TTL_MS).toISOString());
  });

  it("isExpired compares against now", () => {
    expect(isExpired(new Date(now - 1).toISOString(), now)).toBe(true);
    expect(isExpired(new Date(now + 1).toISOString(), now)).toBe(false);
    expect(isExpired(new Date(now).toISOString(), now)).toBe(true); // exactly at expiry = expired
  });
});

describe("approval binding", () => {
  const task = { action: "delete_path", params_json: canonicalJson({ path: "a.txt" }) };

  it("matches when action AND params are byte-identical", () => {
    expect(approvalMatchesTask(task, task)).toBe(true);
    // Same content, different key order → canonicalJson makes them equal
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
  });

  it("rejects a different params set (no replay against other params)", () => {
    const other = { action: "delete_path", params_json: canonicalJson({ path: "b.txt" }) };
    expect(approvalMatchesTask(other, task)).toBe(false);
  });

  it("rejects a different action", () => {
    const other = { action: "run_script", params_json: task.params_json };
    expect(approvalMatchesTask(other, task)).toBe(false);
  });

  it("rejects even subtle param differences", () => {
    const a = { action: "send_message_external", params_json: canonicalJson({ channel: "email", target: "a@b.c", body: "hi" }) };
    const b = { action: "send_message_external", params_json: canonicalJson({ channel: "email", target: "a@b.c", body: "hi!" }) };
    expect(approvalMatchesTask(a, b)).toBe(false);
  });
});

describe("approvalPrompt", () => {
  it("names the exact action, params, task id and expiry", () => {
    const p = approvalPrompt({
      id: "orbit-task-0007",
      action: "delete_path",
      params_json: canonicalJson({ path: "C:/stuff/old.txt" }),
      reason: "cleanup",
      expires_at: "2026-12-07T12:30:00Z",
    });
    expect(p).toContain("orbit-task-0007");
    expect(p).toContain("delete_path");
    expect(p).toContain("C:/stuff/old.txt");
    expect(p).toContain("cleanup");
    expect(p).toContain("2026-12-07T12:30:00Z");
    expect(p).toContain("/approve orbit-task-0007");
    expect(p).toContain("/deny orbit-task-0007");
  });

  it("shows (no params) for empty param sets", () => {
    const p = approvalPrompt({ id: "t", action: "system_info", params_json: "{}", reason: null, expires_at: "x" });
    expect(p).toContain("(no params)");
  });
});

describe("device tokens", () => {
  it("generates 64-hex (256-bit) tokens", () => {
    const t = generateDeviceToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(generateDeviceToken()).not.toBe(t); // unique
  });

  it("hashes tokens to a different 64-hex value", async () => {
    const t = generateDeviceToken();
    const h = await hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toBe(t);
    expect(await hashToken(t)).toBe(h); // deterministic
    expect(await hashToken(t + "x")).not.toBe(h);
  });

  it("hashEquals is length-safe and content-exact", async () => {
    const a = await hashToken("one");
    const b = await hashToken("two");
    expect(hashEquals(a, a)).toBe(true);
    expect(hashEquals(a, b)).toBe(false);
    expect(hashEquals(a, a.slice(0, 10))).toBe(false);
    expect(hashEquals("", "")).toBe(true);
  });

  it("pairing codes are 6 digits", () => {
    for (let i = 0; i < 20; i++) expect(generatePairingCode()).toMatch(/^\d{6}$/);
  });
});

describe("emergency stop", () => {
  it("blocks all dispatch while active", () => {
    const on = { active: true, since: "x", by: "telegram:1" };
    expect(dispatchBlocked(on, "QUEUED")).toBe(true);
    expect(dispatchBlocked(on, "RUNNING")).toBe(true);
    expect(dispatchBlocked(on, "WAITING_FOR_DEVICE")).toBe(true);
  });

  it("never blocks cancellation/expiry (stop must not block stop)", () => {
    const on = { active: true };
    expect(dispatchBlocked(on, "CANCELLED")).toBe(false);
    expect(dispatchBlocked(on, "EXPIRED")).toBe(false);
  });

  it("does nothing when inactive", () => {
    const off = { active: false };
    for (const s of ["QUEUED", "RUNNING", "VERIFYING"] as TaskStatus[]) {
      expect(dispatchBlocked(off, s)).toBe(false);
    }
  });
});

describe("verifyCompletion", () => {
  const action = ACTIONS.read_file;

  it("fails when result is missing", () => {
    const v = verifyCompletion(action, { path: "a" }, null);
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("missing");
  });

  it("fails when daemon reports ok=false", () => {
    const v = verifyCompletion(action, { path: "a" }, { ok: false, error: "boom" });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("boom");
  });

  it("passes shape check when ok=true", () => {
    const v = verifyCompletion(action, { path: "a" }, { ok: true, content: "x" });
    expect(v.verified).toBe(true);
  });

  it("file_exists: rejects a written path that does not match the request", () => {
    const v = verifyCompletion(ACTIONS.write_draft, { path: "drafts/a.md", content: "hi" }, { ok: true, path: "elsewhere/a.md", bytes: 2 });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("does not match");
  });

  it("file_exists: accepts matching relative path + byte count", () => {
    const v = verifyCompletion(
      ACTIONS.write_draft,
      { path: "drafts/a.md", content: "hi" },
      { ok: true, path: "drafts/a.md", bytes: 2 },
    );
    expect(v.verified).toBe(true);
  });

  it("file_exists: catches byte-count tampering", () => {
    const v = verifyCompletion(
      ACTIONS.write_draft,
      { path: "drafts/a.md", content: "hi" },
      { ok: true, path: "drafts/a.md", bytes: 99 },
    );
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("byte count mismatch");
  });

  it("file_exists: handles windows backslash paths", () => {
    const v = verifyCompletion(
      ACTIONS.write_draft,
      { path: "drafts/a.md", content: "hi" },
      { ok: true, path: "drafts\\a.md", bytes: 2 },
    );
    expect(v.verified).toBe(true);
  });

  it("output_nonempty: rejects empty output (never claim success blind)", () => {
    const v = verifyCompletion(ACTIONS.run_script, { script_id: "x" }, { ok: true, output: "   " });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("empty");
  });

  it("output_nonempty: accepts real output", () => {
    const v = verifyCompletion(ACTIONS.run_script, { script_id: "x" }, { ok: true, output: " M file.ts" });
    expect(v.verified).toBe(true);
  });
});

describe("formatTaskList", () => {
  it("empty state is a helpful message", () => {
    expect(formatTaskList([])).toContain("No tasks yet");
  });

  it("formats rows with id, status, category/action", () => {
    const out = formatTaskList([
      { id: "orbit-task-0001", action: "list_dir", category: "READ", status: "COMPLETED", reason: "check", created_at: "", expires_at: "", error: null },
      { id: "orbit-task-0002", action: "delete_path", category: "SENSITIVE", status: "FAILED", reason: null, created_at: "", expires_at: "", error: "denied" },
    ]);
    expect(out).toContain("orbit-task-0001 · COMPLETED · READ/list_dir — check");
    expect(out).toContain("orbit-task-0002 · FAILED · SENSITIVE/delete_path");
  });
});
