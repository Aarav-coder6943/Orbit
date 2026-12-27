// Tests for the automation module (ORBIT 4.0 Phase 5) — GitHub dispatch
// builders, status mapping (never claim success unverified), n8n webhook
// contract, callback mapping, timeouts, command parsing, formatting.

import { describe, it, expect } from "vitest";
import {
  AUTO_TIMEOUT_MS,
  MAX_INPUTS,
  validateWorkflowFile,
  validateRef,
  validateEventType,
  parseInputs,
  parseJsonPayload,
  buildWorkflowDispatch,
  buildRepositoryDispatch,
  buildWorkflowsListUrl,
  buildRunStatusUrl,
  buildRunSearchUrl,
  withToken,
  mapGithubRun,
  runTimedOut,
  validateN8nPath,
  buildN8nUrl,
  buildN8nBody,
  n8nHeaders,
  mapCallbackStatus,
  parseAutoCommand,
  formatAutoHelp,
  formatAutoDispatched,
  formatAutoRuns,
  formatAutoDetail,
} from "../src/automation";

// ---------- Validation: GitHub ----------

describe("validateWorkflowFile", () => {
  it("accepts normal workflow file names", () => {
    for (const n of ["orbit-e2e.yml", "ci.yaml", "deploy_2.yml", "a-b.c.yml"]) {
      expect(validateWorkflowFile(n).ok, n).toBe(true);
    }
  });

  it("rejects path traversal and separators", () => {
    for (const n of ["../../secrets.yml", "a/b.yml", "..\\x.yml", "/etc/passwd.yml", ".github/workflows/ci.yml"]) {
      expect(validateWorkflowFile(n).ok, n).toBe(false);
    }
  });

  it("rejects non-yaml and empty names", () => {
    for (const n of ["", "ci.yml.bak", "script.sh", "noext", "..yml", "1.yml leading"]) {
      expect(validateWorkflowFile(n).ok, n).toBe(false);
    }
  });
});

describe("validateRef", () => {
  it("accepts branches, tags and shas", () => {
    for (const r of ["main", "develop", "v1.2.3", "feature/x-y", "abc123DEF"]) {
      expect(validateRef(r).ok, r).toBe(true);
    }
  });

  it("rejects traversal and control-ish refs", () => {
    for (const r of ["../main", "a..b", "main; rm -rf /", "a b", ""]) {
      expect(validateRef(r).ok, r).toBe(false);
    }
  });
});

describe("validateEventType", () => {
  it("accepts dotted event names", () => {
    expect(validateEventType("orbit.e2e").ok).toBe(true);
  });
  it("rejects spaces, slashes and empties", () => {
    for (const t of ["a b", "x/y", "", "-leading"]) {
      expect(validateEventType(t).ok, t).toBe(false);
    }
  });
});

describe("parseInputs", () => {
  it("parses key=value pairs", () => {
    const r = parseInputs(["note=hello", "count=3"]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.inputs).toEqual({ note: "hello", count: "3" });
  });

  it("allows = inside values", () => {
    const r = parseInputs(["query=a=b"]);
    expect(r.ok && r.inputs.query).toBe("a=b");
  });

  it("rejects missing key, bad keys, oversized values", () => {
    expect(parseInputs(["=v"]).ok).toBe(false);
    expect(parseInputs(["noequals"]).ok).toBe(false);
    expect(parseInputs(["bad key=v"]).ok).toBe(false);
    expect(parseInputs([`k=${"x".repeat(501)}`]).ok).toBe(false);
    expect(parseInputs(["k=with\u0000null"]).ok).toBe(false);
  });

  it("caps the number of inputs", () => {
    const many = Array.from({ length: MAX_INPUTS + 1 }, (_, i) => `k${i}=v`);
    expect(parseInputs(many).ok).toBe(false);
  });
});

