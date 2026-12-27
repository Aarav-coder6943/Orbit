// Tests for the pure business logic: IST time helpers, schedule recurrence,
// validation, conflicts, and the priority engine.
// Run: npm test (vitest run) — no Workers runtime needed.

import { describe, it, expect } from "vitest";
import { todayIST, nowTimeIST, weekdayOfDate, addDays, dateToUtcMs } from "../src/time";
import {
  occursOn,
  occurrencesFor,
  activeMode,
  findConflicts,
  composeDay,
  validateScheduleInput,
  isValidDate,
  isValidTime,
  describeSchedule,
  type Schedule,
  type ScheduleException,
  type OperatingMode,
} from "../src/schedule";
import { scoreRecord, explainPriority } from "../src/priority";

// ---------- fixtures ----------

let schedCounter = 0;
function sched(over: Partial<Schedule>): Schedule {
  schedCounter++;
  return {
    id: `orbit-sched-${String(schedCounter).padStart(4, "0")}`,
    kind: "routine",
    title: "Test",
    weekdays: [1, 2, 3, 4, 5],
    date: null,
    start_time: "09:00",
    end_time: "14:30",
    starts_on: "2026-12-01",
    ends_on: null,
    interval: 1,
    status: "active",
    source: "telegram:1",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  };
}

const NO_EXC: ScheduleException[] = [];
const ctx = (date: string, exceptions: ScheduleException[] = NO_EXC) => ({
  date,
  exceptions,
});

// ---------- time.ts ----------

describe("time (IST)", () => {
  it("2026-12-05 is a Saturday", () => {
    expect(weekdayOfDate("2026-12-05")).toBe(6);
    expect(weekdayOfDate("2026-12-07")).toBe(1); // Monday
  });

  it("addDays rolls over months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01"); // 2026 not a leap year
  });

  it("dateToUtcMs is stable for date-only math", () => {
    expect(dateToUtcMs("2026-12-05")).toBe(Date.UTC(2026, 11, 5));
  });

  it("todayIST/nowTimeIST produce well-formed output", () => {
    expect(todayIST()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(nowTimeIST()).toMatch(/^\d{2}:\d{2}$/);
  });

  it("IST date differs from UTC date around midnight IST", () => {
    // 2026-12-04 20:00 UTC = 2026-12-05 01:30 IST → IST says the 5th.
    const d = new Date("2026-12-04T20:00:00Z");
    expect(todayIST(d)).toBe("2026-12-05");
    expect(nowTimeIST(d)).toBe("01:30");
    // 2026-12-05 00:30 UTC = 2026-12-05 06:00 IST → still the 5th.
    expect(todayIST(new Date("2026-12-05T00:30:00Z"))).toBe("2026-12-05");
  });
});

// ---------- schedule validation ----------

describe("validateScheduleInput", () => {
  const base = { kind: "routine", title: "School", weekdays: [1, 2, 3, 4, 5], start_time: "09:00", end_time: "14:30" };

  it("accepts a valid weekday routine", () => {
    expect(validateScheduleInput(base)).toBeNull();
  });

  it("accepts a valid one-off event", () => {
    expect(validateScheduleInput({ kind: "event", title: "Exam", date: "2026-12-20", start_time: "10:00", end_time: "13:00" })).toBeNull();
  });

  it("rejects missing title", () => {
    expect(validateScheduleInput({ ...base, title: "" })).toMatch(/title/);
  });

  it("rejects unknown kind", () => {
    expect(validateScheduleInput({ ...base, kind: "party" })).toMatch(/kind/);
  });

  it("rejects routine without weekdays", () => {
    expect(validateScheduleInput({ kind: "routine", title: "X" })).toMatch(/weekdays/);
  });

  it("rejects invalid weekday numbers", () => {
    expect(validateScheduleInput({ ...base, weekdays: [1, 9] })).toMatch(/0-6/);
  });

  it("rejects duplicate weekdays", () => {
    expect(validateScheduleInput({ ...base, weekdays: [1, 1] })).toMatch(/duplicate/);
  });

  it("rejects end before start", () => {
    expect(validateScheduleInput({ ...base, start_time: "14:00", end_time: "09:00" })).toMatch(/after start_time/);
  });

  it("rejects malformed times and dates", () => {
    expect(validateScheduleInput({ ...base, start_time: "25:99" })).toMatch(/HH:MM/);
    expect(validateScheduleInput({ kind: "event", title: "X", date: "2026-02-30" })).toMatch(/date/);
    expect(validateScheduleInput({ ...base, ends_on: "not-a-date" })).toMatch(/ends_on/);
  });

  it("rejects ends_on before starts_on", () => {
    expect(validateScheduleInput({ ...base, starts_on: "2026-12-10", ends_on: "2026-12-01" })).toMatch(/before/);
  });

  it("isValidDate rejects impossible calendar dates", () => {
    expect(isValidDate("2026-02-30")).toBe(false);
    expect(isValidDate("2026-13-01")).toBe(false);
    expect(isValidDate("2026-12-05")).toBe(true);
  });

  it("isValidTime accepts 24h format only", () => {
    expect(isValidTime("09:00")).toBe(true);
    expect(isValidTime("23:59")).toBe(true);
    expect(isValidTime("24:00")).toBe(false);
    expect(isValidTime("9:00")).toBe(false);
  });
});

