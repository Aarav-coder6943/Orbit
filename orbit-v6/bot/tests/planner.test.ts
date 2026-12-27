// Tests for the adaptive day planner (v3 Phase 1) — pure logic only.
// Run: npm test (vitest run).

import { describe, it, expect } from "vitest";
import {
  toMinutes,
  toHHMM,
  computeFreeBlocks,
  allocateTasks,
  buildPlan,
  composePlanView,
  DEFAULT_WINDOW,
  DEFAULT_EFFORT_MINUTES,
  type TaskCandidate,
  type PlanViewItem,
} from "../src/planner";

// ---------- time helpers ----------

describe("toMinutes / toHHMM", () => {
  it("round-trips HH:MM", () => {
    expect(toMinutes("00:00")).toBe(0);
    expect(toMinutes("09:30")).toBe(570);
    expect(toMinutes("23:59")).toBe(1439);
    expect(toHHMM(570)).toBe("09:30");
    expect(toHHMM(0)).toBe("00:00");
    expect(toHHMM(1439)).toBe("23:59");
  });
});

// ---------- free block computation ----------

describe("computeFreeBlocks", () => {
  it("returns the whole window when nothing is fixed", () => {
    expect(computeFreeBlocks({ start: "09:00", end: "17:00" }, [])).toEqual([{ start: "09:00", end: "17:00" }]);
  });

  it("subtracts a mid-window fixed block", () => {
    const out = computeFreeBlocks({ start: "09:00", end: "17:00" }, [{ start: "12:00", end: "13:00" }]);
    expect(out).toEqual([
      { start: "09:00", end: "12:00" },
      { start: "13:00", end: "17:00" },
    ]);
  });

  it("clamps fixed items that partially overlap the window", () => {
    const out = computeFreeBlocks({ start: "09:00", end: "17:00" }, [{ start: "07:00", end: "10:00" }, { start: "16:00", end: "19:00" }]);
    expect(out).toEqual([{ start: "10:00", end: "16:00" }]);
  });

  it("merges overlapping fixed items", () => {
    const out = computeFreeBlocks(
      { start: "09:00", end: "17:00" },
      [{ start: "11:00", end: "13:00" }, { start: "12:30", end: "14:00" }],
    );
    expect(out).toEqual([
      { start: "09:00", end: "11:00" },
      { start: "14:00", end: "17:00" },
    ]);
  });

  it("drops fragments shorter than the minimum slot", () => {
    const out = computeFreeBlocks({ start: "09:00", end: "17:00" }, [{ start: "11:00", end: "12:50" }], 20);
    // 09:00-11:00 ok (120m), 12:50-17:00 ok — add a tiny gap test:
    const tiny = computeFreeBlocks({ start: "09:00", end: "17:00" }, [{ start: "09:00", end: "16:50" }], 20);
    expect(tiny).toEqual([]); // last gap is 10m < 20m
    expect(out).toHaveLength(2);
  });

  it("returns empty for inverted or empty windows", () => {
    expect(computeFreeBlocks({ start: "17:00", end: "09:00" }, [])).toEqual([]);
    expect(computeFreeBlocks({ start: "09:00", end: "09:00" }, [])).toEqual([]);
  });
});

// ---------- allocation ----------

function task(over: Partial<TaskCandidate>): TaskCandidate {
  return { record_id: "orbit-commitment-0001", title: "Task", effort_minutes: 60, score: 50, band: "medium", ...over };
}

describe("allocateTasks", () => {
  it("places tasks in priority order into the earliest fitting slots", () => {
    const { slots, unscheduled } = allocateTasks(
      [{ start: "09:00", end: "12:00" }],
      [
        task({ record_id: "a", title: "Low", score: 20, effort_minutes: 60 }),
        task({ record_id: "b", title: "High", score: 90, effort_minutes: 60 }),
        task({ record_id: "c", title: "Mid", score: 50, effort_minutes: 60 }),
      ],
    );
    expect(unscheduled).toHaveLength(0);
    expect(slots.map((s) => s.title)).toEqual(["High", "Mid", "Low"]);
    expect(slots[0]).toMatchObject({ start: "09:00", end: "10:00" });
    expect(slots[1]).toMatchObject({ start: "10:00", end: "11:00" });
    expect(slots[2]).toMatchObject({ start: "11:00", end: "12:00" });
  });

  it("skips to a later block when the task doesn't fit the current one", () => {
    const { slots } = allocateTasks(
      [
        { start: "09:00", end: "09:30" },
        { start: "14:00", end: "16:00" },
      ],
      [task({ title: "Long", effort_minutes: 120 })],
    );
    expect(slots[0]).toMatchObject({ start: "14:00", end: "16:00" });
  });

  it("reports an honest reason when the task is bigger than any slot", () => {
    const { slots, unscheduled } = allocateTasks(
      [{ start: "09:00", end: "10:00" }],
      [task({ title: "Huge", effort_minutes: 180 })],
    );
    expect(slots).toHaveLength(0);
    expect(unscheduled[0].reason).toContain("needs 180m");
    expect(unscheduled[0].reason).toContain("60m");
  });

  it("uses the disclosed default effort when none is stated", () => {
    const { slots, assumptions } = allocateTasks([{ start: "09:00", end: "12:00" }], [task({ title: "Vague", effort_minutes: null })]);
    expect(slots[0].effort_minutes).toBe(DEFAULT_EFFORT_MINUTES);
    expect(assumptions[0].note).toContain("no effort stated");
    expect(assumptions[0].note).toContain("30m");
    expect(assumptions[0].record_id).toBe("orbit-commitment-0001");
  });

  it("reports no free time when blocks are empty", () => {
    const { unscheduled } = allocateTasks([], [task({})]);
    expect(unscheduled[0].reason).toBe("no free time in the window");
  });

  it("leaves a gap smaller than minSlot unused rather than over-packing", () => {
    const { slots } = allocateTasks(
      [{ start: "09:00", end: "10:00" }],
      [task({ title: "Big", effort_minutes: 55 }), task({ title: "Small", effort_minutes: 30, score: 10 })],
    );
    expect(slots).toHaveLength(1);
    expect(slots[0].title).toBe("Big"); // 5m left < 20m min slot → Small not squeezed in
  });
});

