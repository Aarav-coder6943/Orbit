// ORBIT 6.0 Stage 6 — Telegram quality (P6 + briefing parts of P5).
//
// Pins: internal-ID stripping (D9), overdue ageing (full ≤3 mornings then
// a count line), natural schedule prose (silence when nothing is on), the
// content gate (never send just because the cron ran), line-boundary
// message splitting, and the evening briefing format (best items + why +
// original link + next step, or an honest "nothing matched").

import { describe, it, expect } from "vitest";
import {
  composeEvening,
  eveningWhy,
  morningSchedule,
  overdueDisplay,
  shouldSendMorning,
  splitForTelegram,
  stripInternalIds,
} from "../src/briefing";
import type { OperatingMode, Schedule, ScheduleException } from "../src/schedule";

const TODAY = "2026-12-27";

// ---------------------------------------------------------------------------

describe("stripInternalIds (D9 — record codes never reach chat)", () => {
  it("removes bare orbit-* tokens", () => {
    expect(stripInternalIds("Top priority: ship it (orbit-commitment-0001)")).toBe(
      "Top priority: ship it",
    );
    expect(stripInternalIds("see orbit-discovery-0042 now")).toBe("see now");
  });

  it("removes parenthesised and bracketed wrappers cleanly", () => {
    expect(stripInternalIds("Class test (orbit-schedule-0007) tomorrow")).toBe(
      "Class test tomorrow",
    );
    expect(stripInternalIds("item [orbit-task-0013] done")).toBe("item done");
  });

  it("leaves ordinary text untouched", () => {
    const plain = "Two things: review the orbit plan docs, then ship v6.";
    expect(stripInternalIds(plain)).toBe(plain);
    expect(stripInternalIds("100% normal — orbit is a fine word alone")).toContain("orbit is a fine word");
  });

  it("cleans doubled spaces and empty parens left behind", () => {
    expect(stripInternalIds("a  b (orbit-x-1) c")).toBe("a b c");
    expect(stripInternalIds("body ()")).toBe("body");
  });
});