describe("parseJsonPayload", () => {
  it("accepts absent/empty and scalar-valued objects", () => {
    expect(parseJsonPayload(undefined)).toEqual({ ok: true, payload: {} });
    expect(parseJsonPayload("")).toEqual({ ok: true, payload: {} });
    const r = parseJsonPayload('{"a":1,"b":"x","c":null,"d":true}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.payload).toEqual({ a: 1, b: "x", c: null, d: true });
  });

  it("rejects arrays, scalars, nested objects and bad JSON", () => {
    expect(parseJsonPayload("[1,2]").ok).toBe(false);
    expect(parseJsonPayload("42").ok).toBe(false);
    expect(parseJsonPayload('{"a":{"b":1}}').ok).toBe(false);
    expect(parseJsonPayload("{not json").ok).toBe(false);
    expect(parseJsonPayload(`{"k":"${"x".repeat(5000)}"}`).ok).toBe(false);
  });
});

// ---------- Request builders ----------

describe("buildWorkflowDispatch", () => {
  it("targets the workflow file endpoint with ref + inputs", () => {
    const { url, init } = buildWorkflowDispatch("o/r", "orbit-e2e.yml", "main", { note: "hi" });
    expect(url).toBe("https://api.github.com/repos/o/r/actions/workflows/orbit-e2e.yml/dispatches");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ ref: "main", inputs: { note: "hi" } });
  });

  it("encodes the file name (no raw traversal in the URL)", () => {
    const { url } = buildWorkflowDispatch("o/r", "..%2Fevil.yml", "main", {});
    expect(url).toContain("..%252Fevil.yml"); // encodeURIComponent double-encodes
    expect(url).not.toContain("/actions/workflows/../");
  });
});

describe("buildRepositoryDispatch", () => {
  it("targets /repos/{repo}/dispatches with event_type + client_payload", () => {
    const { url, init } = buildRepositoryDispatch("o/r", "orbit.e2e", { a: 1 });
    expect(url).toBe("https://api.github.com/repos/o/r/dispatches");
    expect(JSON.parse(String(init.body))).toEqual({ event_type: "orbit.e2e", client_payload: { a: 1 } });
  });
});

describe("GitHub URL builders", () => {
  it("list and status URLs", () => {
    expect(buildWorkflowsListUrl("o/r")).toBe("https://api.github.com/repos/o/r/actions/workflows?per_page=30");
    expect(buildRunStatusUrl("o/r", "12345")).toBe("https://api.github.com/repos/o/r/actions/runs/12345");
  });

  it("run id must be numeric", () => {
    expect(() => buildRunStatusUrl("o/r", "../../x")).toThrow(/invalid run id/);
    expect(() => buildRunStatusUrl("o/r", "abc")).toThrow(/invalid run id/);
  });

  it("run search filters by event and an ISO-8601 window", () => {
    const url = buildRunSearchUrl("o/r", "workflow_dispatch", "2026-12-08T10:00:00Z");
    expect(url).toContain("event=workflow_dispatch");
    expect(url).toContain("created=>2026-12-08T09:59:00.000Z"); // ISO, never unix
    expect(url).not.toMatch(/created=>\d{10}/);
  });
});