// ---------- recurrence ----------

describe("occursOn", () => {
  const school = sched({ title: "School" }); // Mon-Fri 09:00-14:30

  it("occurs on weekdays, not weekends", () => {
    expect(occursOn(school, ctx("2026-12-07"))).toBe(true); // Monday
    expect(occursOn(school, ctx("2026-12-05"))).toBe(false); // Saturday
    expect(occursOn(school, ctx("2026-12-06"))).toBe(false); // Sunday
  });

  it("respects starts_on and ends_on bounds", () => {
    const bounded = sched({ starts_on: "2026-12-10", ends_on: "2026-12-12" });
    expect(occursOn(bounded, ctx("2026-12-09"))).toBe(false); // before start (Tue)
    expect(occursOn(bounded, ctx("2026-12-10"))).toBe(true); // Thu (in range)
    expect(occursOn(bounded, ctx("2026-12-14"))).toBe(false); // Mon but after end
    expect(occursOn(bounded, ctx("2026-12-11"))).toBe(true); // Fri (in range)
  });

  it("one-off event matches only its exact date", () => {
    const exam = sched({ kind: "event", title: "Exam", date: "2026-12-20", weekdays: null });
    expect(occursOn(exam, ctx("2026-12-20"))).toBe(true);
    expect(occursOn(exam, ctx("2026-12-21"))).toBe(false);
  });

  it("paused/cancelled schedules never occur", () => {
    expect(occursOn(sched({ status: "paused" }), ctx("2026-12-07"))).toBe(false);
    expect(occursOn(sched({ status: "cancelled" }), ctx("2026-12-07"))).toBe(false);
  });

  it("schedule-specific exception blocks only that schedule", () => {
    const exc: ScheduleException = {
      id: 1,
      schedule_id: school.id,
      date: "2026-12-07",
      kind: "cancelled",
      note: "holiday",
      source: "telegram:1",
      created_at: "",
    };
    const tuition = sched({ title: "Tuition", start_time: "16:00", end_time: "18:00" });
    expect(occursOn(school, ctx("2026-12-07", [exc]))).toBe(false);
    expect(occursOn(tuition, ctx("2026-12-07", [exc]))).toBe(true);
  });

  it("whole-day exception (schedule_id=null) blocks everything", () => {
    const off: ScheduleException = {
      id: 2,
      schedule_id: null,
      date: "2026-12-07",
      kind: "unavailable",
      note: "unavailable Sunday" /* actually Monday here, but semantics hold */,
      source: "telegram:1",
      created_at: "",
    };
    expect(occursOn(school, ctx("2026-12-07", [off]))).toBe(false);
    expect(occursOn(sched({ title: "Other" }), ctx("2026-12-07", [off]))).toBe(false);
    expect(occursOn(school, ctx("2026-12-08", [off]))).toBe(true); // next day unaffected
  });

  it("weekly interval=2 only occurs every other week from anchor", () => {
    // Anchor Monday 2026-12-07, interval 2 → occurs 12-07, 12-21, not 12-14.
    const biweekly = sched({ interval: 2, starts_on: "2026-12-07" });
    expect(occursOn(biweekly, ctx("2026-12-07"))).toBe(true);
    expect(occursOn(biweekly, ctx("2026-12-14"))).toBe(false);
    expect(occursOn(biweekly, ctx("2026-12-21"))).toBe(true);
  });
});

