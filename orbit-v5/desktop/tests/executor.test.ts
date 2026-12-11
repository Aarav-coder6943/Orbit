// Tests for the desktop agent executor — path security boundary + dispatch.
// These run against a real temp workspace (no network, no spawning).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveInRoot,
  isSuspiciousPath,
  executeAction,
  execListDir,
  execReadFile,
  execWriteDraft,
  execDeletePath,
  snapshotDir,
  diffSnapshots,
  type ExecContext,
} from "../src/executor.js";

let root: string;
let ctx: ExecContext;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-test-"));
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "hello.txt"), "hello world");
  fs.writeFileSync(path.join(root, "sub", "inner.md"), "# inner");
  fs.mkdirSync(path.join(root, "empty"));
  ctx = {
    root,
    apps: new Map([["notepad", "notepad.exe"]]),
    scripts: new Map([["git-status", { cmd: "git", args: ["status", "--short"] }]]),
  };
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("resolveInRoot — the security boundary", () => {
  it("accepts simple relative paths", () => {
    expect(resolveInRoot(root, "hello.txt")).toBe(path.join(root, "hello.txt"));
    expect(resolveInRoot(root, "sub/inner.md")).toBe(path.join(root, "sub", "inner.md"));
  });

  it("rejects path traversal escapes", () => {
    expect(resolveInRoot(root, "../outside.txt")).toBeNull();
    expect(resolveInRoot(root, "sub/../../escape.txt")).toBeNull();
    expect(resolveInRoot(root, "..")).toBeNull();
    expect(resolveInRoot(root, "a/b/../../../..")).toBeNull();
  });

  it("rejects absolute paths outside the root", () => {
    expect(resolveInRoot(root, "C:\\Windows\\System32\\config")).toBeNull();
    expect(resolveInRoot(root, "/etc/passwd")).toBeNull();
    expect(resolveInRoot(root, path.join(os.tmpdir(), "x"))).toBeNull();
  });

  it("rejects an absolute path INSIDE the root (still ok though — resolves)", () => {
    const inside = path.join(root, "hello.txt");
    expect(resolveInRoot(root, inside)).toBe(inside);
  });

  it("rejects the root itself as a target", () => {
    expect(resolveInRoot(root, ".")).toBeNull();
    expect(resolveInRoot(root, "")).toBeNull();
  });

  it("rejects null bytes and oversized paths", () => {
    expect(resolveInRoot(root, "a\0b")).toBeNull();
    expect(resolveInRoot(root, "x".repeat(513))).toBeNull();
    expect(resolveInRoot(root, 42 as unknown as string)).toBeNull();
  });

  it("isSuspiciousPath flags drive letters, UNC and null bytes", () => {
    expect(isSuspiciousPath("C:/x")).toBe(true);
    expect(isSuspiciousPath("c:\\x")).toBe(true);
    expect(isSuspiciousPath("\\\\server\\share")).toBe(true);
    expect(isSuspiciousPath("a\0b")).toBe(true);
    expect(isSuspiciousPath("")).toBe(true);
    expect(isSuspiciousPath("sub/file.txt")).toBe(false);
  });
});

