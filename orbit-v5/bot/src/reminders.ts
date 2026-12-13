// ORBIT 5.0 Phase 2 — reminders (pure logic, unit-tested; no I/O).
//
// Design rules (spec):
// - Natural-language time parsing with explicit clarification for anything
//   ambiguous (bare "9", a date without a time, "tomorrow evening") — the
//   caller asks; this module never guesses.
// - Exactly-once delivery: the state machine only allows pending ->
//   delivering (atomic claim in SQL) and delivering -> delivered AFTER
//   Telegram accepts. Duplicate scheduler runs therefore cannot double-send.
// - Overdue is handled honestly without flooding: a one-time reminder is
//   sent late (with a lateness note) within a 6h grace window, then expired
//   visibly in /reminders; recurring rows skip missed occurrences and jump
//   to the next future one instead of replaying a backlog.
// - Recurring reminders are internally distinct from one-time (kind column,
//   different sweep rules) and from schedules (separate table entirely).
// - Buttons are protocol tokens (rem:<id>:<action>), parsed exactly and
//   handled without a model in the way — pressing Done must work on the day
//   the quota has run out.

export type ReminderStatus =
  | "pending"
  | "delivering"
  | "delivered"
  | "completed"
  | "cancelled"
  | "failed";

export type ReminderKind = "once" | "recurring";

/** daily | weekdays | weekly:<0-6> (0=Sun) */
export type Recurrence = string;