// ---------- buildPlan ----------

describe("buildPlan", () => {
  it("blocks the whole day on a whole-day exception", () => {
    const r = buildPlan({
      window: DEFAULT_WINDOW,
      fixed: [],
      allDayBlocked: true,
      allDayReason: "whole-day unavailability",
      tasks: [task({})],
    });
    expect(r.blockedReason).toBe("whole-day unavailability");
    expect(r.slots).toHaveLength(0);
    expect(r.unscheduled[0].reason).toBe("whole-day unavailability");
  });

  it("clamps the window at from_time for remaining-day reorganising", () => {
    const r = buildPlan({
      window: { start: "09:00", end: "17:00" },
      fixed: [{ start: "09:00", end: "13:00" }],
      tasks: [task({ effort_minutes: 120 })],
      fromTime: "14:30",
    });
    expect(r.window).toEqual({ start: "14:30", end: "17:00" });
    expect(r.slots[0]).toMatchObject({ start: "14:30", end: "16:30" });
  });

  it("from_time before the window keeps the window intact", () => {
    const r = buildPlan({
      window: { start: "09:00", end: "17:00" },
      fixed: [],
      tasks: [],
      fromTime: "07:00",
    });
    expect(r.window).toEqual({ start: "09:00", end: "17:00" });
  });

  it("from_time past the end yields no blocks and an honest note", () => {
    const r = buildPlan({
      window: { start: "09:00", end: "17:00" },
      fixed: [],
      tasks: [task({})],
      fromTime: "18:00",
    });
    expect(r.freeBlocks).toHaveLength(0);
    expect(r.assumptions.some((a) => a.note.includes("no free time left"))).toBe(true);
    expect(r.unscheduled[0].reason).toBe("no free time in the window");
  });

  it("respects fixed commitments when placing tasks", () => {
    const r = buildPlan({
      window: { start: "09:00", end: "17:00" },
      fixed: [{ start: "12:00", end: "13:00" }],
      tasks: [task({ effort_minutes: 240 })], // 4h task, morning is 3h → goes to afternoon
    });
    expect(r.slots[0].start).toBe("13:00");
    expect(r.slots[0].end).toBe("17:00");
  });
});

// ---------- view ----------

describe("composePlanView", () => {
  const items: PlanViewItem[] = [
    { kind: "fixed", title: "School", start: "09:00", end: "14:30", status: "pending", record_id: "orbit-sched-0001" },
    { kind: "task", title: "Physics hw", start: "15:00", end: "15:30", status: "pending", record_id: "orbit-commitment-0003", score: 63, band: "high" },
    { kind: "task", title: "Logo", start: "15:30", end: "16:00", status: "done", record_id: "orbit-commitment-0002", score: 40, band: "medium" },
    { kind: "task", title: "Etsy launch", start: null, end: null, status: "pending", record_id: "orbit-commitment-0001", score: 19, band: "low", note: "needs 180m, largest remaining slot is 90m" },
    { kind: "task", title: "Old idea", start: null, end: null, status: "skipped", record_id: "orbit-commitment-0004", note: "no longer relevant" },
  ];

  it("renders all sections with version, window note and progress", () => {
    const out = composePlanView({
      date: "2026-12-06",
      version: 2,
      reason: "couldn't finish main task",
      mode: "exams (until 2026-12-20)",
      window: { start: "09:00", end: "17:00" },
      windowNote: "from your availability schedule",
      items,
      notes: ["Physics hw: no effort stated — planned at 30m"],
    });
    expect(out).toContain("PLAN v2 — 2026-12-06 (revised: couldn't finish main task)");
    expect(out).toContain("Mode: exams (until 2026-12-20)");
    expect(out).toContain("window 09:00-17:00 (from your availability schedule)");
    expect(out).toContain("Fixed:");
    expect(out).toContain("09:00-14:30 School");
    expect(out).toContain("15:00-15:30 Physics hw · [63 high]");
    expect(out).toContain("Completed:");
    expect(out).toContain("Logo [done]");
    expect(out).toContain("Carried over:");
    expect(out).toContain("Old idea [skipped]");
    expect(out).toContain("Not scheduled:");
    expect(out).toContain("needs 180m");
    expect(out).toContain("no effort stated");
    expect(out).toContain("Progress: 1/4 tasks done"); // done + pending(incl unscheduled) + skipped = 4 tasks
  });

  it("works without reason, mode, fixed or notes", () => {
    const out = composePlanView({
      date: "2026-12-06",
      version: 1,
      window: DEFAULT_WINDOW,
      windowNote: "default (no availability schedule set)",
      items: [],
    });
    expect(out).toContain("PLAN v1 — 2026-12-06");
    expect(out).toContain("default (no availability schedule set)");
    expect(out).toContain("Scheduled: (nothing placed)");
    expect(out).toContain("Progress: 0/0 tasks done");
  });
});