describe("overdueDisplay (ageing: full ≤3 mornings, then a count)", () => {
  const rows = [
    { due_date: "2026-12-26", body: "submit form" }, // 1d overdue
    { due_date: "2026-12-24", body: "call tutor" }, // 3d overdue
    { due_date: "2026-12-20", body: "old task A" }, // 7d → collapsed
    { due_date: "2026-12-19", body: "old task B" }, // 8d → collapsed
    { due_date: "2026-12-27", body: "due today item" },
    { due_date: "2026-12-30", body: "future item" },
  ];

  it("keeps overdue ≤3 mornings in full, without IDs", () => {
    const { lines, countLine } = overdueDisplay(rows, TODAY);
    expect(lines.some((l) => l.includes("submit form") && l.includes("1d"))).toBe(true);
    expect(lines.some((l) => l.includes("call tutor") && l.includes("3d"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/orbit-/);
  });

  it("collapses older overdue rows into one count line", () => {
    const { lines, countLine } = overdueDisplay(rows, TODAY);
    expect(lines.some((l) => l.includes("old task A"))).toBe(false);
    expect(lines.some((l) => l.includes("old task B"))).toBe(false);
    expect(countLine).toBe("2 older commitment(s) still overdue");
  });

  it("shows due-today and upcoming items as plain due lines", () => {
    const { lines } = overdueDisplay(rows, TODAY);
    expect(lines.some((l) => l.includes("due today item") && l.includes("due today"))).toBe(true);
    expect(lines.some((l) => l.includes("future item") && l.includes("due 2026-12-30"))).toBe(true);
  });

  it("an empty window produces no lines and no count", () => {
    expect(overdueDisplay([], TODAY)).toEqual({ lines: [], countLine: null });
  });

  it("exactly 3 mornings old still gets full detail; 4 does not", () => {
    const three = overdueDisplay([{ due_date: "2026-12-24", body: "x" }], TODAY);
    expect(three.lines).toHaveLength(1);
    const four = overdueDisplay([{ due_date: "2026-12-23", body: "x" }], TODAY);
    expect(four.lines).toHaveLength(0);
    expect(four.countLine).toContain("1 older");
  });
});

// ---------------------------------------------------------------------------

function sched(over: Partial<Schedule> = {}): Schedule {
  return {
    id: "orbit-schedule-0001",
    kind: "routine",
    title: "Class",
    weekdays: [1], // Monday
    date: null,
    start_time: "09:00",
    end_time: "10:00",
    starts_on: "2026-01-01",
    ends_on: null,
    interval: 1,
    status: "active",
    source: "test",
    created_at: "",
    updated_at: "",
    ...over,
  };
}

describe("morningSchedule (natural prose; silence when empty)", () => {
  const day = "2026-12-28"; // a Monday

  it("an empty day yields an empty string — never '(nothing scheduled)'", () => {
    const s = morningSchedule([], [], [], day);
    expect(s).toBe("");
    expect(s).not.toContain("nothing scheduled");
    expect(s).not.toContain("Mode:");
  });

  it("renders active items as one 'Today:' line", () => {
    const s = morningSchedule([sched()], [], [], day);
    expect(s).toContain("Today: 09:00-10:00 Class.");
    expect(s).not.toContain("Schedule:");
  });

  it("mentions a cancelled occurrence", () => {
    const exceptions: ScheduleException[] = [
      {
        id: 1,
        schedule_id: "orbit-schedule-0001",
        date: day,
        kind: "cancelled",
        note: "holiday",
        source: "test",
        created_at: "",
      },
    ];
    const s = morningSchedule([sched()], exceptions, [], day);
    expect(s).toContain("Cancelled: Class — holiday.");
  });

  it("surfaces an active operating mode as a heads-up", () => {
    const modes: OperatingMode[] = [
      {
        id: 1,
        name: "exam week",
        starts_on: "2026-12-27",
        ends_on: "2027-01-05",
        active: 1,
        source: "test",
        created_at: "",
      },
    ];
    const s = morningSchedule([], [], modes, day);
    expect(s).toContain("Heads up: exam week mode until 2027-01-05.");
  });
});

// ---------------------------------------------------------------------------

describe("shouldSendMorning (content gate — never send just because cron ran)", () => {
  const empty = {
    focusCount: 0,
    scheduleText: "",
    dueCount: 0,
    reminderCount: 0,
    decisionCount: 0,
  };

  it("refuses to send when every section is empty", () => {
    expect(shouldSendMorning(empty)).toBe(false);
  });

  it("sends when any single section has content", () => {
    expect(shouldSendMorning({ ...empty, focusCount: 1 })).toBe(true);
    expect(shouldSendMorning({ ...empty, scheduleText: "Today: 09:00 Class." })).toBe(true);
    expect(shouldSendMorning({ ...empty, dueCount: 2 })).toBe(true);
    expect(shouldSendMorning({ ...empty, reminderCount: 1 })).toBe(true);
    expect(shouldSendMorning({ ...empty, decisionCount: 1 })).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe("splitForTelegram (split long reports at line boundaries)", () => {
  it("short messages stay whole", () => {
    expect(splitForTelegram("hello\nworld")).toEqual(["hello\nworld"]);
  });

  it("splits at line boundaries and preserves all content", () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i} of the report`);
    const text = lines.join("\n");
    const parts = splitForTelegram(text, 500);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(500);
    expect(parts.join("\n")).toBe(text);
    // no line is cut mid-way: every original line appears intact
    for (const l of lines) expect(parts.some((p) => p.includes(l))).toBe(true);
  });

  it("handles a single over-long line without losing data", () => {
    const text = "x".repeat(1200);
    const parts = splitForTelegram(text, 500);
    expect(parts.join("")).toBe(text);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(500);
  });
});

// ---------------------------------------------------------------------------

describe("evening discovery briefing (P6: why + link + next step)", () => {
  const items = [
    { title: "llama.cpp adds RTX 4050 support", url: "https://example.com/a", why: "fits ORBIT; hardware fits your RTX 4050", source: "hackernews" },
    { title: "New tutoring mode for AI tutors", url: "https://example.com/b", why: "fits AI tutor; matches your Education interest" },
  ];

  it("renders each item with its why and original URL", () => {
    const msg = composeEvening(items, TODAY);
    expect(msg).toContain("Today's finds (2026-12-27):");
    expect(msg).toContain("llama.cpp adds RTX 4050 support");
    expect(msg).toContain("fits ORBIT; hardware fits your RTX 4050 · hackernews");
    expect(msg).toContain("https://example.com/a");
    expect(msg).toContain("New tutoring mode for AI tutors");
    expect(msg).toContain("https://example.com/b");
  });

  it("closes with the feedback next step", () => {
    const msg = composeEvening(items, TODAY);
    expect(msg).toContain("save <title>");
    expect(msg).toContain("reject <title>");
  });

  it("nothing over the bar → honest empty state with the research note", () => {
    const msg = composeEvening([], TODAY, "Looked at 3 finds from today's research.");
    expect(msg).toContain("Nothing from today cleared the relevance bar.");
    expect(msg).toContain("Looked at 3 finds from today's research.");
    expect(msg).toContain("/discoveries");
    expect(msg).not.toContain("Today's finds");
  });

  it("eveningWhy only claims what the scorer computed", () => {
    expect(eveningWhy(["ORBIT"], "AI/ML", "needs 8GB RAM — fits your 16GB")).toBe(
      "fits ORBIT; matches your AI/ML interest; needs 8GB RAM — fits your 16GB",
    );
    expect(eveningWhy([], null, "no stated requirements")).toBe("worth a look");
    expect(eveningWhy([], null, null)).toBe("worth a look");
  });

  it("no internal IDs can survive the evening path", () => {
    const msg = stripInternalIds(
      composeEvening([{ ...items[0], why: "fits ORBIT (orbit-discovery-0009)" }], TODAY),
    );
    expect(msg).not.toMatch(/orbit-\w+-\d+/);
  });
});
