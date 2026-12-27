// Tests for the OpenCode adapter — NDJSON parsing, VERIFICATION splitting,
// argv building, and the spawn/collect/timeout machinery (driven by real
// stub processes; no live opencode or network involved).

import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildArgs,
  createRunCollector,
  collectRun,
  splitVerification,
  runCommand,
  runOpencode,
  resolveExecutable,
  VERIFICATION_INSTRUCTION,
} from "../src/opencode.js";

// Real event shapes captured from `opencode run --format json`.
const SAMPLE = [
  '{"type":"step_start","timestamp":1796630061862,"sessionID":"ses_probe123","part":{"id":"prt_1","sessionID":"ses_probe123","messageID":"msg_1","type":"step-start"}}',
  '{"type":"text","timestamp":1796630061867,"sessionID":"ses_probe123","part":{"id":"prt_2","sessionID":"ses_probe123","messageID":"msg_1","type":"text","text":"I created the file."}}',
  '{"type":"step_finish","timestamp":1796630061869,"sessionID":"ses_probe123","part":{"id":"prt_3","sessionID":"ses_probe123","messageID":"msg_1","type":"step-finish","reason":"stop","cost":0}}',
].join("\n");

describe("buildArgs", () => {
  it("uses the headless NDJSON interface with auto-approval", () => {
    const args = buildArgs("do it");
    expect(args.slice(0, 4)).toEqual(["run", "--format", "json", "--archived"]);
    expect(args).toContain("--auto");
    expect(args[args.length - 1]).toContain("do it");
  });

  it("appends the standing VERIFICATION instruction to every prompt", () => {
    const args = buildArgs("do it");
    expect(args[args.length - 1]).toContain("VERIFICATION:");
    expect(VERIFICATION_INSTRUCTION).toContain("VERIFICATION:");
  });

  it("passes a session id for continuation runs", () => {
    const args = buildArgs("continue", "ses_abc");
    const i = args.indexOf("--session");
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe("ses_abc");
  });

  it("omits --session when not continuing", () => {
    expect(buildArgs("x")).not.toContain("--session");
  });
});

describe("NDJSON collector", () => {
  it("extracts session id, texts and step count from a full stream", () => {
    const run = collectRun(SAMPLE);
    expect(run.session_id).toBe("ses_probe123");
    expect(run.texts).toEqual(["I created the file."]);
    expect(run.steps).toBe(1);
  });

  it("handles lines split across chunk boundaries", () => {
    const c = createRunCollector();
    const mid = Math.floor(SAMPLE.length / 2);
    c.push(SAMPLE.slice(0, mid));
    c.push(SAMPLE.slice(mid));
    const run = c.finish();
    expect(run.session_id).toBe("ses_probe123");
    expect(run.texts).toHaveLength(1);
    expect(run.steps).toBe(1);
  });

  it("ignores non-JSON noise and unknown event types", () => {
    const run = collectRun(`progress: thinking...\n{"type":"other","sessionID":"ses_x"}\n${SAMPLE}`);
    expect(run.session_id).toBe("ses_probe123"); // last session wins
    expect(run.texts).toEqual(["I created the file."]);
  });

  it("returns empty results for empty/garbage input", () => {
    expect(collectRun("").texts).toEqual([]);
    expect(collectRun("not json at all").steps).toBe(0);
  });
});

describe("splitVerification", () => {
  it("extracts the VERIFICATION line and keeps it out of the summary", () => {
    const { summary, verification } = splitVerification(
      'Done.\nCreated a.txt.\nVERIFICATION: read a.txt back — PASS',
    );
    expect(summary).toBe("Done.\nCreated a.txt.");
    expect(verification).toBe("read a.txt back — PASS");
  });

  it("is case-insensitive on the marker", () => {
    expect(splitVerification("x\nverification: checks pass").verification).toBe("checks pass");
  });

  it("keeps the LAST verification line when several appear", () => {
    const { verification } = splitVerification("VERIFICATION: first\nmore\nVERIFICATION: second — PASS");
    expect(verification).toBe("second — PASS");
  });

  it("returns empty verification when the agent never reported one", () => {
    const { summary, verification } = splitVerification("All done, trust me.");
    expect(summary).toBe("All done, trust me.");
    expect(verification).toBe("");
  });
});

