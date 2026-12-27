// Tests for Mission Control view composers, focus ranking, and the
// interest-based radar ranking (Phases 2, 4, 6). Pure functions only.

import { describe, it, expect } from "vitest";
import {
  rankFocus,
  focusLines,
  composeStatus,
  composeToday,
  composeWeek,
  composeProjects,
  rankByInterests,
  type ScoreableRecord,
  type ProjectInfo,
} from "../src/views";
import { stripHtml } from "../src/connectors";

const TODAY = "2026-12-05"; // Saturday

function rec(over: Partial<ScoreableRecord>): ScoreableRecord {
  return {
    id: "orbit-commitment-0001",
    kind: "commitment",
    body: "Test commitment",
    due_date: null,
    importance: null,
    effort_minutes: null,
    postpone_cost: null,
    depends_on: null,
    ...over,
  };
}

const PROJECTS: ProjectInfo[] = [
  { id: "orbit-project-0001", body: "ORBIT v2", active: true, stalled_days: 2 },
  { id: "orbit-project-0002", body: "Old thing", active: false, stalled_days: 90 },
];

describe("rankFocus", () => {
  it("ranks stated-due + important work above unstated metadata", () => {
    const items = rankFocus(
      [
        rec({ id: "orbit-commitment-0001", body: "vague idea" }),
        rec({ id: "orbit-commitment-0002", body: "urgent thing", due_date: "2026-12-06", importance: 5, postpone_cost: 4 }),
      ],
      PROJECTS,
      TODAY,
    );
    expect(items[0].record.id).toBe("orbit-commitment-0002");
    expect(items[0].result.score).toBeGreaterThan(items[1].result.score);
    // The vague record still discloses its unknowns instead of being hidden.
    expect(items[1].result.unknowns).toContain("no due date stated");
  });

  it("project link contributes relevance; dead project link doesn't", () => {
    const linked = rankFocus(
      [rec({ depends_on: "orbit-project-0001", due_date: "2026-12-20" })],
      PROJECTS,
      TODAY,
    );
    const deadLink = rankFocus(
      [rec({ depends_on: "orbit-project-0002", due_date: "2026-12-20" })],
      PROJECTS,
      TODAY,
    );
    expect(linked[0].result.factors.find((f) => f.name === "relevance")).toBeTruthy();
    expect(deadLink[0].result.unknowns).toContain("no active project link");
  });

  it("non-project depends_on is treated as a blocker, not a project link", () => {
    const blocked = rankFocus(
      [rec({ depends_on: "orbit-commitment-0009", due_date: "2026-12-20" })],
      PROJECTS,
      TODAY,
    );
    expect(blocked[0].result.factors.find((f) => f.name === "dependency")?.detail).toContain("blocked by");
  });

  it("focusLines includes score band and explanations for the top items", () => {
    const items = rankFocus([rec({ due_date: "2026-12-06", importance: 5 })], PROJECTS, TODAY);
    const out = focusLines(items, 5, 2);
    // due tomorrow + stated importance=5, other factors unknown → 56 "high"
    expect(out).toContain("high");
    expect(out).toContain("urgency");
    expect(out).toContain("unknown:");
  });

  it("focusLines handles empty input", () => {
    expect(focusLines([])).toContain("nothing open");
  });
});