export interface ReminderRow {
  id: string;
  kind: ReminderKind;
  title: string;
  due_at: string;
  tz: string;
  recurrence: Recurrence | null;
  status: ReminderStatus;
  chat_id: number;
  user_id: number;
  source: string;
  delivery_attempts: number;
  snooze_count: number;
  last_error: string | null;
  delivered_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

// ---------- Time constants ----------

export const IST_OFFSET_MS = 5.5 * 3_600_000; // Asia/Kolkata = UTC+5:30, no DST
export const ONCE_GRACE_MS = 6 * 3_600_000; // send-late window for one-time reminders
export const RECURRING_GRACE_MS = 3 * 3_600_000; // beyond this, a due recurring row advances silently
export const STUCK_DELIVERING_MS = 10 * 60_000; // claim older than this = interrupted mid-send
export const MAX_DELIVERY_ATTEMPTS = 3;
export const RESCHEDULE_PROMPT_TTL_MS = 10 * 60_000; // how long the reschedule prompt waits
export const LATE_NOTE_MS = 5 * 60_000; // lateness is noted past 5 minutes

// ---------- State machine ----------

const TRANSITIONS: Record<ReminderStatus, readonly ReminderStatus[]> = {
  // pending never jumps straight to completed — that would skip the
  // Telegram delivery confirmation the spec requires.
  pending: ["delivering", "cancelled", "failed"],
  delivering: ["delivered", "pending", "failed", "cancelled"],
  delivered: ["completed", "pending", "cancelled", "failed"],
  completed: [],
  cancelled: [],
  failed: ["pending", "cancelled"], // pending = manual retry / snooze of a missed one
};

export function canTransition(from: ReminderStatus, to: ReminderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

// ---------- IST helpers ----------

interface IstParts {
  y: number;
  m: number; // 1-12
  d: number; // 1-31
  h: number;
  min: number;
  wd: number; // 0=Sun..6=Sat
}

function istParts(ms: number): IstParts {
  const t = new Date(ms + IST_OFFSET_MS);
  return {
    y: t.getUTCFullYear(),
    m: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    min: t.getUTCMinutes(),
    wd: t.getUTCDay(),
  };
}

/** IST wall-clock time -> epoch ms. */
function istToUtc(y: number, m: number, d: number, h: number, min: number): number {
  return Date.UTC(y, m - 1, d, h, min) - IST_OFFSET_MS;
}

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const WEEKDAY_INDEX: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

// ---------- When parsing ----------

export type WhenResult =
  | { ok: true; dueAt: string } // ISO 8601 UTC
  | { ok: false; clarify: string } // ambiguous — ask the user this exact question
  | { ok: false; error: string }; // unparseable — explain what format is needed

const RELATIVE_RE =
  /^in\s+(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten)\s+(minutes?|mins?|hours?|hrs?|days?)$/;
const EXPLICIT_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WORD_NUM: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const UNIT_MS: Record<string, number> = {
  minute: 60_000, minutes: 60_000, min: 60_000, mins: 60_000,
  hour: 3_600_000, hours: 3_600_000, hr: 3_600_000, hrs: 3_600_000,
  day: 86_400_000, days: 86_400_000,
};

const MAX_FUTURE_MS = 3650 * 86_400_000; // 10 years

function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Parse a clock time. Returns:
 *  - {time}          unambiguous (24h, or 12h with am/pm)
 *  - {clarify}       1..12 without meridiem — AM or PM?
 *  - {none}          no time at the start of the string
 *  - {invalid}       a time-shaped string that is out of range
 */
type TimeParse =
  | { kind: "time"; h: number; min: number; len: number }
  | { kind: "clarify"; question: string; len: number }
  | { kind: "none" }
  | { kind: "invalid"; problem: string };

function parseTimeAt(s: string): TimeParse {
  const m = /^(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\b|$)/.exec(s);
  if (!m) return { kind: "none" };
  const rawH = m[1];
  const h = Number(rawH);
  const min = m[2] !== undefined ? Number(m[2]) : 0;
  const meridiem = m[3];
  const len = m[0].length;
  if (min > 59) return { kind: "invalid", problem: `minutes "${m[2]}" are out of range` };
  if (meridiem) {
    if (h < 1 || h > 12) return { kind: "invalid", problem: `hour "${h}" is out of range for ${meridiem}` };
    const h24 = meridiem === "pm" ? (h === 12 ? 12 : h + 12) : h === 12 ? 0 : h;
    return { kind: "time", h: h24, min, len };
  }
  if (h > 23) return { kind: "invalid", problem: `hour "${h}" is out of range` };
  // 24h conventions are unambiguous: h>12, h===0 (12h hours are 1..12),
  // and a leading zero ("09", "09:30") — the format help promises these.
  if (h > 12 || h === 0 || (rawH.length === 2 && rawH.startsWith("0"))) {
    return { kind: "time", h, min, len };
  }
  // 1..12 with no meridiem is genuinely ambiguous — never guess.
  return { kind: "clarify", question: `Did you mean ${h}${min ? `:${String(min).padStart(2, "0")}` : ""} AM or PM?`, len };
}

function consumeAt(rest: string): string {
  return rest.replace(/^(?:at|by)\s+/, "").trim();
}

/**
 * Strictness helper: a parsed clock time must consume the ENTIRE string it
 * was given. Without this, "tomorrow 9am call mom" would parse as a valid
 * time (9am) with "call mom" silently dropped — and splitWhenTitle would
 * then steal words from the title. Non-empty leftovers = not a clean time.
 */
function timeConsumedAll(tp: { kind: string; len?: number }, full: string): boolean {
  return tp.kind === "time" && tp.len === full.length;
}

/**
 * Parse a complete natural-language due time relative to `now`.
 * Strict: the WHOLE string must be the time expression (splitWhenTitle
 * handles prefix matching for /remind).
 */
export function parseWhen(input: string, now: Date): WhenResult {
  const s = normalize(input);
  if (!s) return { ok: false, error: "no time given" };
  const nowMs = now.getTime();

  // 1. "in 45 minutes" / "in 2 hours" / "in 3 days"
  const rel = RELATIVE_RE.exec(s);
  if (rel) {
    const nRaw = rel[1];
    const n = /^\d+$/.test(nRaw) ? Number(nRaw) : WORD_NUM[nRaw];
    const unit = UNIT_MS[rel[2]];
    if (n === undefined || !unit || n < 0) return { ok: false, error: "couldn't read that duration" };
    const due = nowMs + n * unit;
    if (n * unit > MAX_FUTURE_MS) return { ok: false, error: "that's more than 10 years away" };
    return { ok: true, dueAt: new Date(due).toISOString() };
  }

  // 2. Explicit date: "2026-12-25", "2026-12-25 at 9am", "2026-12-25 17:30"
  const dateM = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(.*))?$/.exec(s);
  if (dateM) {
    const y = Number(dateM[1]);
    const mo = Number(dateM[2]);
    const d = Number(dateM[3]);
    if (y < 2020 || y > 2100) return { ok: false, error: "year must be between 2020 and 2100" };
    const probe = Date.UTC(y, mo - 1, d);
    if (new Date(probe).getUTCMonth() !== mo - 1 || new Date(probe).getUTCDate() !== d) {
      return { ok: false, error: `${dateM[1]}-${dateM[2]}-${dateM[3]} is not a real date` };
    }
    const restRaw = (dateM[4] ?? "").trim();
    if (!restRaw) {
      return { ok: false, clarify: `What time on ${dateM[1]}-${dateM[2]}-${dateM[3]}?` };
    }
    const restNorm = consumeAt(restRaw);
    const tp = parseTimeAt(restNorm);
    if (tp.kind === "none") return { ok: false, error: `couldn't read the time in "${restRaw}"` };
    if (tp.kind === "invalid") return { ok: false, error: tp.problem };
    if (tp.kind === "clarify") return { ok: false, clarify: tp.question };
    if (!timeConsumedAll(tp, restNorm)) return { ok: false, error: `couldn't read the time in "${restRaw}"` };
    const due = istToUtc(y, mo, d, tp.h, tp.min);
    if (due <= nowMs) return { ok: false, clarify: `${dateM[1]}-${dateM[2]}-${dateM[3]} ${fmtClock(tp.h, tp.min)} IST has already passed — did you mean a later date?` };
    return { ok: true, dueAt: new Date(due).toISOString() };
  }

  // 3. Day reference + optional time: today/tomorrow/tonight/next weekday/weekday
  const dayM = /^(next\s+)?(today|tonight|tomorrow|sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+(.*))?$/.exec(s);
  if (dayM) {
    const isNext = !!dayM[1];
    const word = dayM[2];
    const restRaw = consumeAt((dayM[3] ?? "").trim());
    let target: { y: number; m: number; d: number; wd: number };
    const p = istParts(nowMs);
    if (word === "today" || word === "tonight") {
      target = { y: p.y, m: p.m, d: p.d, wd: p.wd };
    } else if (word === "tomorrow") {
      const t = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
      target = { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
    } else {
      const want = WEEKDAY_INDEX[word];
      // "next X" from X itself means +7; a bare weekday means the soonest
      // occurrence (today counts only if its time is still ahead).
      let offset = (want - p.wd + 7) % 7;
      if (isNext && offset === 0) offset = 7;
      if (!isNext && offset === 0) offset = 0; // today, time checked below
      const t = new Date(Date.UTC(p.y, p.m - 1, p.d + offset));
      target = { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
    }
    if (!restRaw) {
      const label = word === "tonight" ? "tonight" : word === "today" ? "today" : word === "tomorrow" ? "tomorrow" : word;
      return { ok: false, clarify: `What time ${label === "today" || label === "tonight" ? "today" : `on ${word}`}?` };
    }
    const tp = parseTimeAt(restRaw);
    if (tp.kind === "none") return { ok: false, error: `couldn't read the time in "${restRaw}"` };
    if (tp.kind === "invalid") return { ok: false, error: tp.problem };
    if (tp.kind === "clarify") return { ok: false, clarify: tp.question };
    if (!timeConsumedAll(tp, restRaw)) return { ok: false, error: `couldn't read the time in "${restRaw}"` };
    const due = istToUtc(target.y, target.m, target.d, tp.h, tp.min);
    if (due <= nowMs) {
      // Explicit day + past time: ask, never silently roll a stated day.
      if (word === "today" || word === "tonight" || dateIsToday(target, nowMs)) {
        return { ok: false, clarify: `${fmtClock(tp.h, tp.min)} today has already passed — tomorrow instead?` };
      }
      return { ok: false, clarify: `${word} ${fmtClock(tp.h, tp.min)} IST has already passed — did you mean next ${word}?` };
    }
    return { ok: true, dueAt: new Date(due).toISOString() };
  }

  // 4. Bare clock time: "at 9am", "17:30", "5 pm" — today if still ahead, else tomorrow.
  const tp = parseTimeAt(s);
  if (tp.kind === "none") {
    return {
      ok: false,
      error: "couldn't read that time — try \"in 45 minutes\", \"at 17:30\", \"tomorrow 9am\", \"next monday 8:30 am\", or \"2026-12-25 09:00\"",
    };
  }
  if (tp.kind === "invalid") return { ok: false, error: tp.problem };
  if (tp.kind === "clarify") return { ok: false, clarify: tp.question };
  if (!timeConsumedAll(tp, s)) {
    return {
      ok: false,
      error: "couldn't read that time — try \"in 45 minutes\", \"at 17:30\", \"tomorrow 9am\", \"next monday 8:30 am\", or \"2026-12-25 09:00\"",
    };
  }
  const p = istParts(nowMs);
  let due = istToUtc(p.y, p.m, p.d, tp.h, tp.min);
  if (due <= nowMs) {
    const t = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
    due = istToUtc(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), tp.h, tp.min);
  }
  return { ok: true, dueAt: new Date(due).toISOString() };
}

function dateIsToday(t: { y: number; m: number; d: number }, nowMs: number): boolean {
  const p = istParts(nowMs);
  return t.y === p.y && t.m === p.m && t.d === p.d;
}

function fmtClock(h: number, min: number): string {
  const ap = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(min).padStart(2, "0")} ${ap}`;
}

/**
 * Split "/remind <when> <title>" by trying successively longer prefixes as
 * the time expression; the first prefix that parses cleanly leaves the rest
 * as the title. If only the whole string parses, the title is missing.
 */
export function splitWhenTitle(text: string, now: Date):
  | { ok: true; when: string; title: string }
  | { ok: false; clarify: string }
  | { ok: false; error: string } {
  const raw = text.trim().replace(/^(?:remind me to|remind me|remind|reminder to|reminder)\s+/i, "").trim();
  if (!raw) return { ok: false, error: "usage: /remind <when> <what>  — e.g. /remind in 45 minutes submit homework" };
  const tokens = raw.split(/\s+/);
  // Prefer the longest parseable prefix so "in 45 minutes submit homework"
  // yields title "submit homework", not a title of "minutes submit…".
  // Clarifications are RECORDED, not returned immediately: a longer prefix
  // may clarify only because it swallowed title words ("tomorrow 9 call"
  // reads as ambiguous 9), while the whole string might parse cleanly
  // ("tomorrow 9am" = time set, title missing — asking "What time?" then
  // would be wrong).
  let seenClarify: string | null = null;
  for (let n = tokens.length - 1; n >= 1; n--) {
    const prefix = tokens.slice(0, n).join(" ");
    const r = parseWhen(prefix, now);
    if (r.ok) {
      const title = tokens.slice(n).join(" ").replace(/^(?:to|for|about)\s+/i, "").trim();
      if (!title) return { ok: false, error: "add what to remind you about — e.g. /remind in 45 minutes submit homework" };
      return { ok: true, when: prefix, title };
    }
    if ("clarify" in r && !seenClarify) seenClarify = r.clarify;
  }
  // Nothing parsed as a prefix — try the whole string (may yield a title-less parse).
  const whole = parseWhen(raw, now);
  if (whole.ok) return { ok: false, error: "add what to remind you about — e.g. /remind in 45 minutes submit homework" };
  if ("clarify" in whole) return { ok: false, clarify: whole.clarify };
  if (seenClarify) return { ok: false, clarify: seenClarify };
  return { ok: false, error: whole.error };
}

// ---------- Unified /remind input (recurring first, then one-time) ----------

export type RemindInput =
  | { ok: true; kind: "once"; when: string; title: string }
  | { ok: true; kind: "recurring"; recurrence: Recurrence; time: string; title: string }
  | { ok: false; clarify: string }
  | { ok: false; error: string };

/**
 * Parse "/remind <when> <title>" where <when> may be a recurring spec
 * ("every day at 9am water plants") or a one-time expression ("in 45
 * minutes submit homework"). Recurrence prefixes are tried longest-first
 * so the title keeps every word after the spec; if no prefix is a clean
 * recurrence, the one-time splitter takes over. Title-less input (the
 * whole string is the time) is an error — the caller shows usage.
 */
export function parseRemindInput(text: string, now: Date): RemindInput {
  const raw = text.trim().replace(/^(?:remind me to|remind me|remind|reminder to|reminder)\s+/i, "").trim();
  if (!raw) return { ok: false, error: "usage: /remind <when> <what>  — e.g. /remind in 45 minutes submit homework" };

  const tokens = raw.split(/\s+/);
  let seenClarify: string | null = null;
  for (let n = tokens.length - 1; n >= 1; n--) {
    const prefix = tokens.slice(0, n).join(" ");
    const r = parseRecurrence(prefix, now);
    if (r.kind === "recurring") {
      const title = tokens.slice(n).join(" ").replace(/^(?:to|for|about)\s+/i, "").trim();
      if (title) return { ok: true, kind: "recurring", recurrence: r.value.recurrence, time: r.value.time, title };
      // Prefix parsed but nothing left — keep looking shorter, then whole-string.
    } else if (r.kind === "clarify" && !seenClarify) {
      seenClarify = r.question;
    }
  }

  // Whole string as a clean recurrence = time set, title missing.
  const wholeRec = parseRecurrence(raw, now);
  if (wholeRec.kind === "recurring") {
    return { ok: false, error: "add what to remind you about — e.g. /remind every day at 9am water plants" };
  }
  if (wholeRec.kind === "clarify") return { ok: false, clarify: wholeRec.question };

  // Not (cleanly) recurring — one-time path shares the same title splitter.
  const once = splitWhenTitle(raw, now);
  if (once.ok) return { ok: true, kind: "once", when: once.when, title: once.title };
  if ("clarify" in once) return { ok: false, clarify: once.clarify };
  // Inputs that were recurrence-shaped but broken ("daily water plants")
  // read better with the recurrence question than a generic time hint.
  if (seenClarify) return { ok: false, clarify: seenClarify };
  return { ok: false, error: once.error };
}

// ---------- Recurrence ----------

export interface RecurrenceParse {
  recurrence: Recurrence;
  time: string; // HH:MM (24h, IST wall clock)
}

const RECURRENCE_RE =
  /^(?:every|each)\s+(day|weekday|weekdays|week|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+(.*))?$/;
const DAILY_RE = /^daily(?:\s+(.*))?$/;

/**
 * Parse a recurring spec: "every day at 9am", "daily 09:00",
 * "every weekday at 8:30", "every monday 18:00".
 * Returns null when the string is not recurring (caller falls back to a
 * one-time parse); clarify/error when it is recurring but incomplete.
 *
 * daily is matched FIRST: DAILY_RE has a single capture group, so mixing
 * it with the two-group RECURRENCE_RE would read the time as the unit
 * ("daily 09:00" -> unit "09:00" -> weekly:undefined).
 */
export function parseRecurrence(input: string, now: Date):
  | { kind: "recurring"; value: RecurrenceParse }
  | { kind: "not_recurring" }
  | { kind: "clarify"; question: string }
  | { kind: "error"; error: string } {
  const s = normalize(input);
  let unit: string;
  let restRaw: string;
  const dm = DAILY_RE.exec(s);
  if (dm) {
    unit = "daily";
    restRaw = dm[1] ?? "";
  } else {
    const m = RECURRENCE_RE.exec(s);
    if (!m) return { kind: "not_recurring" };
    unit = m[1];
    restRaw = m[2] ?? "";
  }
  const rest = consumeAt(restRaw.trim());
  let recurrence: Recurrence;
  if (unit === "day" || unit === "daily") recurrence = "daily";
  else if (unit === "weekday" || unit === "weekdays") recurrence = "weekdays";
  else if (unit === "week") return { kind: "error", error: "\"every week\" needs a day — e.g. every monday at 9am" };
  else recurrence = `weekly:${WEEKDAY_INDEX[unit]}`;

  if (!rest) return { kind: "clarify", question: "What time should it fire?" };
  const tp = parseTimeAt(rest);
  if (tp.kind === "none") return { kind: "error", error: `couldn't read the time in "${rest}"` };
  if (tp.kind === "invalid") return { kind: "error", error: tp.problem };
  if (tp.kind === "clarify") return { kind: "clarify", question: tp.question };
  if (!timeConsumedAll(tp, rest)) return { kind: "error", error: `couldn't read the time in "${rest}"` };
  const time = `${String(tp.h).padStart(2, "0")}:${String(tp.min).padStart(2, "0")}`;
  void now;
  return { kind: "recurring", value: { recurrence, time } };
}

/**
 * Next future occurrence of `recurrence` at IST wall-clock `timeHHMM`,
 * strictly after `afterMs`. Bounded day walk (400 iterations max) — never
 * loops. daily/weekdays rows take their time from the previous due_at via
 * `recurrenceTimeOf`; weekly:<d> rows fire on their weekday only.
 */
export function nextOccurrenceWithTime(recurrence: Recurrence, timeHHMM: string, afterMs: number): number {
  const [th, tm] = timeHHMM.split(":").map(Number);
  const p = istParts(afterMs);
  for (let i = 0; i < 400; i++) {
    const t = new Date(Date.UTC(p.y, p.m - 1, p.d + i));
    const y = t.getUTCFullYear();
    const mo = t.getUTCMonth() + 1;
    const d = t.getUTCDate();
    const wd = t.getUTCDay();
    if (recurrence === "weekdays" && (wd === 0 || wd === 6)) continue;
    // "weekly:N".slice(7) = "N" — slice(6) would yield ":N" -> NaN.
    if (recurrence.startsWith("weekly:") && Number(recurrence.slice(7)) !== wd) continue;
    const at = istToUtc(y, mo, d, th, tm);
    if (at > afterMs) return at;
  }
  return afterMs + 86_400_000; // unreachable guard
}

/** Time-of-day (HH:MM IST) a recurring row fires at, read from its due_at. */
export function recurrenceTimeOf(dueAt: string): string {
  const p = istParts(new Date(dueAt).getTime());
  return `${String(p.h).padStart(2, "0")}:${String(p.min).padStart(2, "0")}`;
}

// ---------- Sweep decisions (pure) ----------

export type SweepAction =
  | { id: string; action: "claim"; lateMs: number }
  | { id: string; action: "expire_missed" }
  | { id: string; action: "advance_silent" } // recurring: skip missed occurrence, no message
  | { id: string; action: "recover_interrupted" }
  | { id: string; action: "skip" };

export interface SweepCandidate {
  id: string;
  kind: ReminderKind;
  status: ReminderStatus;
  due_at: string;
  delivery_attempts: number;
  updated_at: string;
}

/**
 * Decide what to do with each due candidate. Classification only — the
 * caller performs the atomic claim in SQL (the claim is what makes
 * duplicate sweeps safe, not this function).
 */
export function classifyDue(c: SweepCandidate, nowMs: number): SweepAction {
  if (c.status === "delivering") {
    const age = nowMs - new Date(c.updated_at).getTime();
    return age > STUCK_DELIVERING_MS
      ? { id: c.id, action: "recover_interrupted" }
      : { id: c.id, action: "skip" }; // a live claim is in flight
  }
  if (c.status !== "pending") return { id: c.id, action: "skip" };
  const due = new Date(c.due_at).getTime();
  if (due > nowMs) return { id: c.id, action: "skip" };
  const late = nowMs - due;
  if (c.kind === "once") {
    if (late > ONCE_GRACE_MS) return { id: c.id, action: "expire_missed" };
    return { id: c.id, action: "claim", lateMs: late };
  }
  // Recurring: within grace send late (one message), beyond it advance silently.
  if (late > RECURRING_GRACE_MS) return { id: c.id, action: "advance_silent" };
  return { id: c.id, action: "claim", lateMs: late };
}

// ---------- Buttons ----------

export type RemButtonAction = "done" | "stop" | "s5" | "s15" | "s30" | "re";

export const SNOOZE_MINUTES: Record<"s5" | "s15" | "s30", number> = { s5: 5, s15: 15, s30: 30 };

/** Parse rem:<id>:<action> exactly; anything else is null. */
export function parseRemButton(data: string): { id: string; action: RemButtonAction } | null {
  const parts = data.split(":");
  if (parts.length !== 3 || parts[0] !== "rem") return null;
  const id = parts[1];
  const act = parts[2];
  if (!/^orbit-rem-\d+$/.test(id)) return null;
  if (act !== "done" && act !== "stop" && act !== "re" && act !== "s5" && act !== "s15" && act !== "s30") return null;
  return { id, action: act };
}

/**
 * Inline keyboard for a delivered reminder. Recurring rows get an explicit
 * Stop button because Done on a recurring row only acknowledges the current
 * occurrence — it never silently kills the series.
 */
export function reminderButtons(id: string, kind: ReminderKind): unknown {
  const mk = (label: string, action: RemButtonAction) => ({
    text: label,
    callback_data: `rem:${id}:${action}`,
  });
  const doneRow = kind === "recurring"
    ? [mk("✅ Done", "done"), mk("⏹ Stop", "stop")]
    : [mk("✅ Done", "done")];
  return {
    inline_keyboard: [
      doneRow,
      [mk("⏰ Snooze 5m", "s5"), mk("15m", "s15"), mk("30m", "s30"), mk("🔁 Reschedule", "re")],
    ],
  };
}

// ---------- Formatting ----------

const IST_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "Tue 9 Dec, 17:30 IST" */
export function formatDue(iso: string): string {
  return `${IST_FMT.format(new Date(iso))} IST`;
}

/** "in 45m" / "in 2h 15m" / "in 3d" / "12m late" — relative to now. */
export function formatRelative(iso: string, nowMs: number): string {
  const diff = new Date(iso).getTime() - nowMs;
  const late = diff < 0;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  let label: string;
  if (m < 60) label = `${m}m`;
  else if (m < 60 * 24) label = `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
  else label = `${Math.floor(m / (60 * 24))}d`;
  return late ? `${label} late` : `in ${label}`;
}

/** The alarm message sent to Telegram (title + scheduled time + lateness). */
export function reminderMessage(r: Pick<ReminderRow, "id" | "title" | "due_at" | "kind" | "recurrence">, nowMs: number): string {
  const lines: string[] = ["⏰ REMINDER", "", r.title, ""];
  lines.push(`Scheduled: ${formatDue(r.due_at)}`);
  if (r.kind === "recurring" && r.recurrence) {
    lines.push(`Repeats: ${describeRecurrence(r.recurrence, recurrenceTimeOf(r.due_at))}`);
  }
  const late = nowMs - new Date(r.due_at).getTime();
  if (late > LATE_NOTE_MS) lines.push(`(was due ${formatRelative(r.due_at, nowMs)})`);
  lines.push("", r.id);
  return lines.join("\n");
}

export function describeRecurrence(recurrence: Recurrence, timeHHMM: string): string {
  const t = fmtClock(...timeHHMM.split(":").map(Number) as [number, number]);
  switch (recurrence) {
    case "daily": return `daily at ${t}`;
    case "weekdays": return `weekdays at ${t}`;
    default: {
      const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][Number(recurrence.slice(7))] ?? recurrence;
      return `every ${wd} at ${t}`;
    }
  }
}

/** /reminders listing: pending first, then delivered waiting, then today's outcomes. */
export function formatRemindersList(rows: ReminderRow[], nowMs: number): string {
  if (!rows.length) {
    return "No reminders.\n\nCreate one:\n/remind in 45 minutes submit homework\nor just say \"remind me tomorrow 9am call mom\".";
  }
  const bucket = (pred: (r: ReminderRow) => boolean) => rows.filter(pred);
  const line = (r: ReminderRow): string => {
    const when = r.status === "pending" || r.status === "delivering"
      ? `${formatRelative(r.due_at, nowMs)} (${formatDue(r.due_at)})`
      : formatDue(r.due_at);
    const rep = r.kind === "recurring" && r.recurrence ? ` [repeats ${describeRecurrence(r.recurrence, recurrenceTimeOf(r.due_at))}]` : "";
    const err = r.status === "failed" && r.last_error ? ` (${r.last_error})` : "";
    return `- ${r.id} · ${when} — ${r.title}${rep}${err}`;
  };
  const sections: string[] = [];
  const pending = bucket((r) => r.status === "pending" || r.status === "delivering");
  const waiting = bucket((r) => r.status === "delivered");
  const done = bucket((r) => r.status === "completed");
  const missed = bucket((r) => r.status === "failed");
  if (pending.length) sections.push(`Pending:\n${pending.map(line).join("\n")}`);
  if (waiting.length) sections.push(`Waiting on you (Done/Snooze):\n${waiting.map(line).join("\n")}`);
  if (done.length) sections.push(`Completed:\n${done.map(line).join("\n")}`);
  if (missed.length) sections.push(`Missed/expired:\n${missed.map(line).join("\n")}`);
  return `Reminders — ${formatDue(new Date(nowMs).toISOString())}\n\n${sections.join("\n\n")}`;
}

/** One-line confirmation after creating a reminder. */
export function confirmCreated(id: string, title: string, dueAt: string, nowMs: number, kind: ReminderKind, recurrence?: Recurrence | null): string {
  const head = `Reminder set: ${title}`;
  const when = `${formatDue(dueAt)} (${formatRelative(dueAt, nowMs)})`;
  const rep = kind === "recurring" && recurrence ? `\nRepeats: ${describeRecurrence(recurrence, recurrenceTimeOf(dueAt))}` : "";
  return `${head}\n${when}${rep}\n${id}`;
}

/**
 * Compact "Reminders:" block for day-shaped surfaces (briefing, /schedule,
 * /status, /today). Takes rows the caller already filtered to one chat and
 * a due window; renders pending/delivering only — delivered/completed/failed
 * rows have their own surfaces (/reminders, the proactive check). Returns ""
 * when nothing is due, so callers can skip the section entirely.
 */
export function formatUpcomingReminders(rows: Pick<ReminderRow, "id" | "title" | "due_at" | "kind" | "recurrence" | "status">[], nowMs: number): string {
  const due = rows
    .filter((r) => r.status === "pending" || r.status === "delivering")
    .sort((a, b) => a.due_at.localeCompare(b.due_at));
  if (!due.length) return "";
  const lines = due.map((r) => {
    const rep = r.kind === "recurring" && r.recurrence ? ` [repeats ${describeRecurrence(r.recurrence, recurrenceTimeOf(r.due_at))}]` : "";
    return `- ${formatDue(r.due_at)} (${formatRelative(r.due_at, nowMs)}) — ${r.title} (${r.id})${rep}`;
  });
  return `Reminders:\n${lines.join("\n")}`;
}

// ---------- Idempotency ----------

/** Same chat + title (case-insensitive) + due time = same reminder. */
export function idempotencyKey(chatId: number, title: string, dueAt: string): string {
  return `${chatId}|${title.trim().toLowerCase()}|${dueAt}`;
}

// ---------- Reschedule prompt (button flow) ----------

export interface ReschedulePrompt {
  id: string;
  set_at: string;
}

export function parseReschedulePrompt(raw: string | null): ReschedulePrompt | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as ReschedulePrompt;
    if (typeof p.id !== "string" || !/^orbit-rem-\d+$/.test(p.id)) return null;
    if (typeof p.set_at !== "string" || Number.isNaN(Date.parse(p.set_at))) return null;
    return p;
  } catch {
    return null;
  }
}