describe("resolveExecutable (Windows shim handling)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-res-"));

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("passes through on non-Windows platforms", () => {
    expect(resolveExecutable("opencode", { platform: "linux", pathEnv: dir })).toEqual({
      bin: "opencode",
      binArgs: [],
    });
  });

  it("passes through absolute paths on any platform", () => {
    const abs = path.join(dir, "thing.exe");
    expect(resolveExecutable(abs, { platform: "win32" }).bin).toBe(abs);
  });

  it("resolves a direct .exe found on PATH", () => {
    const exe = path.join(dir, "direct-tool.exe");
    fs.writeFileSync(exe, "");
    const r = resolveExecutable("direct-tool", { platform: "win32", pathEnv: dir, pathExt: ".EXE;.CMD" });
    expect(r.bin.toLowerCase()).toBe(exe.toLowerCase()); // Windows paths are case-insensitive
    expect(r.binArgs).toEqual([]);
    fs.rmSync(exe);
  });

  it("parses an npm-style .cmd shim pointing at a real .exe", () => {
    fs.writeFileSync(path.join(dir, "real-target.exe"), "");
    fs.writeFileSync(
      path.join(dir, "shimtool.cmd"),
      `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\real-target.exe" %*\r\n`,
    );
    const r = resolveExecutable("shimtool", { platform: "win32", pathEnv: dir, pathExt: ".EXE;.CMD" });
    expect(r.bin).toBe(path.join(dir, "real-target.exe"));
    expect(r.binArgs).toEqual([]);
  });

  it("parses a .cmd shim pointing at a .js entry (runs under node)", () => {
    const js = path.join(dir, "entry.js");
    fs.writeFileSync(js, "");
    fs.writeFileSync(
      path.join(dir, "jstool.cmd"),
      `@ECHO off\r\n"%dp0%\\entry.js" %*\r\n`,
    );
    const r = resolveExecutable("jstool", { platform: "win32", pathEnv: dir, pathExt: ".CMD" });
    expect(r.bin).toBe(process.execPath);
    expect(r.binArgs).toEqual([js]);
  });

  it("returns the bare name when nothing is found (spawn error names it)", () => {
    const r = resolveExecutable("ghost-tool", { platform: "win32", pathEnv: dir, pathExt: ".EXE" });
    expect(r).toEqual({ bin: "ghost-tool", binArgs: [] });
  });
});

describe("runCommand (real stub processes)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-oc-"));
  const emit = (name: string, code: string) => fs.writeFileSync(path.join(dir, name), code);

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("captures stdout and exit code 0", async () => {
    emit("ok.js", `console.log('{"type":"text","part":{"type":"text","text":"hi"}}');`);
    const r = await runCommand(process.execPath, [path.join(dir, "ok.js")], { cwd: dir, timeoutMs: 10_000 });
    expect(r.code).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(r.out).toContain('"text":"hi"');
  });

  it("captures non-zero exit codes", async () => {
    emit("bad.js", `process.stderr.write('boom'); process.exit(3);`);
    const r = await runCommand(process.execPath, [path.join(dir, "bad.js")], { cwd: dir, timeoutMs: 10_000 });
    expect(r.code).toBe(3);
    expect(r.err).toContain("boom");
  });

  it("enforces the timeout on a hanging process", async () => {
    emit("hang.js", `setInterval(() => {}, 1000);`);
    const r = await runCommand(process.execPath, [path.join(dir, "hang.js")], { cwd: dir, timeoutMs: 400 });
    expect(r.timedOut).toBe(true);
    expect(r.ms).toBeLessThan(5_000);
  });

  it("reports a spawn error (missing binary) without throwing", async () => {
    const r = await runCommand("definitely-not-a-real-binary-xyz", [], { cwd: dir, timeoutMs: 1000 });
    expect(r.code).toBeNull();
    expect(r.err).toBeTruthy();
  });
});

describe("runOpencode (against a stub binary)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-opc-"));
  const stub = path.join(dir, "stub-opencode.js");

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("assembles a successful result: session, summary, verification", async () => {
    // Stub ignores opencode's argv and emits a realistic stream ending with VERIFICATION.
    fs.writeFileSync(
      stub,
      `console.log(${JSON.stringify(
        '{"type":"text","sessionID":"ses_stub1","part":{"type":"text","text":"Created hello.txt\\nVERIFICATION: file exists — PASS"}}\n' +
          '{"type":"step_finish","sessionID":"ses_stub1","part":{"type":"step-finish"}}',
      )});`,
    );
    const r = await runOpencode({
      prompt: "make a file",
      cwd: path.join(dir, "ws"),
      timeoutMs: 10_000,
      bin: process.execPath,
      binArgs: [stub],
    });
    expect(r.ok).toBe(true);
    expect(r.session_id).toBe("ses_stub1");
    expect(r.summary).toContain("Created hello.txt");
    expect(r.verification).toBe("file exists — PASS");
    expect(r.steps).toBe(1);
  }, 20_000);

  it("fails honestly when the process exits non-zero", async () => {
    fs.writeFileSync(stub, `process.stderr.write('auth failed'); process.exit(2);`);
    const r = await runOpencode({ prompt: "x", cwd: dir, timeoutMs: 10_000, bin: process.execPath, binArgs: [stub] });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("exited with code 2");
    expect(r.error).toContain("auth failed");
  }, 20_000);

  it("fails when the agent reports no verification line", async () => {
    fs.writeFileSync(stub, `console.log('{"type":"text","sessionID":"s","part":{"type":"text","text":"done, trust me"}}');`);
    const r = await runOpencode({ prompt: "x", cwd: dir, timeoutMs: 10_000, bin: process.execPath, binArgs: [stub] });
    expect(r.ok).toBe(true); // process succeeded…
    expect(r.verification).toBe(""); // …but no verification → server will refuse COMPLETED
  }, 20_000);
});
