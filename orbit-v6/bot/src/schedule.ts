// Recurring schedule engine — pure logic, no I/O, unit-tested (vitest).
// All dates YYYY-MM-DD, times HH:MM 24h, timezone Asia/Kolkata (IST).
//
// Design rules:
// - Recurring (routine) vs one-off (event) are distinct kinds.
// - Exceptions (holidays/cancellations) override occurrences without
//   mutating the underlying schedule.
// - Validation rejects malformed input; nothing here ever invents dates.

import { weekdayOfDate, dateToUtcMs } from "./time";

export type ScheduleKind = "routine" | "event" | "availability";
export type ScheduleStatus = "active" | "paused" | "cancelled";
export type ExceptionKind = "unavailable" | "cancelled";

export interface Schedule {
  id: string;
  kind: ScheduleKind;
  title: string;
  weekdays: number[] | null; // 0=Sun … 6=Sat; null for one-off events
  date: string | null; // one-off events only
  start_time: string | null; // HH:MM, null = all day
  end_time: string | null;
  starts_on: string; // YYYY-MM-DD
  ends_on: string | null;
  interval: number; // weeks between occurrences (>=1)
  status: ScheduleStatus;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface ScheduleException {
  id: number;
  schedule_id: string | null; // null = whole-day exception
  date: string;
  kind: ExceptionKind;
  note: string | null;
  source: string;
  created_at: string;
}

export interface OperatingMode {
  id: number;
  name: string;
  starts_on: string;
  ends_on: string | null;
  active: number;
  source: string;
  created_at: string;
}

export const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export function isValidTime(t: unknown): t is string {
  return typeof t === "string" && TIME_RE.test(t);
}

export function isValidDate(d: unknown): d is string {
  if (typeof d !== "string" || !DATE_RE.test(d)) return false;
  const ms = dateToUtcMs(d);
  // Rejects 2026-02-30 style dates: they roll over to another month.
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === d;
}

export interface ScheduleInput {
  kind?: unknown;
  title?: unknown;
  weekdays?: unknown;
  date?: unknown;
  start_time?: unknown;
  end_time?: unknown;
  starts_on?: unknown;
  ends_on?: unknown;
  interval?: unknown;
}

/** Validate a schedule from the LLM. Returns an error string, or null if valid. */
export function validateScheduleInput(inp: ScheduleInput): string | null {
  const kind = inp.kind;
  if (kind !== "routine" && kind !== "event" && kind !== "availability") {
    return "kind must be routine, event or availability";
  }
  if (typeof inp.title !== "string" || !inp.title.trim()) return "title is required";
  if (inp.title.length > 120) return "title too long (max 120)";

  if (kind === "event") {
    if (!isValidDate(inp.date)) return "event needs a date (YYYY-MM-DD)";
  } else {
    if (!Array.isArray(inp.weekdays) || inp.weekdays.length === 0) {
      return "routine/availability needs weekdays array (0=Sun…6=Sat)";
    }
    for (const d of inp.weekdays) {
      if (!Number.isInteger(d) || (d as number) < 0 || (d as number) > 6) {
        return "weekdays must be integers 0-6 (0=Sun)";
      }
    }
    if (new Set(inp.weekdays as number[]).size !== (inp.weekdays as number[]).length) {
      return "weekdays contains duplicates";
    }
  }

  if (inp.start_time != null && !isValidTime(inp.start_time)) return "start_time must be HH:MM (24h)";
  if (inp.end_time != null && !isValidTime(inp.end_time)) return "end_time must be HH:MM (24h)";
  if (inp.start_time != null && inp.end_time != null && inp.end_time <= inp.start_time) {
    return "end_time must be after start_time";
  }
  if (inp.starts_on != null && !isValidDate(inp.starts_on)) return "starts_on must be YYYY-MM-DD";
  if (inp.ends_on != null && !isValidDate(inp.ends_on)) return "ends_on must be YYYY-MM-DD";
  if (isValidDate(inp.starts_on as string) && isValidDate(inp.ends_on as string) &&
      (inp.ends_on as string) < (inp.starts_on as string)) {
    return "ends_on is before starts_on";
  }
  if (inp.interval != null) {
    const n = Number(inp.interval);
    if (!Number.isInteger(n) || n < 1 || n > 52) return "interval must be 1-52 weeks";
  }
  return null;
}

export interface OccurrenceContext {
  date: string; // YYYY-MM-DD being checked
  exceptions: ScheduleException[];
}

/** Does this schedule occur on the given date? */
export function occursOn(s: Schedule, ctx: OccurrenceContext): boolean {
  if (s.status !== "active") return false;
  const { date } = ctx;

  // One-off event: exact date match, within no range logic beyond ends_on.
  if (s.kind === "event") {
    if (s.date !== date) return false;
  } else {
    // Range bounds (both inclusive).
    if (date < s.starts_on) return false;
    if (s.ends_on && date > s.ends_on) return false;

    const wd = weekdayOfDate(date);
    if (!s.weekdays || !s.weekdays.includes(wd)) return false;

    // Weekly interval: anchor at starts_on's week (Monday-based week start
    // is irrelevant — we compare whole weeks from the anchor date).
    if (s.interval > 1) {
      const anchorWd = weekdayOfDate(s.starts_on);
      const anchorWeekStart = dateToUtcMs(s.starts_on) - anchorWd * DAY_MS;
      const thisWeekStart = dateToUtcMs(date) - wd * DAY_MS;
      const weeks = Math.round((thisWeekStart - anchorWeekStart) / (7 * DAY_MS));
      if (weeks % s.interval !== 0) return false;
    }
  }

  // Exceptions: schedule-specific or whole-day.
  for (const e of ctx.exceptions) {
    if (e.date !== date) continue;
    if (e.schedule_id === null || e.schedule_id === s.id) return false;
  }
  return true;
}

/** Active operating mode on a date (active=1, date within [starts_on, ends_on]). */
export function activeMode(modes: OperatingMode[], date: string): OperatingMode | null {
  const active = modes
    .filter((m) => m.active === 1 && date >= m.starts_on && (!m.ends_on || date <= m.ends_on))
    .sort((a, b) => b.starts_on.localeCompare(a.starts_on));
  return active[0] ?? null;
}

export interface DayItem {
  schedule: Schedule;
  exception: ScheduleException | null;
}

/**
 * Expand all schedules for one date. Returns:
 *  - active: occurring items (exception === null)
 *  - blocked: would occur but hit an exception (for transparency)
 */
export function occurrencesFor(
  schedules: Schedule[],
  ctx: OccurrenceContext,
): { active: DayItem[]; blocked: DayItem[] } {
  const active: DayItem[] = [];
  const blocked: DayItem[] = [];
  for (const s of schedules) {
    // Check occurrence ignoring exceptions first, then apply them.
    const noExcCtx: OccurrenceContext = { ...ctx, exceptions: [] };
    if (!occursOn(s, noExcCtx)) continue;
    const hit = ctx.exceptions.find((e) => e.date === ctx.date && (e.schedule_id === null || e.schedule_id === s.id));
    if (hit) blocked.push({ schedule: s, exception: hit });
    else active.push({ schedule: s, exception: null });
  }
  active.sort((a, b) => (a.schedule.start_time ?? "99:99").localeCompare(b.schedule.start_time ?? "99:99"));
  return { active, blocked };
}

/** Overlapping timed items on a day → potential conflicts. */
export function findConflicts(items: DayItem[]): [Schedule, Schedule][] {
  const timed = items.filter((i) => i.schedule.start_time && i.schedule.end_time);
  const out: [Schedule, Schedule][] = [];
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i].schedule;
      const b = timed[j].schedule;
      if (a.start_time! < b.end_time! && b.start_time! < a.end_time!) out.push([a, b]);
    }
  }
  return out;
}

