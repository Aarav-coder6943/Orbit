// ORBIT 6.0 Stage 8 — watchtower incidents (P7, decision D7).
//
// Pins: GitHub auth header + rate-limit classification (the 403 root
// cause), the one-alert-per-incident gate (recurrences are log-only),
// the single recovery notice, sweep-level alert grouping, and the
// /watch diag diagnostic.

import { describe, it, expect } from "vitest";
import {
  RATE_LIMIT_PREFIX,
  classifyWatchError,
  composeSweepAlerts,
  decideRecovery,
  failureStateAfter,
  fetchGithubState,
  formatRecoveryNotice,
  formatWatchDiag,
  parseWatchCommand,
  runMonitorCheck,
  shouldOpenIncident,
  SWEEP_GROUP_MIN,
  type CheckDeps,
  type MonitorInput,
  type PendingWatchAlert,
} from "../src/watchtower";

// ---------- helpers ----------

function monitor(over: Partial<MonitorInput> = {}): MonitorInput {
  return {
    type: "url",
    target: "https://example.com/page",
    config: {},
    last_hash: null,
    last_alert_at: null,
    now: Date.parse("2026-12-28T10:00:00Z"),
    ...over,
  };
}

/** deps whose fetchFn records the headers it was called with. */
function capturingDeps(
  respond: () => Response,
  opts: { githubToken?: string } = {},
): CheckDeps & { seen: Array<Record<string, string>> } {
  const seen: Array<Record<string, string>> = [];
  return {
    seen,
    githubToken: opts.githubToken,
    fetchFn: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ ...((init?.headers ?? {}) as Record<string, string>) });
      return respond();
    }) as typeof fetch,
    dohResolve: async () => ["93.184.216.34"],
  };
}

const NOW = Date.parse("2026-12-28T10:00:00Z");

// ---------- GitHub auth (root-cause fix) ----------

describe("fetchGithubState — authentication", () => {
  it("sends Authorization when a token is configured", async () => {
    const d = capturingDeps(() => new Response("{}", { status: 404 }), { githubToken: "tok_abc" });
    await expect(fetchGithubState("x/y", "release", d)).rejects.toThrow();
    expect(d.seen[0].authorization).toBe("Bearer tok_abc");
  });

  it("sends NO Authorization without a token (headers stay clean)", async () => {
    const d = capturingDeps(() => new Response("{}", { status: 404 }));
    await expect(fetchGithubState("x/y", "release", d)).rejects.toThrow();
    expect(d.seen[0].authorization).toBeUndefined();
  });
});

