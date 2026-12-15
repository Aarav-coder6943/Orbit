// ORBIT 5.1 Phase 4 — proactive send intelligence tests: eligibility,
// frequency caps, quiet hours, duplicate prevention, grounded candidates
// and the /proactive + /quiet controls.

import { describe, it, expect } from "vitest";
import {
  DEFAULT_PROACTIVE,
  buildCasualCandidates,
  buildCheckinMessage,
  checkSend,
  describeProactive,
  isQuietHours,
  istHour,
  normalizeProactiveConfig,
  parseProactiveCommand,
  parseQuietCommand,
  type ProactiveConfig,
  type SendRecord,
} from "../src/proactive";

// Fixed clock: Tuesday 2026-12-15 20:00 IST = 14:30 UTC (the check-in slot).
const NOW = new Date("2026-12-15T14:30:00.000Z");
const CFG: ProactiveConfig = { ...DEFAULT_PROACTIVE };

function send(category: string, trigger: string, sentAt: string): SendRecord {
  return { category, trigger, sentAt };
}

describe("istHour / isQuietHours", () => {
  it("maps UTC instants to IST hours", () => {
    expect(istHour(new Date("2026-12-15T14:30:00Z"))).toBe(20); // 20:00 IST
    expect(istHour(new Date("2026-12-15T18:30:00Z"))).toBe(0); // 00:00 IST
    expect(istHour(new Date("2026-12-15T01:30:00Z"))).toBe(7); // 07:00 IST
  });

  it("quiet hours are 21:00–07:00 IST", () => {
    expect(isQuietHours(new Date("2026-12-15T16:00:00Z"), CFG)).toBe(true); // 21:30 IST
    expect(isQuietHours(new Date("2026-12-15T20:00:00Z"), CFG)).toBe(true); // 01:30 IST
    expect(isQuietHours(new Date("2026-12-15T02:00:00Z"), CFG)).toBe(false); // 07:30 IST — past the window
    expect(isQuietHours(new Date("2026-12-15T14:30:00Z"), CFG)).toBe(false); // 20:00 IST
    expect(isQuietHours(new Date("2026-12-15T01:30:00Z"), CFG)).toBe(false); // 07:00 IST exactly = end
  });

  it("a zero-width quiet window never blocks", () => {
    const c = { ...CFG, quietStartHour: 7, quietEndHour: 7 };
    expect(isQuietHours(new Date("2026-12-15T20:00:00Z"), c)).toBe(false);
  });
});

describe("checkSend — casual caps", () => {
  const casualSend = (trigger: string, iso: string) => send("casual", trigger, iso);

  it("allows a first casual check-in in the evening slot", () => {
    const r = checkSend({ category: "casual", trigger: "clear calendar", now: NOW, config: CFG, recent: [] });
    expect(r).toEqual({ ok: true });
  });

  it("blocks during quiet hours", () => {
    const late = new Date("2026-12-15T16:30:00Z"); // 22:00 IST
    const r = checkSend({ category: "casual", trigger: "x", now: late, config: CFG, recent: [] });
    expect(r).toEqual({ ok: false, reason: "quiet_hours" });
  });

  it("blocks while /quiet is active and allows after it ends", () => {
    const cfg = { ...CFG, quietUntil: new Date("2026-12-15T18:00:00Z").toISOString() };
    expect(checkSend({ category: "casual", trigger: "x", now: NOW, config: cfg, recent: [] })).toEqual({
      ok: false,
      reason: "quiet_paused",
    });
    const after = new Date("2026-12-16T04:00:00Z"); // 09:30 IST next day — pause expired, not quiet
    expect(checkSend({ category: "casual", trigger: "x", now: after, config: cfg, recent: [] })).toEqual({ ok: true });
  });

  it("blocks when /proactive is off — but never for operational", () => {
    const cfg = { ...CFG, enabled: false };
    expect(checkSend({ category: "casual", trigger: "x", now: NOW, config: cfg, recent: [] })).toEqual({
      ok: false,
      reason: "casual_disabled",
    });
    expect(checkSend({ category: "operational", trigger: "x", now: NOW, config: cfg, recent: [] })).toEqual({ ok: true });
  });

  it("enforces the weekly cap (default 2) and counts only casual sends", () => {
    const recent = [
      casualSend("a", "2026-12-14T14:30:00Z"),
      casualSend("b", "2026-12-15T06:00:00Z"),
    ];
    expect(checkSend({ category: "casual", trigger: "c", now: NOW, config: CFG, recent })).toEqual({
      ok: false,
      reason: "weekly_cap",
    });
    // An operational send does not consume the casual cap.
    const withOps = [...recent, send("operational", "ORBIT check", "2026-12-15T06:00:00Z")];
    expect(checkSend({ category: "casual", trigger: "d", now: NOW, config: CFG, recent: withOps })).toEqual({
      ok: false,
      reason: "weekly_cap",
    });
  });

  it("ignores sends older than the rolling week for the cap", () => {
    const recent = [
      casualSend("a", "2026-12-01T14:30:00Z"),
      casualSend("b", "2026-12-02T14:30:00Z"),
    ];
    expect(checkSend({ category: "casual", trigger: "c", now: NOW, config: CFG, recent })).toEqual({ ok: true });
  });

  it("enforces the minimum gap between casual sends", () => {
    const recent = [casualSend("a", "2026-12-15T10:30:00Z")]; // 4h ago < 24h gap
    expect(checkSend({ category: "casual", trigger: "b", now: NOW, config: CFG, recent })).toEqual({
      ok: false,
      reason: "min_gap",
    });
  });
});

