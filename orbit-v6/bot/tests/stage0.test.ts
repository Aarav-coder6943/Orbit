// Stage 0 (ORBIT 6.0) — cron run ledger + LLM token budget.
//
// Two production defects are pinned here:
//   1. failures used to DELETE the claim (releaseRun), hiding missed
//      briefings/discoveries from cron_runs after the fact;
//   2. early returns / checkin paths never finished the claim, leaving rows
//      stuck at 'running' forever (Dec 24/25 checkin evidence).
// The fake DB below implements only the five SQL statements cronruns issues.

import { describe, it, expect } from "vitest";
import { claimRun, failRun, finishRun, failResult, type CronDb } from "../src/cronruns";
import { nextTokenBudget, CHAT_MAX_TOKENS, CRON_MAX_TOKENS, TOKEN_BUDGET_CAP } from "../src/llmBudget";

interface Row {
  job: string;
  day: string;
  result: string;
}

function fakeDb(): CronDb & { rows: Row[] } {
  const rows: Row[] = [];
  const db = {
    rows,
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO cron_runs")) {
                const [job, day] = params as [string, string];
                if (rows.some((r) => r.job === job && r.day === day)) return { meta: { changes: 0 } };
                rows.push({ job, day, result: "running" });
                return { meta: { changes: 1 } };
              }
              if (sql.includes("UPDATE cron_runs SET result")) {
                const [result, job, day] = params as [string, string, string];
                const row = rows.find((r) => r.job === job && r.day === day);
                if (!row) return { meta: { changes: 0 } };
                // failRun guards on result='running'; finishRun does not.
                if (sql.includes("result = 'running'") && row.result !== "running") {
                  return { meta: { changes: 0 } };
                }
                row.result = result;
                return { meta: { changes: 1 } };
              }
              if (sql.includes("LIKE 'failed:%'")) {
                const [job, day] = params as [string, string];
                const before = rows.length;
                for (let i = rows.length - 1; i >= 0; i--) {
                  const r = rows[i];
                  if (r.job === job && r.day === day && r.result.startsWith("failed: ")) rows.splice(i, 1);
                }
                return { meta: { changes: before - rows.length } };
              }
              if (sql.includes("DELETE FROM cron_runs")) {
                const [job, day] = params as [string, string];
                const before = rows.length;
                for (let i = rows.length - 1; i >= 0; i--) {
                  const r = rows[i];
                  if (r.job === job && r.day === day) rows.splice(i, 1);
                }
                return { meta: { changes: before - rows.length } };
              }
              throw new Error(`unexpected sql: ${sql}`);
            },
          };
        },
      };
    },
  };
  return db;
}

describe("claimRun", () => {
  it("claims a fresh day and blocks a duplicate fire", async () => {
    const db = fakeDb();
    expect(await claimRun(db, "briefing", "2026-12-26")).toBe(true);
    expect(await claimRun(db, "briefing", "2026-12-26")).toBe(false);
  });

  it("same job on different days are independent", async () => {
    const db = fakeDb();
    expect(await claimRun(db, "briefing", "2026-12-25")).toBe(true);
    expect(await claimRun(db, "briefing", "2026-12-26")).toBe(true);
  });

  it("force takes over an existing claim", async () => {
    const db = fakeDb();
    await claimRun(db, "discovery", "2026-12-26");
    expect(await claimRun(db, "discovery", "2026-12-26", true)).toBe(true);
  });

  it("a recorded failure does NOT block a same-day retry", async () => {
    const db = fakeDb();
    await claimRun(db, "discovery", "2026-12-26");
    await failRun(db, "discovery", "2026-12-26", "empty LLM response");
    expect(db.rows[0]?.result).toBe("failed: empty LLM response");
    // The retry must be able to claim — the old releaseRun() achieved this by
    // deleting the row, which also erased the evidence of the failure.
    expect(await claimRun(db, "discovery", "2026-12-26")).toBe(true);
    expect(db.rows[0]?.result).toBe("running");
  });

  it("a completed run still blocks a duplicate fire", async () => {
    const db = fakeDb();
    await claimRun(db, "briefing", "2026-12-26");
    await finishRun(db, "briefing", "2026-12-26", "sent");
    expect(await claimRun(db, "briefing", "2026-12-26")).toBe(false);
  });
});

describe("failRun", () => {
  it("records `failed: …` instead of deleting the claim", async () => {
    const db = fakeDb();
    await claimRun(db, "weekly", "2026-12-26");
    await failRun(db, "weekly", "2026-12-26", "openrouter 429");
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].result).toBe("failed: openrouter 429");
  });

  it("never clobbers a finished row back to failed", async () => {
    const db = fakeDb();
    await claimRun(db, "briefing", "2026-12-26");
    await finishRun(db, "briefing", "2026-12-26", "sent");
    await failRun(db, "briefing", "2026-12-26", "late error");
    expect(db.rows[0].result).toBe("sent");
  });

  it("records on a day that was never claimed without inventing a row", async () => {
    const db = fakeDb();
    await failRun(db, "proactive", "2026-12-26", "boom");
    expect(db.rows).toHaveLength(0);
  });
});

describe("finishRun", () => {
  it("overwrites running with the outcome", async () => {
    const db = fakeDb();
    await claimRun(db, "checkin", "2026-12-26");
    await finishRun(db, "checkin", "2026-12-26", "quiet");
    expect(db.rows[0].result).toBe("quiet");
  });

  it("the checkin path can record blocked/quiet/sent — no stuck 'running'", async () => {
    const db = fakeDb();
    for (const outcome of ["blocked: quiet_hours", "quiet", "sent"]) {
      db.rows.length = 0;
      await claimRun(db, "checkin", "2026-12-26");
      await finishRun(db, "checkin", "2026-12-26", outcome);
      expect(db.rows[0].result).toBe(outcome);
      expect(db.rows[0].result).not.toBe("running");
    }
  });
});

describe("failResult", () => {
  it("collapses whitespace", () => {
    expect(failResult("openrouter  500\n  timeout")).toBe("failed: openrouter 500 timeout");
  });

  it("falls back to unknown error for blank reasons", () => {
    expect(failResult("   ")).toBe("failed: unknown error");
  });

  it("caps the stored string", () => {
    expect(failResult("x".repeat(500)).length).toBeLessThanOrEqual(160);
    expect(failResult("x".repeat(500)).startsWith("failed: ")).toBe(true);
  });
});

describe("nextTokenBudget", () => {
  it("doubles the budget after a truncated generation", () => {
    expect(nextTokenBudget("length", CRON_MAX_TOKENS, false)).toBe(CRON_MAX_TOKENS * 2);
  });

  it("doubles the chat budget too", () => {
    expect(nextTokenBudget("length", CHAT_MAX_TOKENS, false)).toBe(CHAT_MAX_TOKENS * 2);
  });

  it("retries only once per model", () => {
    expect(nextTokenBudget("length", CRON_MAX_TOKENS, true)).toBeNull();
  });

  it("does not retry on other finish reasons", () => {
    expect(nextTokenBudget("stop", CRON_MAX_TOKENS, false)).toBeNull();
    expect(nextTokenBudget("content_filter", CRON_MAX_TOKENS, false)).toBeNull();
    expect(nextTokenBudget(undefined, CRON_MAX_TOKENS, false)).toBeNull();
  });

  it("never exceeds the cap", () => {
    expect(nextTokenBudget("length", TOKEN_BUDGET_CAP, false)).toBeNull();
    expect(nextTokenBudget("length", TOKEN_BUDGET_CAP / 2 + 1, false)).toBe(TOKEN_BUDGET_CAP);
  });
});
