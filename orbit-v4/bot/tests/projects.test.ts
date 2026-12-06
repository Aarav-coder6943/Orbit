// Tests for project intelligence (v3 Phase 2) — pure logic only.

import { describe, it, expect } from "vitest";
import {
  projectProgress,
  projectHealth,
  nextAction,
  composeProjectDetail,
  composeProjectSummaries,
  type Milestone,
  type ProjectTask,
} from "../src/projects";

const ms = (over: Partial<Milestone> = {}): Milestone => ({
  id: "orbit-ms-0001",
  title: "Milestone",
  due_date: null,
  status: "active",
  ...over,
});

const task = (over: Partial<ProjectTask> = {}): ProjectTask => ({
  id: "orbit-commitment-0001",
  title: "Task",
  status: "active",
  ...over,
});

describe("projectProgress", () => {
  it("returns null percent when nothing is tracked (never fabricates)", () => {
    const p = projectProgress([], []);
    expect(p.percent).toBeNull();
    expect(p.itemsTotal).toBe(0);
  });

  it("counts milestones and tasks together", () => {
    const p = projectProgress(
      [ms({ status: "done" }), ms({ id: "orbit-ms-0002" })],
      [task({ status: "done" }), task({ id: "orbit-commitment-0002" })],
    );
    expect(p).toMatchObject({
      milestonesDone: 1,
      milestonesTotal: 2,
      tasksDone: 1,
      tasksTotal: 2,
      itemsDone: 2,
      itemsTotal: 4,
      percent: 50,
    });
  });

  it("excludes archived tasks from totals", () => {
    const p = projectProgress([], [task({ status: "done" }), task({ status: "archived" })]);
    expect(p.tasksTotal).toBe(1);
    expect(p.percent).toBe(100);
  });

  it("rounds honestly", () => {
    const p = projectProgress([], [task({ status: "done" }), task(), task()]);
    expect(p.percent).toBe(33);
  });
});

describe("projectHealth", () => {
  const base = {
    overdueCount: 0,
    openTasks: 2,
    activeMilestones: 1,
    trackedItems: 5,
    stalledDays: 0,
  };

  it("project-level blocker wins over everything", () => {
    expect(projectHealth({ ...base, blocker: "waiting on parent", overdueCount: 3, stalledDays: 99 })).toEqual({
      status: "blocked",
      reason: "blocker: waiting on parent",
    });
  });

  it("task-level blockers count", () => {
    expect(projectHealth({ ...base, taskBlockers: 2 }).status).toBe("blocked");
  });

  it("overdue beats no-next-action and stall", () => {
    expect(projectHealth({ ...base, overdueCount: 1, stalledDays: 30 })).toEqual({
      status: "overdue",
      reason: "1 commitment(s) past due",
    });
  });

  it("everything closed → no-next-action with a next-step reason", () => {
    const h = projectHealth({ ...base, openTasks: 0, activeMilestones: 0 });
    expect(h.status).toBe("no-next-action");
    expect(h.reason).toContain("next step");
  });

  it("nothing ever tracked → no-next-action with an add-something reason", () => {
    const h = projectHealth({ ...base, openTasks: 0, activeMilestones: 0, trackedItems: 0 });
    expect(h.reason).toContain("nothing tracked yet");
  });

  it("stalled after 7 quiet days", () => {
    expect(projectHealth({ ...base, stalledDays: 8 })).toEqual({ status: "stalled", reason: "no activity for 8d" });
  });

  it("otherwise on-track", () => {
    expect(projectHealth({ ...base, stalledDays: 7 }).status).toBe("on-track");
  });
});

describe("nextAction", () => {
  it("picks the highest-scored open task", () => {
    const n = nextAction([
      task({ id: "a", score: 20 }),
      task({ id: "b", score: 80 }),
      task({ id: "c", score: 50 }),
    ]);
    expect(n?.id).toBe("b");
  });

  it("ignores done/archived tasks", () => {
    const n = nextAction([task({ id: "a", score: 90, status: "done" }), task({ id: "b", score: 10 })]);
    expect(n?.id).toBe("b");
  });

  it("null when nothing open (never invented)", () => {
    expect(nextAction([])).toBeNull();
    expect(nextAction([task({ status: "done" })])).toBeNull();
  });
});

describe("composeProjectDetail", () => {
  it("renders health, honest progress, milestones and next action", () => {
    const out = composeProjectDetail({
      id: "orbit-project-0001",
      title: "Etsy shop",
      health: { status: "stalled", reason: "no activity for 12d" },
      progress: { milestonesDone: 1, milestonesTotal: 3, tasksDone: 1, tasksTotal: 5, itemsDone: 2, itemsTotal: 8, percent: 25 },
      milestones: [ms({ status: "done", title: "Pick a name" }), ms({ id: "orbit-ms-0002", title: "List first product", due_date: "2026-12-20" })],
      next: task({ id: "orbit-commitment-0007", title: "Make product photos", score: 63 }),
      openTasks: [task({ title: "Make product photos", due_date: "2026-12-10" })],
    });
    expect(out).toContain("Etsy shop (orbit-project-0001)");
    expect(out).toContain("Health: stalled — no activity for 12d");
    expect(out).toContain("Progress: 25% — 2/8 items");
    expect(out).toContain("[done] Pick a name");
    expect(out).toContain("[open] List first product (due 2026-12-20)");
    expect(out).toContain("Next action: Make product photos");
  });

  it("says 'no tracked progress' instead of a fake percentage", () => {
    const out = composeProjectDetail({
      id: "p",
      title: "New thing",
      health: { status: "no-next-action", reason: "nothing tracked yet" },
      progress: { milestonesDone: 0, milestonesTotal: 0, tasksDone: 0, tasksTotal: 0, itemsDone: 0, itemsTotal: 0, percent: null },
      milestones: [],
      next: null,
      openTasks: [],
    });
    expect(out).toContain("no tracked progress yet");
    expect(out).not.toContain("0%");
    expect(out).toContain("Next action: none defined");
  });
});

describe("composeProjectSummaries", () => {
  it("empty-state message", () => {
    expect(composeProjectSummaries("2026-12-06", [])).toContain("no projects yet");
  });

  it("one line per project with health, progress and next action", () => {
    const out = composeProjectSummaries("2026-12-06", [
      {
        id: "p1",
        body: "Etsy shop",
        health: { status: "overdue", reason: "2 commitment(s) past due" },
        progress: { milestonesDone: 1, milestonesTotal: 2, tasksDone: 0, tasksTotal: 4, itemsDone: 1, itemsTotal: 6, percent: 17 },
        nextAction: "Make product photos",
        stalledDays: 0,
      },
    ]);
    expect(out).toContain("Projects — 2026-12-06");
    expect(out).toContain("- Etsy shop (p1) · [overdue] · 17% (1/6) · next: Make product photos");
    expect(out).toContain("2 commitment(s) past due");
  });
});