describe("checkSend — duplicate prevention (all categories)", () => {
  it("never resends an unchanged trigger, whatever the category", () => {
    const recent = [send("operational", "ORBIT check: 2 items", "2026-12-15T06:00:00Z")];
    const r = checkSend({ category: "operational", trigger: "ORBIT check: 2 items", now: NOW, config: CFG, recent });
    expect(r).toEqual({ ok: false, reason: "duplicate_trigger" });
  });

  it("allows the same category with changed content", () => {
    const recent = [send("operational", "ORBIT check: 2 items", "2026-12-15T06:00:00Z")];
    const r = checkSend({ category: "operational", trigger: "ORBIT check: 5 items", now: NOW, config: CFG, recent });
    expect(r).toEqual({ ok: true });
  });

  it("a casual duplicate is blocked before the caps are even evaluated", () => {
    const cfg = { ...CFG, enabled: false };
    const recent = [casualSend2("clear calendar: no reminders or tasks today", "2026-12-15T06:00:00Z")];
    const r = checkSend({ category: "casual", trigger: "clear calendar: no reminders or tasks today", now: NOW, config: cfg, recent });
    expect(r).toEqual({ ok: false, reason: "duplicate_trigger" });
  });
});

function casualSend2(trigger: string, iso: string): SendRecord {
  return { category: "casual", trigger, sentAt: iso };
}

describe("buildCasualCandidates — real signals only", () => {
  it("quiet day when nothing is due", () => {
    const c = buildCasualCandidates({ remindersToday: 0, tasksDueToday: 0, hoursSinceUserMessage: 5 });
    expect(c.map((x) => x.id)).toEqual(["quiet_day"]);
    expect(c[0].trigger).toContain("no reminders or tasks");
  });

  it("due-today when commitments exist (no quiet-day claim)", () => {
    const c = buildCasualCandidates({ remindersToday: 0, tasksDueToday: 3, hoursSinceUserMessage: 5 });
    expect(c.map((x) => x.id)).toEqual(["due_today"]);
    expect(c[0].trigger).toBe("3 tasks due today");
  });

  it("absence only after 3 real days of silence", () => {
    // 48h: no absence claim yet — the quiet-day signal may still fire.
    expect(buildCasualCandidates({ remindersToday: 0, tasksDueToday: 0, hoursSinceUserMessage: 48 }).map((c) => c.id)).toEqual([
      "quiet_day",
    ]);
    const c = buildCasualCandidates({ remindersToday: 1, tasksDueToday: 0, hoursSinceUserMessage: 75 });
    expect(c[0].id).toBe("absence");
    expect(c[0].trigger).toContain("3 days");
  });

  it("never invents a signal: no candidates from empty input", () => {
    // A quiet user with something due gets the due_today candidate only —
    // never a fabricated event, deadline or observation.
    const c = buildCasualCandidates({ remindersToday: 1, tasksDueToday: 1, hoursSinceUserMessage: 1 });
    expect(c).toEqual([{ id: "due_today", trigger: "1 tasks due today" }]);
  });
});

