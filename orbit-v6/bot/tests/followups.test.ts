// Tests for the follow-up engine (v3 Phase 4) — pure selection logic.

import { describe, it, expect } from "vitest";
import { inQuiet, selectFollowups, composeFollowupMessage, type FollowupTarget } from "../src/followups";

const DAY = "2026-12-06";
const QUIET = { start: 21 * 60, end: 7 * 60 }; // 21:00 → 07:00

const base = {
  day: DAY,
  nowMinutes: 18 * 60, // 18:00 — outside quiet
  quiet: QUIET,
  maxItems: 5,
  sent: new Set<string>(),
  overdue: [] as FollowupTarget[],
  dueToday: [] as FollowupTarget[],
  doneToday: new Set<string>(),
  drift: [] as FollowupTarget[],
  stale: [] as FollowupTarget[],
  postponeThreshold: 3,
};

const tgt = (over: Partial<FollowupTarget> = {}): FollowupTarget => ({
  id: "orbit-commitment-0001",
  body: "Physics hw",
  ...over,
});

describe("inQuiet", () => {
  it("normal window", () => {
    const q = { start: 9 * 60, end: 17 * 60 };
    expect(inQuiet(8 * 60, q)).toBe(false);
    expect(inQuiet(12 * 60, q)).toBe(true);
    expect(inQuiet(17 * 60, q)).toBe(false);
  });

  it("wrapping window (21:00 → 07:00)", () => {
    expect(inQuiet(22 * 60, QUIET)).toBe(true);
    expect(inQuiet(2 * 60, QUIET)).toBe(true);
    expect(inQuiet(7 * 60, QUIET)).toBe(false);
    expect(inQuiet(12 * 60, QUIET)).toBe(false);
    expect(inQuiet(21 * 60 - 1, QUIET)).toBe(false);
  });

  it("start == end means no quiet hours", () => {
    expect(inQuiet(12 * 60, { start: 600, end: 600 })).toBe(false);
  });
});

describe("selectFollowups", () => {
  it("suppresses everything inside quiet hours", () => {
    const items = selectFollowups({ ...base, nowMinutes: 23 * 60, overdue: [tgt()] });
    expect(items).toHaveLength(0);
  });

  it("picks overdue with a reschedule offer", () => {
    const items = selectFollowups({ ...base, overdue: [tgt({ due_date: "2026-12-04" })] });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("overdue");
    expect(items[0].line).toContain("overdue since 2026-12-04");
    expect(items[0].line).toContain("reschedule");
  });

  it("never nudges about tasks completed today", () => {
    const items = selectFollowups({
      ...base,
      dueToday: [tgt()],
      doneToday: new Set(["orbit-commitment-0001"]),
    });
    expect(items).toHaveLength(0);
  });

  it("one follow-up per target: overdue beats due_today", () => {
    const items = selectFollowups({
      ...base,
      overdue: [tgt({ due_date: "2026-12-01" })],
      dueToday: [tgt()],
    });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("overdue");
  });

  it("skips targets already in today's ledger (idempotent)", () => {
    const items = selectFollowups({
      ...base,
      overdue: [tgt({ due_date: "2026-12-01" })],
      sent: new Set([`orbit-commitment-0001:overdue:${DAY}`]),
    });
    expect(items).toHaveLength(0);
  });

  it("drift only fires at the postpone threshold", () => {
    const below = selectFollowups({ ...base, drift: [tgt({ postponeCount: 2 })] });
    expect(below).toHaveLength(0);
    const at = selectFollowups({ ...base, drift: [tgt({ postponeCount: 3 })] });
    expect(at).toHaveLength(1);
    expect(at[0].kind).toBe("drift");
    expect(at[0].line).toContain("postponed 3×");
  });

  it("stale only fires after 30 days", () => {
    expect(selectFollowups({ ...base, stale: [tgt({ ageDays: 29 })] })).toHaveLength(0);
    const hit = selectFollowups({ ...base, stale: [tgt({ ageDays: 45 })] });
    expect(hit).toHaveLength(1);
    expect(hit[0].line).toContain("untouched for 45d");
  });

  it("caps at maxItems with overdue first", () => {
    const items = selectFollowups({
      ...base,
      maxItems: 2,
      stale: [tgt({ id: "s1", ageDays: 40 }), tgt({ id: "s2", ageDays: 41 }), tgt({ id: "s3", ageDays: 42 })],
      overdue: [tgt({ id: "o1", due_date: "2026-12-01" })],
    });
    expect(items).toHaveLength(2);
    expect(items[0].kind).toBe("overdue");
    expect(items[1].target_id).toBe("s1");
  });
});

describe("composeFollowupMessage", () => {
  it("batches items into one digest with an action prompt", () => {
    const items = selectFollowups({ ...base, overdue: [tgt({ due_date: "2026-12-04" })] });
    const msg = composeFollowupMessage(items, DAY);
    expect(msg).toContain(`Follow-up — ${DAY}`);
    expect(msg).toContain("overdue since 2026-12-04");
    expect(msg).toContain("Reply with what happened");
  });
});