describe("fetchGithubState — rate limits are never incidents", () => {
  it("429 → canonical rate_limited detail with reset time", async () => {
    const d = capturingDeps(
      () =>
        new Response("slow down", {
          status: 429,
          headers: { "retry-after": "120", "x-ratelimit-reset": "1798519200" },
        }),
      { githubToken: "t" },
    );
    await expect(fetchGithubState("x/y", "commit", d)).rejects.toThrow(
      /^rate_limited: GitHub API HTTP 429/,
    );
  });

  it("403 with x-ratelimit-remaining: 0 → rate_limited (the Dec-25 403 loop)", async () => {
    const d = capturingDeps(
      () => new Response("quota", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
      { githubToken: "t" },
    );
    await expect(fetchGithubState("x/y", "commit", d)).rejects.toThrow(/^rate_limited: GitHub API HTTP 403/);
  });

  it("403 WITHOUT exhausted quota → plain error (a real incident)", async () => {
    const d = capturingDeps(
      () => new Response("forbidden", { status: 403, headers: { "x-ratelimit-remaining": "42" } }),
      { githubToken: "t" },
    );
    await expect(fetchGithubState("x/y", "commit", d)).rejects.toThrow("GitHub API HTTP 403");
    await expect(fetchGithubState("x/y", "commit", d)).rejects.not.toThrow(/^rate_limited/);
  });

  it("404 semantics unchanged", async () => {
    const d = capturingDeps(() => new Response("{}", { status: 404 }));
    await expect(fetchGithubState("x/y", "release", d)).rejects.toThrow(/no releases/);
    await expect(fetchGithubState("x/y", "commit", d)).rejects.toThrow(/not found or empty/);
  });
});

// ---------- classification + incident gates ----------

describe("classifyWatchError", () => {
  it("canonical prefix and HTTP 429 are rate limits", () => {
    expect(classifyWatchError(`${RATE_LIMIT_PREFIX} GitHub API HTTP 403`)).toBe("rate_limited");
    expect(classifyWatchError("fetch failed: HTTP 429")).toBe("rate_limited");
  });
  it("a plain 403 is a real incident", () => {
    expect(classifyWatchError("GitHub API HTTP 403")).toBe("incident");
    expect(classifyWatchError("GitHub API HTTP 500")).toBe("incident");
    expect(classifyWatchError("TLS handshake failed")).toBe("incident");
  });
});

describe("shouldOpenIncident (one alert per incident)", () => {
  it("rate limits never open an incident", () => {
    expect(
      shouldOpenIncident({ failStreak: 9, incidentAlertedAt: null, detail: `${RATE_LIMIT_PREFIX} x` }),
    ).toBe(false);
  });
  it("the first failure (blip) stays silent", () => {
    expect(shouldOpenIncident({ failStreak: 1, incidentAlertedAt: null, detail: "HTTP 500" })).toBe(false);
  });
  it("the 2nd consecutive failure opens + alerts once", () => {
    expect(shouldOpenIncident({ failStreak: 2, incidentAlertedAt: null, detail: "HTTP 500" })).toBe(true);
  });
  it("recurrences of an announced incident never alert again (the 403 fix)", () => {
    expect(
      shouldOpenIncident({
        failStreak: 15,
        incidentAlertedAt: "2026-12-28T01:00:00.000Z",
        detail: "GitHub API HTTP 403",
      }),
    ).toBe(false);
  });
});

describe("failureStateAfter", () => {
  it("real failures open 'failing'", () => {
    expect(failureStateAfter("ok", "HTTP 500")).toBe("failing");
    expect(failureStateAfter("rate_limited", "HTTP 500")).toBe("failing");
  });
  it("rate limits are log-only state — unless an incident is already open", () => {
    expect(failureStateAfter("ok", `${RATE_LIMIT_PREFIX} x`)).toBe("rate_limited");
    expect(failureStateAfter("failing", `${RATE_LIMIT_PREFIX} x`)).toBe("failing");
    expect(failureStateAfter("rate_limited", `${RATE_LIMIT_PREFIX} x`)).toBe("rate_limited");
  });
});

describe("decideRecovery (exactly one recovery notice)", () => {
  it("an ANNOUNCED incident recovers with a notice, once", () => {
    const d = decideRecovery({ current: "failing", alertedAt: "2026-12-28T01:00:00Z", recoveryNotified: false });
    expect(d).toEqual({ notify: true, state: "ok" });
    const again = decideRecovery({ current: "failing", alertedAt: "2026-12-28T01:00:00Z", recoveryNotified: true });
    expect(again.notify).toBe(false);
  });
  it("an unannounced blip recovers silently", () => {
    expect(decideRecovery({ current: "failing", alertedAt: null, recoveryNotified: false }).notify).toBe(false);
  });
  it("rate-limited and healthy states recover silently and end 'ok'", () => {
    expect(decideRecovery({ current: "rate_limited", alertedAt: null, recoveryNotified: false })).toEqual({
      notify: false,
      state: "ok",
    });
    expect(decideRecovery({ current: "ok", alertedAt: null, recoveryNotified: false })).toEqual({
      notify: false,
      state: "ok",
    });
  });
});

// ---------- end-to-end announce gate through runMonitorCheck ----------

describe("runMonitorCheck — incident announce gate (D7)", () => {
  const failing = () => (async () => new Response("nope", { status: 503 })) as typeof fetch;
  const deps: CheckDeps = { fetchFn: failing(), dohResolve: async () => ["93.184.216.34"] };

  it("2nd failure with no prior incident alert → announced", async () => {
    const out = await runMonitorCheck(monitor({ fail_streak: 1, now: NOW }), deps);
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.announce).toBe(true);
  });

  it("recurrence after the one incident alert → NOT announced (log-only)", async () => {
    const out = await runMonitorCheck(
      monitor({ fail_streak: 15, incident_alerted_at: "2026-12-28T01:00:00.000Z", now: NOW }),
      deps,
    );
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.announce).toBe(false);
  });

  it("a rate-limited failure → NOT announced, ever", async () => {
    const rl: CheckDeps = {
      fetchFn: (async () => new Response("quota", { status: 429 })) as typeof fetch,
      dohResolve: async () => ["93.184.216.34"],
    };
    for (const fail_streak of [1, 2, 20]) {
      const out = await runMonitorCheck(monitor({ fail_streak, now: NOW }), rl);
      expect(out.kind).toBe("error");
      if (out.kind === "error") {
        expect(out.announce).toBe(false);
        expect(out.detail.startsWith(RATE_LIMIT_PREFIX) || /HTTP 429/.test(out.detail)).toBe(true);
      }
    }
  });

  it("the 6h spacing floor from T12 still applies under the incident gate", async () => {
    const out = await runMonitorCheck(
      monitor({ fail_streak: 5, incident_alerted_at: null, last_alert_at: "2026-12-28T09:30:00.000Z", now: NOW }),
      deps,
    );
    expect(out.kind).toBe("error");
    if (out.kind === "error") expect(out.announce).toBe(false); // 30m < 6h
  });
});

// ---------- sweep grouping ----------

function pend(id: string, kind: PendingWatchAlert["kind"]): PendingWatchAlert {
  return { id, type: "url", target: `https://example.com/${id}`, kind, text: `msg for ${id}` };
}

