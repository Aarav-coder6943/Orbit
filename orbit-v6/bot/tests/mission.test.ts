// Tests for mission mode (v3 Phase 3) — pure composition only.

import { describe, it, expect } from "vitest";
import { buildMission, composeMission, missionMarkup, type MissionTask } from "../src/mission";

const t = (over: Partial<MissionTask> = {}): MissionTask => ({
  item_id: 1,
  record_id: "orbit-commitment-0001",
  title: "Task",
  start: "09:00",
  end: "10:00",
  effort_minutes: 60,
  score: 50,
  band: "medium",
  status: "pending",
  ...over,
});

describe("buildMission", () => {
  it("primary = earliest scheduled pending task; supporting = the rest (capped)", () => {
    const m = buildMission({
      date: "2026-12-06",
      mode: "exams (until 2026-12-20)",
      hasPlan: true,
      tasks: [
        t({ item_id: 3, title: "C", start: "14:00" }),
        t({ item_id: 1, title: "A", start: "09:00" }),
        t({ item_id: 2, title: "B", start: "11:00" }),
        t({ item_id: 4, title: "D", start: "15:00" }),
        t({ item_id: 5, title: "E", start: "16:00" }),
        t({ item_id: 6, title: "F", start: "17:00" }),
      ],
    });
    expect(m.primary?.title).toBe("A");
    expect(m.supporting.map((s) => s.title)).toEqual(["B", "C", "D", "E"]); // capped at 4
    expect(m.total).toBe(6);
  });

  it("counts completed and carried items, sums planned effort of pending only", () => {
    const m = buildMission({
      date: "2026-12-06",
      mode: null,
      hasPlan: true,
      tasks: [
        t({ status: "done", effort_minutes: 60 }),
        t({ status: "postponed", effort_minutes: 30 }),
        t({ effort_minutes: 45 }),
        t({ start: null, end: null, effort_minutes: 90, item_id: 9 }), // unscheduled
      ],
    });
    expect(m.done).toBe(1);
    expect(m.carried).toHaveLength(1);
    expect(m.plannedEffortMinutes).toBe(45); // unscheduled effort not counted
    expect(m.unscheduledCount).toBe(1);
    expect(m.total).toBe(4);
  });

  it("falls back to ranked focus when there is no plan", () => {
    const m = buildMission({
      date: "2026-12-06",
      mode: null,
      hasPlan: false,
      fallbackFocus: [
        { record_id: "r1", title: "Top", score: 90, band: "high" },
        { record_id: "r2", title: "Second", score: 40, band: "medium" },
      ],
      tasks: [],
    });
    expect(m.primary?.title).toBe("Top");
    expect(m.primary?.item_id).toBeNull(); // no buttons without plan items
    expect(m.supporting).toHaveLength(1);
  });

  it("primary is null when nothing is scheduled", () => {
    const m = buildMission({ date: "2026-12-06", mode: null, hasPlan: true, tasks: [t({ status: "done" })] });
    expect(m.primary).toBeNull();
    expect(m.done).toBe(1);
  });
});

describe("composeMission", () => {
  it("renders primary, supporting, completed, carried and progress", () => {
    const m = buildMission({
      date: "2026-12-06",
      mode: "exams (until 2026-12-20)",
      hasPlan: true,
      planReason: "ran out of time",
      tasks: [
        t({ item_id: 1, title: "Physics hw", start: "10:00", end: "12:00", effort_minutes: 120, score: 63, band: "high" }),
        t({ item_id: 2, title: "Logo", start: "12:00", end: "12:30", score: 40 }),
        t({ item_id: 3, title: "Etsy", status: "done" }),
        t({ item_id: 4, title: "Old", status: "skipped" }),
        t({ item_id: 5, title: "No slot", start: null, end: null }),
      ],
    });
    const out = composeMission(m);
    expect(out).toContain("MISSION — 2026-12-06 · exams (until 2026-12-20) (revised: ran out of time)");
    expect(out).toContain("PRIMARY OBJECTIVE");
    expect(out).toContain("▸ Physics hw 10:00-12:00 · 120m [63 high]");
    expect(out).toContain("SUPPORTING OBJECTIVES");
    expect(out).toContain("▸ Logo 12:00-12:30 [40]");
    expect(out).toContain("✓ Etsy");
    expect(out).toContain("- Old [skipped]");
    expect(out).toContain("PROGRESS 1/5");
    expect(out).toContain("had no slot");
  });

  it("tells the user when there is no plan behind the mission", () => {
    const out = composeMission(
      buildMission({ date: "2026-12-06", mode: null, hasPlan: false, tasks: [], fallbackFocus: [] }),
    );
    expect(out).toContain("no day plan yet");
    expect(out).toContain("▸ (nothing scheduled — you're clear)");
  });

  it("surfaces a whole-day block instead of claiming you're clear", () => {
    const out = composeMission(
      buildMission({
        date: "2026-12-06",
        mode: null,
        hasPlan: true,
        blockedReason: "unavailable — Unavailable this Sunday",
        tasks: [
          t({ item_id: 1, title: "Physics hw", start: null, end: null }),
          t({ item_id: 2, title: "Logo", start: null, end: null }),
        ],
      }),
    );
    expect(out).toContain("DAY BLOCKED — unavailable — Unavailable this Sunday");
    expect(out).toContain("▸ (none — day is blocked)");
    expect(out).not.toContain("you're clear");
  });
});

describe("missionMarkup", () => {
  it("no buttons without a plan or actionable primary", () => {
    expect(
      missionMarkup(buildMission({ date: "2026-12-06", mode: null, hasPlan: false, tasks: [], fallbackFocus: [] })),
    ).toBeUndefined();
    expect(
      missionMarkup(buildMission({ date: "2026-12-06", mode: null, hasPlan: true, tasks: [t({ item_id: 1, status: "done" })] })),
    ).toBeUndefined();
  });

  it("done/postpone/refresh buttons reference the primary item id", () => {
    const m = buildMission({ date: "2026-12-06", mode: null, hasPlan: true, tasks: [t({ item_id: 42 })] });
    const markup = missionMarkup(m) as { inline_keyboard: { text: string; callback_data: string }[][] };
    expect(markup.inline_keyboard[0]).toEqual([
      { text: "✓ Done", callback_data: "m:done:42" },
      { text: "↷ Postpone", callback_data: "m:post:42" },
    ]);
    expect(markup.inline_keyboard[1][0].callback_data).toBe("m:refresh");
  });
});
