// Tests for Phase 3 — coding-agent task (agent_task): catalog entry,
// workspace path guard, validation, and the agent_output verification
// contract (session + summary + changed_files + VERIFICATION line).

import { describe, it, expect } from "vitest";
import {
  ACTIONS,
  ACTION_NAMES,
  validateTaskRequest,
  verifyCompletion,
  isSafeWorkspacePath,
  approvalPrompt,
  canonicalJson,
} from "../src/device";

describe("agent_task catalog entry", () => {
  it("exists in the closed catalog (tool enum picks it up automatically)", () => {
    expect(ACTION_NAMES).toContain("agent_task");
    expect(ACTIONS.agent_task.name).toBe("agent_task");
  });

  it("is SENSITIVE — an approval gate is mandatory", () => {
    expect(ACTIONS.agent_task.category).toBe("SENSITIVE");
  });

  it("verifies with the agent_output contract", () => {
    expect(ACTIONS.agent_task.verify).toBe("agent_output");
  });

  it("has NO command/shell param (registry-style confinement only)", () => {
    expect(ACTIONS.agent_task.params).not.toHaveProperty("command");
    expect(ACTIONS.agent_task.params).not.toHaveProperty("shell");
    expect(Object.keys(ACTIONS.agent_task.params).sort()).toEqual(["cwd", "prompt", "session"]);
  });

  it("requires prompt, caps it at 2000 chars", () => {
    expect(ACTIONS.agent_task.params.prompt.required).toBe(true);
    expect(ACTIONS.agent_task.params.prompt.max).toBe(2000);
  });
});

describe("isSafeWorkspacePath", () => {
  it("accepts plain relative paths", () => {
    expect(isSafeWorkspacePath("sub")).toBe("sub");
    expect(isSafeWorkspacePath("a/b/c.md")).toBe("a/b/c.md");
    expect(isSafeWorkspacePath("a\\b")).toBe("a/b");
  });

  it("normalizes ./ and trailing slashes; '' and '.' mean the root", () => {
    expect(isSafeWorkspacePath("./notes")).toBe("notes");
    expect(isSafeWorkspacePath("notes/")).toBe("notes");
    expect(isSafeWorkspacePath("")).toBe("");
  });

  it("rejects traversal", () => {
    expect(isSafeWorkspacePath("../x")).toBeNull();
    expect(isSafeWorkspacePath("a/../../b")).toBeNull();
    expect(isSafeWorkspacePath("a/..")).toBeNull();
  });

  it("rejects absolute, drive-letter and UNC paths", () => {
    expect(isSafeWorkspacePath("/etc")).toBeNull();
    expect(isSafeWorkspacePath("\\Windows")).toBeNull();
    expect(isSafeWorkspacePath("C:/x")).toBeNull();
    expect(isSafeWorkspacePath("c:\\x")).toBeNull();
    expect(isSafeWorkspacePath("\\\\server\\share")).toBeNull();
  });

  it("rejects null bytes, oversize and non-strings", () => {
    expect(isSafeWorkspacePath("a\0b")).toBeNull();
    expect(isSafeWorkspacePath("x".repeat(257))).toBeNull();
    expect(isSafeWorkspacePath(42 as unknown as string)).toBeNull();
  });
});

describe("validateTaskRequest — agent_task", () => {
  it("accepts a minimal valid request", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "build the thing" } });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.action.category).toBe("SENSITIVE");
      expect(v.params).toEqual({ prompt: "build the thing" });
    }
  });

  it("accepts + normalizes a safe cwd", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "x", cwd: "./proj/" } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.params.cwd).toBe("proj");
  });

  it("accepts an optional session id", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "x", session: "ses_abc" } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.params.session).toBe("ses_abc");
  });

  it("rejects a missing prompt", () => {
    const v = validateTaskRequest({ action: "agent_task", params: {} });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("missing required param 'prompt'");
  });

  it("rejects an oversized prompt", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "x".repeat(2001) } });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("exceeds 2000");
  });

  it("rejects an escaping cwd with a clear message", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "x", cwd: "../outside" } });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("workspace-relative");
  });

  it("rejects a drive-letter cwd", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "x", cwd: "C:\\Windows" } });
    expect(v.ok).toBe(false);
  });

  it("rejects unknown params (typo fails loud)", () => {
    const v = validateTaskRequest({ action: "agent_task", params: { prompt: "x", directory: "y" } });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("unknown param 'directory'");
  });
});

describe("verifyCompletion — agent_output contract", () => {
  const action = ACTIONS.agent_task;
  const good = {
    ok: true,
    session_id: "ses_123",
    summary: "Created hello.txt",
    changed_files: ["proj/hello.txt"],
    verification: "file exists with expected content — PASS",
  };

  it("passes a complete, honest result", () => {
    const v = verifyCompletion(action, { prompt: "x" }, good);
    expect(v.verified).toBe(true);
    expect(v.detail).toContain("ses_123");
    expect(v.detail).toContain("1 changed file");
  });

  it("passes with zero changed files (a no-op run is still verified)", () => {
    const v = verifyCompletion(action, { prompt: "x" }, { ...good, changed_files: [] });
    expect(v.verified).toBe(true);
  });

  it("fails when the daemon reports failure", () => {
    const v = verifyCompletion(action, { prompt: "x" }, { ok: false, error: "agent timed out after 1800s" });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("timed out");
  });

  it("fails without a session id (nothing to attribute the run to)", () => {
    const v = verifyCompletion(action, { prompt: "x" }, { ...good, session_id: "" });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("session_id");
  });

  it("fails without a summary", () => {
    const v = verifyCompletion(action, { prompt: "x" }, { ...good, summary: "  " });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("summary");
  });

  it("fails when changed_files is missing (no evidence of file effects)", () => {
    const v = verifyCompletion(action, { prompt: "x" }, { ...good, changed_files: undefined });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("changed_files");
  });

  it("fails when the agent never reported VERIFICATION (never claim success blind)", () => {
    const v = verifyCompletion(action, { prompt: "x" }, { ...good, verification: "" });
    expect(v.verified).toBe(false);
    expect(v.detail).toContain("refusing to claim success");
  });

  it("fails on a missing result entirely", () => {
    expect(verifyCompletion(action, { prompt: "x" }, null).verified).toBe(false);
    expect(verifyCompletion(action, { prompt: "x" }, undefined).verified).toBe(false);
  });
});

describe("approvalPrompt — agent_task", () => {
  it("names the exact prompt and cwd for the approval decision", () => {
    const p = approvalPrompt({
      id: "orbit-task-0042",
      action: "agent_task",
      params_json: canonicalJson({ prompt: "build a CLI in proj/", cwd: "proj" }),
      reason: "user asked for a CLI",
      expires_at: "2026-12-07T13:00:00Z",
    });
    expect(p).toContain("orbit-task-0042");
    expect(p).toContain("agent_task");
    expect(p).toContain("build a CLI in proj/");
    expect(p).toContain("proj");
    expect(p).toContain("/approve orbit-task-0042");
  });
});