describe("composeSweepAlerts (D7 — one message per sweep-level failure)", () => {
  it("changed alerts NEVER group — each is distinct content", () => {
    const out = composeSweepAlerts([pend("a", "changed"), pend("b", "changed"), pend("c", "changed")]);
    expect(out).toHaveLength(3);
  });

  it(`fewer than ${SWEEP_GROUP_MIN} errors pass through individually`, () => {
    const out = composeSweepAlerts([pend("orbit-mon-0001", "error"), pend("orbit-mon-0002", "error")]);
    expect(out).toEqual(["msg for orbit-mon-0001", "msg for orbit-mon-0002"]);
  });

  it(`${SWEEP_GROUP_MIN}+ errors collapse into ONE grouped message with all IDs`, () => {
    const out = composeSweepAlerts([
      pend("orbit-mon-0001", "error"),
      pend("orbit-mon-0002", "error"),
      pend("orbit-mon-0003", "error"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("3 monitors failing");
    expect(out[0]).toContain("orbit-mon-0001");
    expect(out[0]).toContain("orbit-mon-0003");
    expect(out[0]).toContain("/watch diag"); // diagnostic path stated
    expect(out[0]).toContain("Checks continue on schedule"); // monitoring never disabled
  });

  it("recoveries group the same way; mixed sweeps keep changed separate", () => {
    const out = composeSweepAlerts([
      pend("a", "changed"),
      pend("x", "recovery"),
      pend("y", "recovery"),
      pend("z", "recovery"),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe("msg for a");
    expect(out[1]).toContain("3 monitors recovered together");
  });

  it("empty input → no messages", () => {
    expect(composeSweepAlerts([])).toEqual([]);
  });
});

// ---------- recovery notice + diagnostics ----------

describe("formatRecoveryNotice", () => {
  it("states recovery, target, and the prior failure", () => {
    const t = formatRecoveryNotice(
      { id: "orbit-mon-0002", type: "github", target: "owner/repo" },
      "GitHub API HTTP 403",
    );
    expect(t).toContain("orbit-mon-0002");
    expect(t).toContain("owner/repo");
    expect(t).toContain("GitHub API HTTP 403");
    expect(t).toContain("Back up");
  });
  it("works without a recorded error", () => {
    const t = formatRecoveryNotice({ id: "m1", type: "url", target: "https://x.com" }, null);
    expect(t).not.toContain("It was failing");
  });
});

describe("formatWatchDiag (P7 diagnostic)", () => {
  const row = {
    id: "orbit-mon-0002",
    type: "github" as const,
    target: "owner/repo",
    status: "active",
    incident_state: "failing",
    fail_streak: 15,
    last_error_detail: "GitHub API HTTP 403",
    incident_alerted_at: "2026-12-28T01:00:00.000Z",
    recovery_notified: 0,
    last_check_at: "2026-12-28T09:55:00.000Z",
    last_alert_at: "2026-12-28T01:00:00.000Z",
  };

  it("shows incident state, streak, last error, and the one alert time", () => {
    const t = formatWatchDiag([row], NOW);
    expect(t).toContain("failing — incident open, one alert sent");
    expect(t).toContain("GitHub API HTTP 403");
    expect(t).toContain("last check:");
    expect(t).toContain("status: active");
  });

  it("explicitly states monitoring is never disabled", () => {
    expect(formatWatchDiag([row], NOW)).toContain("Checks always run on schedule");
  });

  it("rate_limited rows are labelled log-only", () => {
    const t = formatWatchDiag([{ ...row, incident_state: "rate_limited", fail_streak: 3 }], NOW);
    expect(t).toContain("rate_limited — log-only");
  });

  it("unannounced blips say so", () => {
    const t = formatWatchDiag([{ ...row, incident_alerted_at: null }], NOW);
    expect(t).toContain("no alert yet (blips stay silent)");
    expect(t).not.toContain("recovery notice: sent");
  });

  it("a sent recovery notice is visible", () => {
    const t = formatWatchDiag([{ ...row, recovery_notified: 1 }], NOW);
    expect(t).toContain("recovery notice: sent");
  });

  it("empty monitor list points at /watch url", () => {
    expect(formatWatchDiag([], NOW)).toContain("/watch url");
  });
});

// ---------- command parsing ----------

describe("parseWatchCommand — diag", () => {
  it("/watch diag → all monitors", () => {
    expect(parseWatchCommand("/watch diag")).toEqual({ cmd: "diag", id: undefined });
  });
  it("/watch diag <id> → one monitor", () => {
    expect(parseWatchCommand("/watch diag orbit-mon-0002")).toEqual({ cmd: "diag", id: "orbit-mon-0002" });
  });
  it("a malformed id is rejected with usage", () => {
    const r = parseWatchCommand("/watch diag not-an-id");
    expect(r.cmd).toBe("error");
  });
  it("other subcommands still parse (no regression)", () => {
    expect(parseWatchCommand("/watch list").cmd).toBe("list");
    expect(parseWatchCommand("/watch pause orbit-mon-0001")).toEqual({ cmd: "pause", id: "orbit-mon-0001" });
    expect(parseWatchCommand("/watch set orbit-mon-0001 cooldown=30")).toEqual({
      cmd: "set",
      id: "orbit-mon-0001",
      cooldown_m: 30,
    });
  });
});