describe("occurrencesFor + conflicts", () => {
  it("splits active vs blocked and sorts by start time", () => {
    const school = sched({ title: "School", start_time: "09:00", end_time: "14:30" });
    const tuition = sched({ title: "Tuition", start_time: "16:00", end_time: "18:00" });
    const blockedExc: ScheduleException = {
      id: 3,
      schedule_id: school.id,
      date: "2026-12-07",
      kind: "cancelled",
      note: null,
      source: "t",
      created_at: "",
    };
    const { active, blocked } = occurrencesFor([school, tuition], ctx("2026-12-07", [blockedExc]));
    expect(active.map((i) => i.schedule.title)).toEqual(["Tuition"]);
    expect(blocked.map((i) => i.schedule.title)).toEqual(["School"]);
    expect(blocked[0].exception?.kind).toBe("cancelled");
  });

  it("finds overlapping timed items", () => {
    const a = sched({ title: "A", start_time: "10:00", end_time: "12:00" });
    const b = sched({ title: "B", start_time: "11:30", end_time: "13:00" });
    const c = sched({ title: "C", start_time: "14:00", end_time: "15:00" });
    const { active } = occurrencesFor([a, b, c], ctx("2026-12-07"));
    const conflicts = findConflicts(active);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].map((s) => s.title)).toEqual(["A", "B"]);
  });
});

describe("activeMode", () => {
  const modes: OperatingMode[] = [
    { id: 1, name: "exams", starts_on: "2026-12-15", ends_on: "2026-12-30", active: 1, source: "t", created_at: "" },
    { id: 2, name: "holidays", starts_on: "2026-12-24", ends_on: "2027-01-02", active: 1, source: "t", created_at: "" },
    { id: 3, name: "old", starts_on: "2026-11-01", ends_on: "2026-11-05", active: 1, source: "t", created_at: "" },
    { id: 4, name: "disabled", starts_on: "2026-12-01", ends_on: null, active: 0, source: "t", created_at: "" },
  ];

  it("returns null when no mode covers the date", () => {
    expect(activeMode(modes, "2026-12-10")).toBeNull();
  });

  it("returns the covering mode", () => {
    expect(activeMode(modes, "2026-12-16")?.name).toBe("exams");
  });

  it("returns the most recently started mode when overlapping", () => {
    expect(activeMode(modes, "2026-12-25")?.name).toBe("holidays");
  });

  it("ignores inactive modes and expired ranges", () => {
    expect(activeMode(modes, "2026-11-03")?.name).toBe("old"); // in range & active
    expect(activeMode(modes, "2026-11-06")).toBeNull(); // 'old' expired
    expect(activeMode(modes, "2026-12-10")).toBeNull(); // 'disabled' has active=0
  });
});

describe("describeSchedule", () => {
  it("formats a routine one-liner", () => {
    const s = sched({ title: "School", interval: 1 });
    const line = describeSchedule(s);
    expect(line).toContain("School");
    expect(line).toContain("09:00-14:30");
  });
});