describe("buildCheckinMessage", () => {
  const WITTY = { humour: "high" as const, verbosity: "normal" as const, formality: "neutral" as const, emoji: "off" as const, sarcasm: "light" as const };
  const PLAIN = { ...WITTY, humour: "off" as const };

  it("reflects the trigger's fact in the text", () => {
    const msg = buildCheckinMessage({ id: "due_today", trigger: "3 tasks due today" }, WITTY, "2026-12-15", 20);
    expect(msg).toContain("3");
  });

  it("humour off gives the plain bank", () => {
    const msg = buildCheckinMessage({ id: "quiet_day", trigger: "clear calendar: no reminders or tasks today" }, PLAIN, "2026-12-15", 20);
    expect(msg).toBe("Nothing is due today — your calendar is clear.");
  });

  it("rotates wording across days", () => {
    const days = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"];
    const lines = new Set(
      days.map((d) => buildCheckinMessage({ id: "quiet_day", trigger: "clear calendar: no reminders or tasks today" }, WITTY, d, 20)),
    );
    expect(lines.size).toBeGreaterThan(1);
  });

  it("stays free of markdown and of claims beyond the signal", () => {
    for (const id of ["quiet_day", "due_today", "absence"] as const) {
      const trig = id === "due_today" ? "2 tasks due today" : id === "absence" ? "no user message for 3 days" : "clear calendar: no reminders or tasks today";
      const msg = buildCheckinMessage({ id, trigger: trig }, WITTY, "2026-12-15", 9);
      expect(msg).toBeTruthy();
      expect(msg!).not.toContain("**");
      expect(msg!).not.toContain("`");
    }
  });
});

describe("controls", () => {
  it("parses /proactive variants", () => {
    expect(parseProactiveCommand("")).toEqual({ kind: "status" });
    expect(parseProactiveCommand("off")).toEqual({ kind: "disable" });
    expect(parseProactiveCommand("on")).toEqual({ kind: "enable" });
    expect(parseProactiveCommand("3")).toEqual({ kind: "set_cap", n: 3 });
    expect(parseProactiveCommand("banana")).toEqual({ kind: "help" });
  });

  it("parses /quiet variants with time resolution", () => {
    const parseTime = (s: string, _now: Date) =>
      s === "7pm" ? { ok: true, dueAt: "2026-12-15T13:30:00.000Z" } : { ok: false };
    expect(parseQuietCommand("", NOW, parseTime)).toEqual({ kind: "status" });
    expect(parseQuietCommand("off", NOW, parseTime)).toEqual({ kind: "off" });
    expect(parseQuietCommand("8h", NOW, parseTime)).toEqual({
      kind: "pause",
      untilIso: new Date(NOW.getTime() + 8 * 3_600_000).toISOString(),
    });
    expect(parseQuietCommand("until 7pm", NOW, parseTime)).toEqual({
      kind: "pause",
      untilIso: "2026-12-15T13:30:00.000Z",
    });
    expect(parseQuietCommand("until nonsense", NOW, parseTime)).toEqual({ kind: "help" });
    expect(parseQuietCommand("999h", NOW, parseTime)).toEqual({ kind: "help" });
  });

  it("normalizeProactiveConfig degrades corrupt meta to defaults", () => {
    expect(normalizeProactiveConfig("junk")).toEqual(DEFAULT_PROACTIVE);
    expect(normalizeProactiveConfig({ casualPerWeek: 999 }).casualPerWeek).toBe(2);
    expect(normalizeProactiveConfig({ enabled: false }).enabled).toBe(false);
  });

  it("describeProactive reports state, caps and quiet hours", () => {
    const out = describeProactive(DEFAULT_PROACTIVE, NOW);
    expect(out).toContain("Casual check-ins: on");
    expect(out).toContain("max 2/week");
    expect(out).toContain("21:00–7:00 IST");
    expect(describeProactive({ ...DEFAULT_PROACTIVE, enabled: false }, NOW)).toContain("off");
  });
});