/** Human-readable one-liner for a schedule. */
export function describeSchedule(s: Schedule): string {
  const when =
    s.kind === "event"
      ? s.date!
      : `${(s.weekdays ?? []).map((d) => WEEKDAY_NAMES[d]).join(",")} (every ${s.interval}w)`;
  const time = s.start_time ? `${s.start_time}-${s.end_time}` : "all day";
  const range = s.ends_on ? `, until ${s.ends_on}` : "";
  const status = s.status !== "active" ? ` [${s.status}]` : "";
  return `${s.id} · ${s.title} · ${when} ${time}${range}${status}`;
}

/**
 * Compose the deterministic day block for briefings and /schedule:
 * mode, today's occurrences, cancellations, conflicts. Pure formatting —
 * no LLM involved (structure must never be model-generated).
 */
export function composeDay(
  schedules: Schedule[],
  exceptions: ScheduleException[],
  modes: OperatingMode[],
  day: string,
): string {
  const mode = activeMode(modes, day);
  const dayExc = exceptions.filter((e) => e.date === day);
  const { active, blocked } = occurrencesFor(schedules, { date: day, exceptions: dayExc });

  const lines: string[] = [];
  lines.push(`Mode: ${mode ? `${mode.name}${mode.ends_on ? ` (until ${mode.ends_on})` : ""}` : "normal"}`);
  if (active.length) {
    lines.push("Schedule:");
    for (const it of active) {
      const t = it.schedule.start_time
        ? `${it.schedule.start_time}-${it.schedule.end_time}`
        : it.schedule.end_time
          ? `until ${it.schedule.end_time}`
          : "all day";
      lines.push(`- ${t} ${it.schedule.title}`);
    }
  } else {
    lines.push("Schedule: (nothing scheduled)");
  }
  for (const b of blocked) {
    lines.push(`- CANCELLED: ${b.schedule.title}${b.exception?.note ? ` — ${b.exception.note}` : ""}`);
  }
  for (const [a, b] of findConflicts(active)) {
    lines.push(`! CONFLICT: ${a.title} overlaps ${b.title}`);
  }
  return lines.join("\n");
}