describe("composeDay", () => {
  it("renders mode, schedule, cancellations and conflicts deterministically", () => {
    const school = sched({ title: "School", start_time: "09:00", end_time: "14:30" });
    const tuition = sched({ title: "Tuition", weekdays: [3], start_time: "17:00", end_time: "19:00" });
    const exam = sched({ kind: "event", title: "Math exam", date: "2026-12-09", weekdays: null, start_time: "10:00", end_time: "13:00" });
    const exc: ScheduleException = {
      id: 9,
      schedule_id: null,
      date: "2026-12-09",
      kind: "unavailable",
      note: "sick day",
      source: "t",
      created_at: "",
    };
    const mode: OperatingMode = { id: 1, name: "exams", starts_on: "2026-12-05", ends_on: "2026-12-20", active: 1, source: "t", created_at: "" };

    // 2026-12-09 is a Wednesday: school + tuition + exam all occur, but the
    // whole-day exception cancels everything.
    const out = composeDay([school, tuition, exam], [exc], [mode], "2026-12-09");
    expect(out).toContain("Mode: exams (until 2026-12-20)");
    expect(out).toContain("CANCELLED: School");
    expect(out).toContain("CANCELLED: Tuition");
    expect(out).toContain("CANCELLED: Math exam — sick day");

    // Without the exception: schedule lines + school/exam conflict.
    const clean = composeDay([school, tuition, exam], [], [mode], "2026-12-09");
    expect(clean).toContain("17:00-19:00 Tuition");
    expect(clean).toContain("10:00-13:00 Math exam");
    expect(clean).toContain("! CONFLICT: School overlaps Math exam");
  });

  it("shows normal mode and empty day when nothing scheduled", () => {
    const out = composeDay([], [], [], "2026-12-05");
    expect(out).toContain("Mode: normal");
    expect(out).toContain("(nothing scheduled)");
  });
});

// ---------- priority engine ----------

describe("scoreRecord", () => {
  const today = "2026-12-05";

  it("overdue + important scores critical", () => {
    const r = scoreRecord({ due_date: "2026-12-01", importance: 5, postpone_cost: 5, effort_minutes: 30, project_active: true }, today);
    expect(r.score).toBeGreaterThanOrEqual(75);
    expect(r.band).toBe("critical");
    expect(r.unknowns).toHaveLength(0);
  });

  it("distant deadline with no stated metadata scores low and discloses unknowns", () => {
    const r = scoreRecord({ due_date: "2027-06-01" }, today);
    expect(r.band).toMatch(/low|someday|medium/);
    expect(r.unknowns).toContain("importance not stated");
    expect(r.unknowns).toContain("effort not stated");
  });

  it("no due date contributes 0 urgency and is disclosed — never invented", () => {
    const r = scoreRecord({}, today);
    expect(r.unknowns).toContain("no due date stated");
    expect(r.factors.find((f) => f.name === "urgency")).toBeUndefined();
  });

  it("is monotonic in urgency: sooner deadline ≥ later deadline, all else equal", () => {
    const meta = { importance: 3, effort_minutes: 60, project_active: true };
    const soon = scoreRecord({ ...meta, due_date: "2026-12-06" }, today);
    const later = scoreRecord({ ...meta, due_date: "2026-12-20" }, today);
    expect(soon.score).toBeGreaterThanOrEqual(later.score);
  });

  it("is monotonic in importance", () => {
    const base = { due_date: "2026-12-10", effort_minutes: 60, project_active: true };
    const hi = scoreRecord({ ...base, importance: 5 }, today);
    const lo = scoreRecord({ ...base, importance: 1 }, today);
    expect(hi.score).toBeGreaterThan(lo.score);
  });

  it("blocked tasks do not outrank unblocked equivalents", () => {
    const base = { due_date: "2026-12-10", importance: 3, effort_minutes: 60, project_active: true };
    const free = scoreRecord(base, today);
    const blocked = scoreRecord({ ...base, depends_on: "orbit-project-0001" }, today);
    expect(free.score).toBeGreaterThan(blocked.score);
  });

  it("score stays within 0-100 and explanation covers every factor", () => {
    const r = scoreRecord({ due_date: "2026-12-05", importance: 4, postpone_cost: 2, effort_minutes: 120, depends_on: "x", project_active: true, stalled_days: 10 }, today);
    expect(r.score).toBeGreaterThanOrEqual(0);
    expect(r.score).toBeLessThanOrEqual(100);
    const expl = explainPriority(r);
    expect(expl).toContain("urgency");
    expect(expl).toContain("importance");
  });
});
