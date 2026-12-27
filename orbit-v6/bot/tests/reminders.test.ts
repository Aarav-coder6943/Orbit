// ORBIT 5.0 Phase 2 — reminders tests (pure logic: parsing, state machine,
// sweep decisions, buttons, formatting, idempotency).

import { describe, it, expect } from "vitest";
import {
  ONCE_GRACE_MS,
  RECURRING_GRACE_MS,
  STUCK_DELIVERING_MS,
  canTransition,
  classifyDue,
  confirmCreated,
  describeRecurrence,
  formatDue,
  formatRelative,
  formatRemindersList,
  formatUpcomingReminders,
  idempotencyKey,
  nextOccurrenceWithTime,
  parseRecurrence,
  parseRemButton,
  parseRemindInput,
  parseReschedulePrompt,
  parseWhen,
  recurrenceTimeOf,
  reminderButtons,
  reminderMessage,
  splitWhenTitle,
  type ReminderRow,
} from "../src/reminders";

// A fixed reference moment: Wednesday 9 Dec 2026, 10:00 IST.
const NOW = new Date("2026-12-09T04:30:00.000Z"); // 10:00 IST
const NOW_MS = NOW.getTime();

function isoPlus(min: number): string {
  return new Date(NOW_MS + min * 60_000).toISOString();
}

function row(partial: Partial<ReminderRow>): ReminderRow {
  return {
    id: "orbit-rem-1",
    kind: "once",
    title: "test",
    due_at: isoPlus(30),
    tz: "Asia/Kolkata",
    recurrence: null,
    status: "pending",
    chat_id: 1,
    user_id: 1,
    source: "command",
    delivery_attempts: 0,
    snooze_count: 0,
    last_error: null,
    delivered_at: null,
    completed_at: null,
    created_at: new Date(NOW_MS - 60_000).toISOString(),
    updated_at: new Date(NOW_MS - 60_000).toISOString(),
    ...partial,
  };
}

// ---------- parseWhen: relative ----------

