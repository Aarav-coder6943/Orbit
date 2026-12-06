// Tests for smart-capture validation + personal analytics (v3 Phase 5).

import { describe, it, expect } from "vitest";
import {
  validateCapture,
  plannedVsCompleted,
  priorityDistribution,
  effortAccuracy,
  completionByWeekday,
  composeStats,
} from "../src/analytics";

describe("validateCapture", () => {
  it("accepts a clean explicit capture", () => {
    expect(validateCapture({ category: "task", basis: "explicit", due_date: "2026-12-20" })).toBeNull();
    expect(validateCapture({})).toBeNull();
    expect(validateCapture({ category: "reference", basis: "inferred" })).toBeNull(); // basis alone is fine
  });

  it("rejects unknown categories", () => {
    expect(validateCapture({ category: "grocery" })).toContain("category must be one of");
  });

  it("rejects unknown basis", () => {
    expect(validateCapture({ basis: "maybe" })).toContain("basis must be explicit or inferred");
  });

  it("rejects malformed dates", () => {
    expect(validateCapture({ due_date: "tomorrow" })).toContain("YYYY-MM-DD");
    expect(validateCapture({ due_date: "20/12/2026" })).toContain("YYYY-MM-DD");
  });

  it("hard-blocks deadlines inferred from context", () => {
    expect(validateCapture({ due_date: "2026-12-20", basis: "inferred" })).toContain("inferred");
    expect(validateCapture({ due_date: "2026-12-20", basis: "inferred" })).toContain("ask the user");
  });

  it("hard-blocks inferred effort figures", () => {
    expect(validateCapture({ effort_minutes: 90, basis: "inferred" })).toContain("inferred effort");
  });

  it("validates effort bounds", () => {
    expect(validateCapture({ effort_minutes: -5 })).toContain("effort_minutes");
    expect(validateCapture({ effort_minutes: 0 })).toContain("effort_minutes");
    expect(validateCapture({ effort_minutes: 99999 })).toContain("effort_minutes");
    expect(validateCapture({ effort_minutes: 120, basis: "explicit" })).toBeNull();
  });
});

describe("plannedVsCompleted", () => {
  it("null rate when nothing planned", () => {
    expect(plannedVsCompleted([]).completionRate).toBeNull();
  });

  it("counts all statuses and computes the rate", () => {
    const r = plannedVsCompleted([
      { status: "done", effort_minutes: 60, actual_minutes: null },
      { status: "done", effort_minutes: 30, actual_minutes: null },
      { status: "pending", effort_minutes: null, actual_minutes: null },
      { status: "postponed", effort_minutes: null, actual_minutes: null },
      { status: "skipped", effort_minutes: null, actual_minutes: null },
    ]);
    expect(r).toEqual({ planned: 5, done: 2, postponed: 1, skipped: 1, open: 1, completionRate: 40 });
  });
});

describe("priorityDistribution", () => {
  it("counts by the engine's own band labels, unscored separately", () => {
    expect(priorityDistribution(["critical", "high", "high", "medium", "low", "someday", null, undefined, "weird"])).toEqual({
      critical: 1,
      high: 2,
      medium: 1,
      low: 1,
      someday: 1,
      unscored: 3,
    });
  });
});

describe("effortAccuracy", () => {
  it("null without estimate+actual pairs", () => {
    expect(effortAccuracy([{ status: "done", effort_minutes: 60, actual_minutes: null }])).toBeNull();
    expect(effortAccuracy([])).toBeNull();
  });

  it("averages deltas and counts within-20% items", () => {
    const r = effortAccuracy([
      { status: "done", effort_minutes: 60, actual_minutes: 90 }, // +30 (over)
      { status: "done", effort_minutes: 100, actual_minutes: 80 }, // -20 (under, within 20%)
      { status: "done", effort_minutes: 50, actual_minutes: 55 }, // +5 (within 20%)
    ]);
    expect(r).toEqual({ compared: 3, avgDeltaMinutes: Math.round((30 - 20 + 5) / 3), within20pct: 2 });
  });

  it("ignores zero/negative values", () => {
    expect(effortAccuracy([{ status: "done", effort_minutes: 0, actual_minutes: 10 }])).toBeNull();
  });
});

describe("completionByWeekday", () => {
  it("maps ISO dates to Mon..Sun buckets", () => {
    // 2026-12-07 is a Monday; 2026-12-05 is a Saturday; 2026-12-06 is a Sunday.
    const counts = completionByWeekday(["2026-12-07", "2026-12-05", "2026-12-06", "2026-12-07", "not-a-date"]);
    expect(counts).toEqual([2, 0, 0, 0, 0, 1, 1]);
  });

  it("all-zero for empty input", () => {
    expect(completionByWeekday([])).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("composeStats", () => {
  it("labels everything as measured and handles missing effort data", () => {
    const out = composeStats({
      day: "2026-12-06",
      plannedVsCompleted: plannedVsCompleted([{ status: "done", effort_minutes: null, actual_minutes: null }]),
      distribution: priorityDistribution(["high", null]),
      effort: null,
      completionPattern: [1, 0, 0, 0, 0, 0, 0],
      postponements7d: 2,
      captures7d: 5,
      closed7d: 3,
    });
    expect(out).toContain("all figures measured from stored data");
    expect(out).toContain("completion 100%");
    expect(out).toContain("no tasks with both an estimate");
    expect(out).toContain("critical 0 · high 1 · medium 0 · low 0 · someday 0 · unscored 1");
    expect(out).toContain("Mon 1");
    expect(out).toContain("5 captured · 3 closed · 2 postponements");
  });

  it("shows measured effort numbers when present", () => {
    const out = composeStats({
      day: "2026-12-06",
      plannedVsCompleted: plannedVsCompleted([]),
      distribution: priorityDistribution([]),
      effort: { compared: 4, avgDeltaMinutes: 15, within20pct: 3 },
      completionPattern: [0, 0, 0, 0, 0, 0, 0],
      postponements7d: 0,
      captures7d: 0,
      closed7d: 0,
    });
    expect(out).toContain("4 task(s) compared · on average 15m over plan · 3/4 within 20%");
  });
});