describe("composeStatus / composeToday", () => {
  const base = {
    day: TODAY,
    dayBlock: "Mode: normal\nSchedule:\n- 09:00-14:30 School",
    focus: rankFocus([rec({ due_date: "2026-12-06", importance: 4, body: "Exam prep" })], PROJECTS, TODAY),
    overdue: [{ id: "orbit-commitment-0003", body: "Late homework", due_date: "2026-12-01" }],
    decisionsDue: 2,
    stalledProjects: [{ id: "orbit-project-0004", body: "Gym", stalled_days: 12 }],
    memoryCount: 7,
  };

  it("status shows day block, focus, overdue, stalled, decisions and memory count", () => {
    const out = composeStatus(base);
    expect(out).toContain("ORBIT status — 2026-12-05");
    expect(out).toContain("09:00-14:30 School");
    expect(out).toContain("Exam prep");
    expect(out).toContain("Late homework");
    expect(out).toContain("Gym — no activity 12d");
    expect(out).toContain("Decisions awaiting review: 2");
    expect(out).toContain("Memory: 7 items");
  });

  it("today shows due-today list and empty states", () => {
    const out = composeToday({
      day: TODAY,
      dayBlock: "Mode: exams\nSchedule: (nothing scheduled)",
      dueToday: [],
      focus: [],
    });
    expect(out).toContain("Today — 2026-12-05");
    expect(out).toContain("Due today: (none)");
    expect(out).toContain("Mode: exams");
  });

  it("embeds the reminders block when given, omits it otherwise (Phase 4)", () => {
    const rem = "Reminders:\n- 6:20 PM IST (in 2h) — stretch (orbit-rem-0909)";
    const withRem = composeStatus({ ...base, reminders: rem });
    expect(withRem).toContain("Reminders:");
    expect(withRem).toContain("orbit-rem-0909");

    const withoutRem = composeStatus(base);
    expect(withoutRem).not.toContain("Reminders:");

    const todayWithRem = composeToday({
      day: TODAY,
      dayBlock: "Schedule: (nothing scheduled)",
      dueToday: [],
      focus: [],
      reminders: rem,
    });
    expect(todayWithRem).toContain("orbit-rem-0909");
    // section sits directly after the day block, before due-today
    expect(todayWithRem.indexOf("Reminders:")).toBeLessThan(todayWithRem.indexOf("Due today:"));
  });
});

describe("composeWeek", () => {
  it("lists 7 days with deadlines on the right day", () => {
    const out = composeWeek(
      [],
      [],
      [],
      [{ id: "orbit-commitment-0005", body: "Submit form", due_date: "2026-12-09" }],
      "2026-12-05",
    );
    expect(out).toContain("Sat 2026-12-05: —");
    expect(out).toContain("Wed 2026-12-09: DUE: Submit form");
    // 7 day lines + header
    expect(out.split("\n")).toHaveLength(8);
  });
});

describe("composeProjects", () => {
  it("renders stalled/open/due markers", () => {
    const out = composeProjects([
      { id: "orbit-project-0001", body: "ORBIT v2", status: "active", stalled_days: 3, openCommitments: 4, dueSoon: "2026-12-10" },
      { id: "orbit-project-0002", body: "Old thing", status: "archived", stalled_days: 90, openCommitments: 0, dueSoon: null },
    ]);
    expect(out).toContain("ORBIT v2");
    expect(out).toContain("4 open");
    expect(out).toContain("next due 2026-12-10");
    expect(out).toContain("[archived]");
  });

  it("empty state", () => {
    expect(composeProjects([])).toContain("no projects");
  });
});

describe("rankByInterests (opportunity radar)", () => {
  it("moves interest-matched items to the top with match reasons", () => {
    const ranked = rankByInterests(
      [
        { title: "Rust compiler release" },
        { title: "OpenAI ships new LLMs training method" },
        { title: "Gardening tips for winter" },
      ],
      ["local LLMs"],
    );
    expect(ranked[0].item.title).toContain("LLMs");
    expect(ranked[0].matched).toContain("local LLMs");
    expect(ranked[2].matched).toHaveLength(0);
  });

  it("is case-insensitive and keeps original order when no interests match", () => {
    const items = [{ title: "First story" }, { title: "Second story" }];
    const ranked = rankByInterests(items, ["quantum computing"]);
    expect(ranked.map((m) => m.item.title)).toEqual(["First story", "Second story"]);
    expect(ranked.every((m) => m.matched.length === 0)).toBe(true);
  });

  it("scores items matching more interests higher", () => {
    const ranked = rankByInterests(
      [
        { title: "AI" }, // token "ai" is <3 chars → no match (by design)
        { title: "LLM inference benchmark roundup" },
        { title: "AI agents and LLM inference news" },
      ],
      ["LLM", "AI agents"],
    );
    expect(ranked[0].item.title).toContain("AI agents and LLM inference");
    expect(ranked[0].matched).toHaveLength(2);
    expect(ranked[1].matched).toHaveLength(1);
  });
});

describe("stripHtml (connectors)", () => {
  it("removes tags, script/style and decodes entities", () => {
    expect(stripHtml("<p>Hello &amp; <b>world</b></p>")).toBe("Hello & world");
    expect(stripHtml("<style>.a{}</style><script>alert(1)</script>Safe")).toBe("Safe");
    expect(stripHtml("  spaced   out  ")).toBe("spaced out");
  });
});