describe("parseWhen — relative durations", () => {
  it("parses 'in 45 minutes'", () => {
    const r = parseWhen("in 45 minutes", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe(isoPlus(45));
  });

  it("parses 'in 2 hours' and 'in 3 days'", () => {
    const h = parseWhen("in 2 hours", NOW);
    const d = parseWhen("in 3 days", NOW);
    expect(h.ok && h.dueAt).toBe(isoPlus(120));
    expect(d.ok && d.dueAt).toBe(isoPlus(3 * 24 * 60));
  });

  it("parses word numbers and abbreviations", () => {
    const a = parseWhen("in an hour", NOW);
    const b = parseWhen("in 10 mins", NOW);
    expect(a.ok && a.dueAt).toBe(isoPlus(60));
    expect(b.ok && b.dueAt).toBe(isoPlus(10));
  });

  it("rejects absurd horizons (>10 years)", () => {
    const r = parseWhen("in 40000 days", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && !("clarify" in r)) expect(r.error).toContain("10 years");
  });
});

// ---------- parseWhen: explicit dates ----------

describe("parseWhen — explicit dates", () => {
  it("parses '2026-12-25 at 9am' as IST", () => {
    const r = parseWhen("2026-12-25 at 9am", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-25T03:30:00.000Z"); // 09:00 IST
  });

  it("parses '2026-12-25 17:30' (24h, no meridiem needed)", () => {
    const r = parseWhen("2026-12-25 17:30", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-25T12:00:00.000Z"); // 17:30 IST
  });

  it("parses '09:00' with leading zero as 24h (no AM/PM nag)", () => {
    const r = parseWhen("2026-12-25 09:00", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-25T03:30:00.000Z");
  });

  it("clarifies a date without a time", () => {
    const r = parseWhen("2026-12-25", NOW);
    expect(r).toEqual({ ok: false, clarify: expect.stringContaining("What time on 2026-12-25?") });
  });

  it("rejects impossible dates", () => {
    const r = parseWhen("2026-02-30 10:00", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && !("clarify" in r)) expect(r.error).toContain("not a real date");
  });

  it("clarifies a past explicit date instead of silently rolling", () => {
    const r = parseWhen("2026-01-01 22:00", NOW); // 22:00 is unambiguous 24h
    expect(r.ok).toBe(false);
    if (!r.ok && "clarify" in r) expect(r.clarify).toContain("already passed");
  });
});

// ---------- parseWhen: day references ----------

describe("parseWhen — day references", () => {
  it("parses 'tomorrow 9am'", () => {
    const r = parseWhen("tomorrow 9am", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-10T03:30:00.000Z"); // 09:00 IST
  });

  it("clarifies 'tomorrow' with no time", () => {
    const r = parseWhen("tomorrow", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && "clarify" in r) expect(r.clarify).toContain("What time on tomorrow?");
  });

  it("parses 'next monday 8:30 am' (Wed 9 Dec → Mon 14 Dec)", () => {
    const r = parseWhen("next monday 8:30 am", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-14T03:00:00.000Z"); // Mon 14 Dec 08:30 IST
  });

  it("parses bare 'monday 9am' as the soonest occurrence", () => {
    const r = parseWhen("monday 9am", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-14T03:30:00.000Z"); // next Monday
  });

  it("clarifies 1..12 without meridiem — never guesses", () => {
    const r = parseWhen("tomorrow 9", NOW);
    expect(r).toEqual({ ok: false, clarify: expect.stringContaining("AM or PM?") });
  });

  it("clarifies a past time today instead of rolling silently", () => {
    // NOW is 10:00 IST; 9am today has passed.
    const r = parseWhen("today 9am", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && "clarify" in r) expect(r.clarify).toContain("tomorrow instead?");
  });
});

// ---------- parseWhen: bare clock times ----------

describe("parseWhen — bare clock times", () => {
  it("'17:30' today is still ahead → today", () => {
    const r = parseWhen("17:30", NOW); // now 10:00
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-09T12:00:00.000Z");
  });

  it("'9am' already past today → tomorrow", () => {
    const r = parseWhen("9am", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.dueAt).toBe("2026-12-10T03:30:00.000Z");
  });

  it("clarifies a bare 1..12 hour", () => {
    const r = parseWhen("9", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && "clarify" in r) expect(r.clarify).toContain("AM or PM?");
  });

  it("rejects unreadable input with a format hint", () => {
    const r = parseWhen("banana", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && !("clarify" in r)) expect(r.error).toContain("in 45 minutes");
  });

  it("rejects trailing junk after a time (no silent word-dropping)", () => {
    const r = parseWhen("9am submit homework", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && !("clarify" in r)) expect(r.error).toContain("couldn't read");
  });

  it("rejects out-of-range minutes", () => {
    const r = parseWhen("at 9:99", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && !("clarify" in r)) expect(r.error).toContain("out of range");
  });
});

// ---------- splitWhenTitle ----------

describe("splitWhenTitle", () => {
  it("splits '/remind in 45 minutes submit homework'", () => {
    const r = splitWhenTitle("in 45 minutes submit homework", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.when).toBe("in 45 minutes");
      expect(r.title).toBe("submit homework");
    }
  });

  it("splits 'tomorrow 9am call mom'", () => {
    const r = splitWhenTitle("tomorrow 9am call mom", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.when).toBe("tomorrow 9am");
      expect(r.title).toBe("call mom");
    }
  });

  it("does not steal title words into the time (strict parsing)", () => {
    const r = splitWhenTitle("2026-12-25 17:30 submit report", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.title).toBe("submit report");
  });

  it("strips 'remind me to' prefixes", () => {
    const r = splitWhenTitle("remind me to in 2 hours stretch", NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.title).toBe("stretch");
  });

  it("errors when the title is missing", () => {
    const r = splitWhenTitle("in 45 minutes", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && !("clarify" in r)) expect(r.error).toContain("what to remind");
  });

  it("propagates clarification for ambiguous times", () => {
    const r = splitWhenTitle("tomorrow 9 call mom", NOW);
    expect(r.ok).toBe(false);
    if (!r.ok && "clarify" in r) expect(r.clarify).toContain("AM or PM?");
  });

  it("errors on empty input", () => {
    expect(splitWhenTitle("", NOW).ok).toBe(false);
    expect(splitWhenTitle("   ", NOW).ok).toBe(false);
  });
});

// ---------- parseRecurrence ----------

describe("parseRecurrence", () => {
  const now = NOW;

  it("'every day at 9am' → daily 09:00", () => {
    const r = parseRecurrence("every day at 9am", now);
    expect(r.kind).toBe("recurring");
    if (r.kind === "recurring") expect(r.value).toEqual({ recurrence: "daily", time: "09:00" });
  });

  it("'daily 17:30' → daily 17:30 (single-group regex must not leak the time as unit)", () => {
    const r = parseRecurrence("daily 17:30", now);
    expect(r.kind).toBe("recurring");
    if (r.kind === "recurring") expect(r.value).toEqual({ recurrence: "daily", time: "17:30" });
  });

  it("'every weekday at 8:30 am' → weekdays 08:30", () => {
    const r = parseRecurrence("every weekday at 8:30 am", now);
    expect(r.kind).toBe("recurring");
    if (r.kind === "recurring") expect(r.value).toEqual({ recurrence: "weekdays", time: "08:30" });
  });

  it("clarifies a bare 1..12 recurring time (never guesses AM/PM)", () => {
    const r = parseRecurrence("every weekday at 8:30", now);
    expect(r.kind).toBe("clarify");
    if (r.kind === "clarify") expect(r.question).toContain("AM or PM?");
  });

  it("'every monday 18:00' → weekly:1 18:00", () => {
    const r = parseRecurrence("every monday 18:00", now);
    expect(r.kind).toBe("recurring");
    if (r.kind === "recurring") expect(r.value).toEqual({ recurrence: "weekly:1", time: "18:00" });
  });

  it("not recurring → caller falls back to one-time", () => {
    expect(parseRecurrence("in 45 minutes", now).kind).toBe("not_recurring");
    expect(parseRecurrence("tomorrow 9am", now).kind).toBe("not_recurring");
  });

  it("clarifies a missing time", () => {
    const r = parseRecurrence("every day", now);
    expect(r.kind).toBe("clarify");
    if (r.kind === "clarify") expect(r.question).toContain("What time");
  });

  it("'every week' without a day is an error", () => {
    const r = parseRecurrence("every week at 9am", now);
    expect(r.kind).toBe("error");
  });
});

// ---------- nextOccurrenceWithTime ----------

describe("nextOccurrenceWithTime", () => {
  it("daily: later today when the time is still ahead", () => {
    // now Tue 10:00 IST → daily 17:30 → today 17:30 IST
    const at = nextOccurrenceWithTime("daily", "17:30", NOW_MS);
    expect(new Date(at).toISOString()).toBe("2026-12-09T12:00:00.000Z");
  });

  it("daily: tomorrow when today's time passed", () => {
    const at = nextOccurrenceWithTime("daily", "09:00", NOW_MS); // now 10:00
    expect(new Date(at).toISOString()).toBe("2026-12-10T03:30:00.000Z");
  });

  it("weekdays: skips the weekend", () => {
    // now Sat 12 Dec 10:00 IST → weekdays 09:00 → Mon 14 Dec 09:00
    const sat = new Date("2026-12-12T04:30:00.000Z").getTime();
    const at = nextOccurrenceWithTime("weekdays", "09:00", sat);
    expect(new Date(at).toISOString()).toBe("2026-12-14T03:30:00.000Z");
  });

  it("weekly:<d> fires only on its weekday", () => {
    // now Wed 9 Dec → weekly:1 (Monday) → Mon 14 Dec 18:00 IST
    const at = nextOccurrenceWithTime("weekly:1", "18:00", NOW_MS);
    expect(new Date(at).toISOString()).toBe("2026-12-14T12:30:00.000Z");
  });

  it("is strictly after the given moment", () => {
    const at = nextOccurrenceWithTime("daily", "10:00", NOW_MS); // now is 10:00 IST sharp
    expect(at).toBeGreaterThan(NOW_MS);
  });
});

describe("recurrenceTimeOf", () => {
  it("reads the IST wall-clock time back off a due_at", () => {
    expect(recurrenceTimeOf("2026-12-09T03:30:00.000Z")).toBe("09:00");
    expect(recurrenceTimeOf("2026-12-09T12:00:00.000Z")).toBe("17:30");
  });
});

// ---------- state machine ----------

describe("canTransition", () => {
  it("allows the happy path", () => {
    expect(canTransition("pending", "delivering")).toBe(true);
    expect(canTransition("delivering", "delivered")).toBe(true);
    expect(canTransition("delivered", "completed")).toBe(true);
  });

  it("allows snooze/reschedule returns to pending", () => {
    expect(canTransition("delivered", "pending")).toBe(true);
    expect(canTransition("failed", "pending")).toBe(true);
    expect(canTransition("delivering", "pending")).toBe(true); // interrupted claim recovery
  });

  it("forbids resurrection of terminal states", () => {
    expect(canTransition("completed", "pending")).toBe(false);
    expect(canTransition("completed", "delivering")).toBe(false);
    expect(canTransition("cancelled", "pending")).toBe(false);
    expect(canTransition("cancelled", "delivering")).toBe(false);
  });

  it("forbids skipping the delivery confirmation", () => {
    expect(canTransition("pending", "delivered")).toBe(false);
    expect(canTransition("pending", "completed")).toBe(false);
    expect(canTransition("delivering", "completed")).toBe(false);
  });

  it("allows cancel/fail from live states", () => {
    expect(canTransition("pending", "cancelled")).toBe(true);
    expect(canTransition("delivering", "failed")).toBe(true);
    expect(canTransition("delivered", "cancelled")).toBe(true);
  });
});

// ---------- sweep classification ----------

describe("classifyDue", () => {
  it("skips future reminders", () => {
    const a = classifyDue({ id: "x", kind: "once", status: "pending", due_at: isoPlus(10), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("skip");
  });

  it("claims a due one-time reminder (lateMs = how late)", () => {
    const a = classifyDue({ id: "x", kind: "once", status: "pending", due_at: isoPlus(-5), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("claim");
    if (a.action === "claim") expect(a.lateMs).toBe(5 * 60_000);
  });

  it("claims an on-time reminder with lateMs 0", () => {
    const a = classifyDue({ id: "x", kind: "once", status: "pending", due_at: isoPlus(0), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("claim");
    if (a.action === "claim") expect(a.lateMs).toBe(0);
  });

  it("expires a one-time reminder beyond the 6h grace (honest, no flood)", () => {
    const lateH = ONCE_GRACE_MS / 3_600_000 + 1;
    const a = classifyDue({ id: "x", kind: "once", status: "pending", due_at: isoPlus(-60 * lateH), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("expire_missed");
  });

  it("still claims a one-time reminder inside the grace window", () => {
    const a = classifyDue({ id: "x", kind: "once", status: "pending", due_at: isoPlus(-60 * (ONCE_GRACE_MS / 3_600_000 - 1)), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("claim");
  });

  it("recurring within grace claims (one late message)", () => {
    const a = classifyDue({ id: "x", kind: "recurring", status: "pending", due_at: isoPlus(-60), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("claim");
  });

  it("recurring beyond grace advances silently (no backlog replay)", () => {
    const lateH = RECURRING_GRACE_MS / 3_600_000 + 1;
    const a = classifyDue({ id: "x", kind: "recurring", status: "pending", due_at: isoPlus(-60 * lateH), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
    expect(a.action).toBe("advance_silent");
  });

  it("skips a live in-flight claim (duplicate sweep safety)", () => {
    const a = classifyDue({ id: "x", kind: "once", status: "delivering", due_at: isoPlus(-5), delivery_attempts: 1, updated_at: new Date(NOW_MS - 1000).toISOString() }, NOW_MS);
    expect(a.action).toBe("skip");
  });

  it("recovers a claim stuck longer than the timeout", () => {
    const a = classifyDue({ id: "x", kind: "once", status: "delivering", due_at: isoPlus(-5), delivery_attempts: 1, updated_at: new Date(NOW_MS - STUCK_DELIVERING_MS - 1000).toISOString() }, NOW_MS);
    expect(a.action).toBe("recover_interrupted");
  });

  it("never touches terminal states", () => {
    for (const status of ["completed", "cancelled", "failed", "delivered"] as const) {
      const a = classifyDue({ id: "x", kind: "once", status, due_at: isoPlus(-5), delivery_attempts: 0, updated_at: new Date(NOW_MS).toISOString() }, NOW_MS);
      expect(a.action).toBe("skip");
    }
  });
});

// ---------- buttons ----------

describe("parseRemButton", () => {
  it("parses valid protocol tokens", () => {
    expect(parseRemButton("rem:orbit-rem-12:done")).toEqual({ id: "orbit-rem-12", action: "done" });
    expect(parseRemButton("rem:orbit-rem-3:s15")).toEqual({ id: "orbit-rem-3", action: "s15" });
    expect(parseRemButton("rem:orbit-rem-3:re")).toEqual({ id: "orbit-rem-3", action: "re" });
    expect(parseRemButton("rem:orbit-rem-3:stop")).toEqual({ id: "orbit-rem-3", action: "stop" });
  });

  it("rejects anything that is not a rem token", () => {
    expect(parseRemButton("refresh:1")).toBeNull();
    expect(parseRemButton("rem:orbit-rem-1:delete")).toBeNull();
    expect(parseRemButton("rem:bad-id:done")).toBeNull();
    expect(parseRemButton("rem:orbit-rem-1:done:extra")).toBeNull();
    expect(parseRemButton("")).toBeNull();
  });
});

describe("reminderButtons", () => {
  it("one-time: Done + snooze + reschedule, no Stop", () => {
    const kb = JSON.stringify(reminderButtons("orbit-rem-1", "once"));
    expect(kb).toContain("rem:orbit-rem-1:done");
    expect(kb).toContain("rem:orbit-rem-1:s5");
    expect(kb).toContain("rem:orbit-rem-1:s15");
    expect(kb).toContain("rem:orbit-rem-1:s30");
    expect(kb).toContain("rem:orbit-rem-1:re");
    expect(kb).not.toContain(":stop");
  });

  it("recurring: explicit Stop so Done never silently kills the series", () => {
    const kb = JSON.stringify(reminderButtons("orbit-rem-2", "recurring"));
    expect(kb).toContain("rem:orbit-rem-2:stop");
    expect(kb).toContain("rem:orbit-rem-2:done");
  });

  it("every button round-trips through parseRemButton", () => {
    const kb = reminderButtons("orbit-rem-9", "recurring") as { inline_keyboard: { callback_data: string }[][] };
    for (const rowBtns of kb.inline_keyboard) {
      for (const b of rowBtns) expect(parseRemButton(b.callback_data)).not.toBeNull();
    }
  });
});

// ---------- formatting ----------

describe("formatDue / formatRelative", () => {
  it("formatDue carries the IST clock time", () => {
    expect(formatDue(isoPlus(0))).toContain("10:00");
    expect(formatDue(isoPlus(0))).toContain("IST");
  });

  it("formatRelative for future times", () => {
    expect(formatRelative(isoPlus(45), NOW_MS)).toBe("in 45m");
    expect(formatRelative(isoPlus(135), NOW_MS)).toBe("in 2h 15m");
    expect(formatRelative(isoPlus(60 * 24 * 3), NOW_MS)).toBe("in 3d");
  });

  it("formatRelative marks lateness honestly", () => {
    expect(formatRelative(isoPlus(-12), NOW_MS)).toBe("12m late");
    expect(formatRelative(isoPlus(-90), NOW_MS)).toBe("1h 30m late");
  });
});

describe("reminderMessage", () => {
  const base = { id: "orbit-rem-7", title: "submit homework", due_at: isoPlus(30), kind: "once" as const, recurrence: null };

  it("is an alarm: title + scheduled time + id", () => {
    const msg = reminderMessage(base, NOW_MS);
    expect(msg).toContain("⏰ REMINDER");
    expect(msg).toContain("submit homework");
    expect(msg).toContain("Scheduled:");
    expect(msg).toContain("orbit-rem-7");
  });

  it("adds a lateness note only past 5 minutes", () => {
    expect(reminderMessage(base, NOW_MS)).not.toContain("was due");
    const late = reminderMessage({ ...base, due_at: isoPlus(-30) }, NOW_MS);
    expect(late).toContain("was due");
    expect(late).toContain("30m late");
  });

  it("describes recurring reminders", () => {
    const msg = reminderMessage({ ...base, kind: "recurring", recurrence: "daily", due_at: isoPlus(30) }, NOW_MS);
    expect(msg).toContain("Repeats: daily at 10:30 AM");
  });
});

describe("describeRecurrence", () => {
  it("renders each recurrence in plain words", () => {
    expect(describeRecurrence("daily", "09:00")).toBe("daily at 9:00 AM");
    expect(describeRecurrence("weekdays", "17:30")).toBe("weekdays at 5:30 PM");
    expect(describeRecurrence("weekly:0", "08:00")).toBe("every Sun at 8:00 AM");
    expect(describeRecurrence("weekly:5", "18:45")).toBe("every Fri at 6:45 PM");
  });
});

describe("formatRemindersList", () => {
  it("empty state teaches how to create one", () => {
    const out = formatRemindersList([], NOW_MS);
    expect(out).toContain("No reminders");
    expect(out).toContain("/remind in 45 minutes");
  });

  it("groups by status with ids and times", () => {
    const rows = [
      row({ id: "orbit-rem-1", status: "pending", title: "a" }),
      row({ id: "orbit-rem-2", status: "delivered", title: "b" }),
      row({ id: "orbit-rem-3", status: "completed", title: "c" }),
      row({ id: "orbit-rem-4", status: "failed", last_error: "telegram 403", title: "d" }),
    ];
    const out = formatRemindersList(rows, NOW_MS);
    expect(out).toContain("Pending:");
    expect(out).toContain("Waiting on you");
    expect(out).toContain("Completed:");
    expect(out).toContain("Missed/expired:");
    expect(out).toContain("telegram 403");
    expect(out).toContain("orbit-rem-1");
  });

  it("shows recurrence and lateness for pending rows", () => {
    const rows = [row({ id: "orbit-rem-9", kind: "recurring", recurrence: "daily", due_at: isoPlus(-30), title: "water plants" })];
    const out = formatRemindersList(rows, NOW_MS);
    expect(out).toContain("repeats daily at 9:30 AM");
    expect(out).toContain("30m late");
  });
});

describe("confirmCreated", () => {
  it("confirms with id, time and relative distance", () => {
    const out = confirmCreated("orbit-rem-5", "submit homework", isoPlus(45), NOW_MS, "once");
    expect(out).toContain("Reminder set: submit homework");
    expect(out).toContain("orbit-rem-5");
    expect(out).toContain("in 45m");
  });

  it("includes the recurrence for recurring reminders", () => {
    const out = confirmCreated("orbit-rem-6", "water plants", isoPlus(30), NOW_MS, "recurring", "daily");
    expect(out).toContain("Repeats: daily at 10:30 AM");
  });
});

describe("formatUpcomingReminders (Phase 4 day views)", () => {
  it("returns empty when nothing is due (callers skip the section)", () => {
    expect(formatUpcomingReminders([], NOW_MS)).toBe("");
    expect(formatUpcomingReminders([row({ status: "completed" })], NOW_MS)).toBe("");
    expect(formatUpcomingReminders([row({ status: "failed" })], NOW_MS)).toBe("");
    expect(formatUpcomingReminders([row({ status: "cancelled" })], NOW_MS)).toBe("");
  });

  it("lists pending and delivering rows sorted by due time with ids", () => {
    const rows = [
      row({ id: "orbit-rem-later", due_at: isoPlus(120), title: "later" }),
      row({ id: "orbit-rem-soon", due_at: isoPlus(20), title: "soon" }),
      row({ id: "orbit-rem-delivering", due_at: isoPlus(60), status: "delivering", title: "in flight" }),
    ];
    const out = formatUpcomingReminders(rows, NOW_MS);
    expect(out).toContain("Reminders:");
    expect(out.indexOf("orbit-rem-soon")).toBeLessThan(out.indexOf("orbit-rem-delivering"));
    expect(out.indexOf("orbit-rem-delivering")).toBeLessThan(out.indexOf("orbit-rem-later"));
    expect(out).toContain("in 20m");
  });

  it("marks recurrence on recurring rows", () => {
    const out = formatUpcomingReminders(
      [row({ kind: "recurring", recurrence: "daily", title: "water plants" })],
      NOW_MS,
    );
    expect(out).toContain("[repeats daily at 10:30 AM]");
  });

  it("hides delivered rows — those live behind the alarm buttons", () => {
    const out = formatUpcomingReminders([row({ status: "delivered" }), row({ status: "pending" })], NOW_MS);
    expect(out).toContain("orbit-rem-1");
    expect(out.match(/orbit-rem-/g)).toHaveLength(1);
  });
});

// ---------- idempotency ----------

describe("idempotencyKey", () => {
  it("same chat + title + due = same key", () => {
    const a = idempotencyKey(1, "Submit Homework", isoPlus(30));
    const b = idempotencyKey(1, "  submit homework ", isoPlus(30));
    expect(a).toBe(b);
  });

  it("different due time = different key", () => {
    expect(idempotencyKey(1, "x", isoPlus(30))).not.toBe(idempotencyKey(1, "x", isoPlus(31)));
  });

  it("different chat = different key", () => {
    expect(idempotencyKey(1, "x", isoPlus(30))).not.toBe(idempotencyKey(2, "x", isoPlus(30)));
  });
});

// ---------- parseRemindInput (unified /remind) ----------

describe("parseRemindInput", () => {
  it("one-time: splits when + title", () => {
    const r = parseRemindInput("in 45 minutes submit homework", NOW);
    expect(r).toEqual({ ok: true, kind: "once", when: "in 45 minutes", title: "submit homework" });
  });

  it("recurring: keeps the whole spec, title gets the rest", () => {
    const r = parseRemindInput("every day at 9am water plants", NOW);
    expect(r).toEqual({ ok: true, kind: "recurring", recurrence: "daily", time: "09:00", title: "water plants" });
  });

  it("recurring weekday with meridiem in the middle of the title split", () => {
    const r = parseRemindInput("every weekday at 8:30 am pack bag", NOW);
    expect(r).toEqual({ ok: true, kind: "recurring", recurrence: "weekdays", time: "08:30", title: "pack bag" });
  });

  it("weekly: 'every monday 18:00 gym' → weekly:1, title 'gym'", () => {
    const r = parseRemindInput("every monday 18:00 gym", NOW);
    expect(r).toEqual({ ok: true, kind: "recurring", recurrence: "weekly:1", time: "18:00", title: "gym" });
  });

  it("recurring with no title is an error, not a silent no-op", () => {
    const r = parseRemindInput("every day at 9am", NOW);
    expect(r).toEqual({ ok: false, error: expect.stringContaining("add what to remind") });
  });

  it("recurring with no time asks for the time", () => {
    const r = parseRemindInput("every day water plants", NOW);
    expect(r).toEqual({ ok: false, clarify: expect.stringContaining("What time") });
  });

  it("'daily water plants' (forgot the time) surfaces the recurrence question", () => {
    const r = parseRemindInput("daily water plants", NOW);
    expect(r).toEqual({ ok: false, clarify: expect.stringContaining("What time") });
  });

  it("one-time ambiguity still clarifies", () => {
    const r = parseRemindInput("tomorrow 9 call mom", NOW);
    expect(r).toEqual({ ok: false, clarify: expect.stringContaining("AM or PM?") });
  });

  it("garbage falls through to the format hint", () => {
    const r = parseRemindInput("banana", NOW);
    expect(r).toEqual({ ok: false, error: expect.stringContaining("in 45 minutes") });
  });

  it("empty input is usage", () => {
    expect(parseRemindInput("", NOW)).toEqual({ ok: false, error: expect.stringContaining("usage:") });
  });

  it("strips 'remind me to' prefixes", () => {
    const r = parseRemindInput("remind me to in 2 hours stretch", NOW);
    expect(r).toEqual({ ok: true, kind: "once", when: "in 2 hours", title: "stretch" });
  });

  it("plain one-time date form keeps its title", () => {
    const r = parseRemindInput("2026-12-25 17:30 submit report", NOW);
    expect(r).toEqual({ ok: true, kind: "once", when: "2026-12-25 17:30", title: "submit report" });
  });
});

// ---------- reschedule prompt ----------

describe("parseReschedulePrompt", () => {
  it("parses a valid prompt", () => {
    const raw = JSON.stringify({ id: "orbit-rem-4", set_at: new Date(NOW_MS).toISOString() });
    expect(parseReschedulePrompt(raw)).toEqual({ id: "orbit-rem-4", set_at: new Date(NOW_MS).toISOString() });
  });

  it("rejects null, garbage, bad ids and bad dates", () => {
    expect(parseReschedulePrompt(null)).toBeNull();
    expect(parseReschedulePrompt("not json")).toBeNull();
    expect(parseReschedulePrompt("{}")).toBeNull();
    expect(parseReschedulePrompt(JSON.stringify({ id: "evil", set_at: new Date().toISOString() }))).toBeNull();
    expect(parseReschedulePrompt(JSON.stringify({ id: "orbit-rem-1", set_at: "someday" }))).toBeNull();
  });

  it("a stale prompt (>10 min) is the caller's responsibility, but parse never throws", () => {
    const raw = JSON.stringify({ id: "orbit-rem-1", set_at: new Date(NOW_MS - 11 * 60_000).toISOString() });
    expect(parseReschedulePrompt(raw)).not.toBeNull();
  });
});