describe("withToken", () => {
  it("adds a bearer token without mutating the original headers", () => {
    const init = { method: "POST", headers: { "content-type": "application/json" } };
    const out = withToken(init, "tok");
    expect((out.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(out.method).toBe("POST");
  });
});

// ---------- Status mapping (the "never claim success" rule) ----------

describe("mapGithubRun", () => {
  it("only an observed success conclusion becomes COMPLETED", () => {
    const m = mapGithubRun({ status: "completed", conclusion: "success" });
    expect(m.status).toBe("COMPLETED");
    expect(m.detail).toContain("verified");
  });

  it("every other terminal conclusion is FAILED", () => {
    for (const c of ["failure", "cancelled", "timed_out", "neutral", "skipped", "stale", "startup_failure", "action_required", null]) {
      const m = mapGithubRun({ status: "completed", conclusion: c });
      expect(m.status, String(c)).toBe("FAILED");
      expect(m.conclusion).toBe(c ?? "unknown");
    }
  });

  it("in-progress stays RUNNING", () => {
    expect(mapGithubRun({ status: "in_progress" }).status).toBe("RUNNING");
  });

  it("queued-family stays DISPATCHED", () => {
    for (const s of ["queued", "waiting", "pending", "requested", "waiting_for_requester"]) {
      expect(mapGithubRun({ status: s }).status, s).toBe("DISPATCHED");
    }
  });

  it("unknown statuses degrade to RUNNING (poll again), never COMPLETED", () => {
    const m = mapGithubRun({ status: "weird_future_status" });
    expect(m.status).toBe("RUNNING");
    expect(mapGithubRun({}).status).toBe("RUNNING");
  });
});

describe("runTimedOut", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  it("not timed out inside the window, timed out after it", () => {
    expect(runTimedOut("2026-12-08T07:00:00Z", now)).toBe(false); // 5h < 6h
    expect(runTimedOut("2026-12-08T05:59:00Z", now)).toBe(true); // ≥6h
    expect(runTimedOut("2026-12-08T05:00:00Z", now, 4 * 3600_000)).toBe(true);
  });
  it("unparseable timestamps time out (fail safe)", () => {
    expect(runTimedOut("not-a-date", now)).toBe(true);
  });
  it("default window is 6 hours", () => {
    expect(AUTO_TIMEOUT_MS).toBe(6 * 3600_000);
  });
});

// ---------- n8n contract ----------

describe("validateN8nPath", () => {
  it("accepts simple webhook paths", () => {
    for (const p of ["demo", "orbit-sync", "team/ingest"]) {
      expect(validateN8nPath(p).ok, p).toBe(true);
    }
  });
  it("rejects traversal, double slashes and junk", () => {
    for (const p of ["../x", "a//b", "/abs", "a b", "a\u0000b", "", "-lead"]) {
      expect(validateN8nPath(p).ok, p).toBe(false);
    }
  });
});

describe("buildN8nUrl", () => {
  it("appends /webhook/<path> and normalizes trailing slashes", () => {
    expect(buildN8nUrl("https://n8n.example.com/", "demo")).toBe("https://n8n.example.com/webhook/demo");
    expect(buildN8nUrl("https://n8n.example.com", "/demo")).toBe("https://n8n.example.com/webhook/demo");
  });
});

describe("n8n dispatch contract", () => {
  it("body carries the run id for callbacks", () => {
    const body = JSON.parse(buildN8nBody("orbit-auto-0007", { a: 1 }));
    expect(body.orbit_run).toBe("orbit-auto-0007");
    expect(body.payload).toEqual({ a: 1 });
  });

  it("headers carry shared token + run id", () => {
    const h = n8nHeaders("secret-token", "orbit-auto-0007");
    expect(h["x-orbit-token"]).toBe("secret-token");
    expect(h["x-orbit-run"]).toBe("orbit-auto-0007");
    expect(h["content-type"]).toBe("application/json");
  });
});

describe("mapCallbackStatus", () => {
  it("maps success-family to COMPLETED", () => {
    for (const s of ["success", "ok", "completed", "SUCCESS"]) {
      expect(mapCallbackStatus(s)?.status, s).toBe("COMPLETED");
    }
  });
  it("maps failure-family to FAILED", () => {
    for (const s of ["failure", "failed", "error", "cancelled"]) {
      expect(mapCallbackStatus(s)?.status, s).toBe("FAILED");
    }
  });
  it("refuses unknown statuses (never guess)", () => {
    expect(mapCallbackStatus("maybe")).toBeNull();
    expect(mapCallbackStatus("")).toBeNull();
  });
});

// ---------- Command parsing ----------

describe("parseAutoCommand", () => {
  it("bare /auto and help", () => {
    expect(parseAutoCommand("/auto")).toEqual({ cmd: "help" });
    expect(parseAutoCommand("/auto help")).toEqual({ cmd: "help" });
  });

  it("runs + gh list", () => {
    expect(parseAutoCommand("/auto runs")).toEqual({ cmd: "runs" });
    expect(parseAutoCommand("/auto gh list")).toEqual({ cmd: "gh_list" });
  });

  it("gh dispatch with default ref main", () => {
    expect(parseAutoCommand("/auto gh orbit-e2e.yml")).toEqual({
      cmd: "gh", file: "orbit-e2e.yml", ref: "main", inputs: {},
    });
  });

  it("gh dispatch with explicit ref and inputs", () => {
    const c = parseAutoCommand("/auto gh orbit-e2e.yml develop note=hello count=2");
    expect(c).toEqual({ cmd: "gh", file: "orbit-e2e.yml", ref: "develop", inputs: { note: "hello", count: "2" } });
  });

  it("ref-looking argument is treated as a ref, key=value as input", () => {
    const c = parseAutoCommand("/auto gh ci.yml v1.2.3 k=v");
    expect(c).toEqual({ cmd: "gh", file: "ci.yml", ref: "v1.2.3", inputs: { k: "v" } });
  });

  it("rejects bad workflow names, refs and inputs at parse time", () => {
    expect(parseAutoCommand("/auto gh ../../x.yml").cmd).toBe("error");
    expect(parseAutoCommand("/auto gh ci.yml main;rm -rf /").cmd).toBe("error");
    expect(parseAutoCommand("/auto gh ci.yml main badinput").cmd).toBe("error");
    expect(parseAutoCommand("/auto gh").cmd).toBe("error");
  });

  it("gh-event with and without payload", () => {
    expect(parseAutoCommand("/auto gh-event orbit.e2e")).toEqual({ cmd: "gh_event", event: "orbit.e2e", payload: {} });
    expect(parseAutoCommand('/auto gh-event orbit.e2e {"a":1}')).toEqual({
      cmd: "gh_event", event: "orbit.e2e", payload: { a: 1 },
    });
    expect(parseAutoCommand("/auto gh-event bad event").cmd).toBe("error");
  });

  it("n8n with and without payload", () => {
    expect(parseAutoCommand("/auto n8n demo")).toEqual({ cmd: "n8n", path: "demo", payload: {} });
    expect(parseAutoCommand('/auto n8n demo {"x":"y"}')).toEqual({ cmd: "n8n", path: "demo", payload: { x: "y" } });
    expect(parseAutoCommand("/auto n8n ../evil").cmd).toBe("error");
  });

  it("run detail requires a valid run id", () => {
    expect(parseAutoCommand("/auto run orbit-auto-0003")).toEqual({ cmd: "detail", id: "orbit-auto-0003" });
    expect(parseAutoCommand("/auto run orbit-auto-run-0003")).toEqual({ cmd: "detail", id: "orbit-auto-run-0003" });
    expect(parseAutoCommand("/auto run x").cmd).toBe("error");
    expect(parseAutoCommand("/auto run").cmd).toBe("error");
  });

  it("unknown subcommand → error", () => {
    expect(parseAutoCommand("/auto nuke").cmd).toBe("error");
  });
});

// ---------- Formatting ----------

describe("formatting", () => {
  it("help lists every command and the verification rule", () => {
    const h = formatAutoHelp();
    expect(h).toContain("/auto gh");
    expect(h).toContain("/auto n8n");
    expect(h).toContain("/auto runs");
    expect(h).toContain("COMPLETED is only");
  });

  it("dispatched message includes run id and status command", () => {
    const t = formatAutoDispatched({ id: "orbit-auto-0001", kind: "github", target: "orbit-e2e.yml" });
    expect(t).toContain("orbit-auto-0001");
    expect(t).toContain("orbit-e2e.yml");
    expect(t).toContain("/auto run orbit-auto-0001");
  });

  it("dispatched message labels n8n and repository_dispatch", () => {
    expect(formatAutoDispatched({ id: "x", kind: "n8n", target: "demo" })).toContain("/webhook/demo");
    expect(formatAutoDispatched({ id: "x", kind: "github_event", target: "evt" })).toContain("repository_dispatch");
  });

  it("empty runs list teaches the entry points", () => {
    const t = formatAutoRuns([], Date.now());
    expect(t).toContain("/auto gh list");
    expect(t).toContain("/auto n8n");
  });

  it("runs list shows status markers and age", () => {
    const now = Date.now();
    const t = formatAutoRuns(
      [
        { id: "orbit-auto-0001", kind: "github", target: "ci.yml", status: "COMPLETED", conclusion: "success", dispatched_at: new Date(now - 120_000).toISOString() },
        { id: "orbit-auto-0002", kind: "github", target: "ci.yml", status: "FAILED", conclusion: "failure", dispatched_at: new Date(now - 300_000).toISOString() },
        { id: "orbit-auto-0003", kind: "n8n", target: "demo", status: "DISPATCHED", conclusion: null, dispatched_at: new Date(now - 60_000).toISOString() },
      ],
      now,
    );
    expect(t).toContain("COMPLETED ✓");
    expect(t).toContain("FAILED ✗ (failure)");
    expect(t).toContain("DISPATCHED");
    expect(t).toContain("2m ago");
  });

  it("detail shows external id, timing and n8n callback hint", () => {
    const base = {
      id: "orbit-auto-0005",
      kind: "n8n" as const,
      target: "demo",
      external_id: null,
      status: "DISPATCHED" as const,
      conclusion: null,
      request_json: "{}",
      detail: "awaiting n8n callback",
      chat_id: 1,
      requested_by: "telegram:1",
      dispatched_at: new Date().toISOString(),
      finished_at: null,
    };
    const t = formatAutoDetail(base, Date.now(), "awaiting n8n callback");
    expect(t).toContain("orbit-auto-0005");
    expect(t).toContain("external id: not yet resolved");
    expect(t).toContain("/internal/n8n-callback");
    const done = formatAutoDetail({ ...base, status: "COMPLETED", finished_at: new Date().toISOString() }, Date.now());
    expect(done).toContain("finished:");
  });
});