describe("list_dir", () => {
  it("lists inside the workspace", async () => {
    const r = await execListDir(ctx, { path: "." === "x" ? "sub" : "sub" });
    expect(r.ok).toBe(true);
    expect(r.count).toBe(1);
    expect((r.items as Array<{ name: string }>)[0].name).toBe("inner.md");
  });

  it("refuses paths outside the root", async () => {
    const r = await execListDir(ctx, { path: "../.." });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("outside workspace");
  });

  it("reports missing dirs honestly", async () => {
    const r = await execListDir(ctx, { path: "nope" });
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("read_file", () => {
  it("reads inside the workspace", async () => {
    const r = await execReadFile(ctx, { path: "hello.txt" });
    expect(r.ok).toBe(true);
    expect(r.content).toBe("hello world");
  });

  it("refuses to read outside (e.g. secrets)", async () => {
    const r = await execReadFile(ctx, { path: "../../.ssh/id_rsa" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("outside workspace");
  });

  it("refuses directories", async () => {
    const r = await execReadFile(ctx, { path: "sub" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not a regular file");
  });
});

describe("write_draft", () => {
  it("writes inside the workspace and reports path+bytes for verification", async () => {
    const r = await execWriteDraft(ctx, { path: "sub/new.md", content: "draft text" });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(path.join("sub", "new.md"));
    expect(r.bytes).toBe(Buffer.byteLength("draft text", "utf8"));
    expect(fs.readFileSync(path.join(root, "sub", "new.md"), "utf8")).toBe("draft text");
  });

  it("refuses to write outside the root", async () => {
    const r = await execWriteDraft(ctx, { path: "../pwned.txt", content: "x" });
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(root, "..", "pwned.txt"))).toBe(false);
  });

  it("refuses absolute outside paths", async () => {
    const r = await execWriteDraft(ctx, { path: path.join(os.tmpdir(), "pwned2.txt"), content: "x" });
    expect(r.ok).toBe(false);
  });
});

describe("delete_path", () => {
  it("deletes a file inside the workspace", async () => {
    fs.writeFileSync(path.join(root, "doomed.txt"), "x");
    const r = await execDeletePath(ctx, { path: "doomed.txt" });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(path.join(root, "doomed.txt"))).toBe(false);
  });

  it("deletes an empty directory", async () => {
    const r = await execDeletePath(ctx, { path: "empty" });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(path.join(root, "empty"))).toBe(false);
  });

  it("REFUSES non-empty directories (no recursive wipes)", async () => {
    const r = await execDeletePath(ctx, { path: "sub" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not empty");
    expect(fs.existsSync(path.join(root, "sub"))).toBe(true);
  });

  it("refuses to delete outside the root", async () => {
    const r = await execDeletePath(ctx, { path: "../important" });
    expect(r.ok).toBe(false);
  });
});

describe("executeAction dispatch", () => {
  it("routes known actions", async () => {
    const r = await executeAction("system_info", {}, ctx);
    expect(r.ok).toBe(true);
    expect(r.hostname).toBeTruthy();
  });

  it("rejects unknown actions (closed catalog on the device side too)", async () => {
    const r = await executeAction("run_command", { cmd: "rm -rf /" }, ctx);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("unknown action");
  });

  it("open_app enforces the allowlist", async () => {
    const bad = await executeAction("open_app", { app: "powershell" }, ctx);
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("not in allowlist");
  });

  it("run_script enforces the script registry", async () => {
    const bad = await executeAction("run_script", { script_id: "anything-goes" }, ctx);
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("not registered");
  });

  it("never throws — errors come back as ok:false results", async () => {
    const r = await executeAction("read_file", { path: 12345 as unknown as string }, ctx);
    expect(r.ok).toBe(false);
  });
});

describe("snapshotDir / diffSnapshots (changed-files evidence)", () => {
  it("detects added, modified and deleted files; skips .git/node_modules", async () => {
    const before = await snapshotDir(root);
    expect(before.has("hello.txt")).toBe(true);
    expect([...before.keys()].some((k) => k.includes("node_modules") || k.includes(".git"))).toBe(false);

    fs.writeFileSync(path.join(root, "hello.txt"), "changed content here"); // modified
    fs.writeFileSync(path.join(root, "brand-new.txt"), "new"); // added
    fs.unlinkSync(path.join(root, "sub", "inner.md")); // deleted
    fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", "junk.js"), "ignored");

    const after = await snapshotDir(root);
    const diff = diffSnapshots(before, after);
    expect(diff.modified).toContain("hello.txt");
    expect(diff.added).toContain("brand-new.txt");
    expect(diff.deleted).toContain("sub/inner.md");
    expect([...diff.added, ...diff.modified, ...diff.deleted].some((k) => k.includes("node_modules"))).toBe(false);

    // restore for later tests
    fs.writeFileSync(path.join(root, "sub", "inner.md"), "# inner");
    fs.rmSync(path.join(root, "brand-new.txt"));
    fs.rmSync(path.join(root, "node_modules"), { recursive: true, force: true });
    fs.writeFileSync(path.join(root, "hello.txt"), "hello world");
  });
});

describe("agent_task", () => {
  const agentCtx = (agent?: ExecContext["agent"]): ExecContext => ({
    root,
    apps: new Map(),
    scripts: new Map(),
    agent,
    agentTimeoutMs: 5_000,
  });

  it("refuses when no agent runner is configured", async () => {
    const r = await executeAction("agent_task", { prompt: "x" }, agentCtx());
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not configured");
  });

  it("refuses an empty prompt", async () => {
    const r = await executeAction("agent_task", { prompt: "   " }, agentCtx(async () => ({
      ok: true, session_id: "s", summary: "x", verification: "v", steps: 1, ms: 1,
    })));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("prompt required");
  });

  it("refuses a cwd that escapes the workspace root", async () => {
    const r = await executeAction("agent_task", { prompt: "x", cwd: "../escape" }, agentCtx(async () => ({
      ok: true, session_id: "s", summary: "x", verification: "v", steps: 1, ms: 1,
    })));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("outside workspace");
  });

  it("runs the agent in the workspace and reports observed changed files", async () => {
    const fakeAgent = async (opts: { cwd: string }) => {
      // Simulate the agent doing real work inside its cwd.
      fs.writeFileSync(path.join(opts.cwd, "agent-made.txt"), "made by agent");
      return {
        ok: true,
        session_id: "ses_fake1",
        summary: "Created agent-made.txt",
        verification: "read back the file — PASS",
        steps: 2,
        ms: 42,
      };
    };
    const r = await executeAction("agent_task", { prompt: "make a file", cwd: "." }, agentCtx(fakeAgent));
    expect(r.ok).toBe(true);
    expect(r.session_id).toBe("ses_fake1");
    expect(r.verification).toBe("read back the file — PASS");
    expect(r.changed_files).toContain("agent-made.txt"); // root-relative evidence
    expect(fs.existsSync(path.join(root, "agent-made.txt"))).toBe(true);
    fs.rmSync(path.join(root, "agent-made.txt"));
  });

  it("confines the agent to a sub-cwd but reports root-relative paths", async () => {
    const fakeAgent = async (opts: { cwd: string }) => {
      expect(opts.cwd).toBe(path.join(root, "sub"));
      fs.writeFileSync(path.join(opts.cwd, "inner-new.md"), "x");
      return { ok: true, session_id: "s2", summary: "wrote", verification: "PASS", steps: 1, ms: 1 };
    };
    const r = await executeAction("agent_task", { prompt: "x", cwd: "sub" }, agentCtx(fakeAgent));
    expect(r.ok).toBe(true);
    expect(r.changed_files).toContain("sub/inner-new.md");
    fs.rmSync(path.join(root, "sub", "inner-new.md"));
  });

  it("propagates a failed run as ok:false (server marks FAILED)", async () => {
    const r = await executeAction(
      "agent_task",
      { prompt: "x" },
      agentCtx(async () => ({
        ok: false,
        error: "agent timed out after 5s",
        session_id: "ses_t",
        summary: "",
        verification: "",
        steps: 0,
        ms: 5000,
        timed_out: true,
      })),
    );
    expect(r.ok).toBe(false);
    expect(r.error).toContain("timed out");
    expect(r.session_id).toBe("ses_t"); // still attributable for audit
  });

  it("passes through a run with no verification (server refuses COMPLETED)", async () => {
    const r = await executeAction(
      "agent_task",
      { prompt: "x" },
      agentCtx(async () => ({
        ok: true, session_id: "s3", summary: "done, trust me", verification: "", steps: 1, ms: 1,
      })),
    );
    expect(r.ok).toBe(true);
    expect(r.verification).toBe(""); // evidence present; verification absent → verify fails server-side
  });
});
