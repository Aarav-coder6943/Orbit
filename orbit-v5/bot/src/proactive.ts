// ORBIT 5.1 Phase 4 — proactive send intelligence (pure, unit-tested).
//
// v5.0's proactive layer was operational-only: one 06:00 job emitting
// overdue/stalled lines, no casual check-ins, no frequency caps, no quiet
// hours outside the follow-up digest, no duplicate protection, no controls
// (diagnosis §10). This module owns the DECISION — should we send at all —
// and the grounded wording. The D1 queries and the actual send live in
// index.ts; nothing here touches the network.
//
// Hard rules encoded here (spec Phase 4):
//  - never send a check-in that invents an event: candidates are built
//    from real signals only (reminders/tasks due, real message silence),
//  - never repeat unchanged information (same trigger → blocked),
//  - max 2 casual check-ins per week by default, event-driven categories
//    are counted separately and are NOT capped,
//  - no casual check-ins during quiet hours (21:00–07:00 IST) or while
//    /quiet is active; Asia/Kolkata is the reference timezone,
//  - /proactive off disables casual only — operational/discovery/
//    project messages are never silenced by it.

import { hashString } from "./personality";
import { partOfDay } from "./compose";
import type { PersonalityConfig } from "./personality";

export type ProactiveCategory = "casual" | "project" | "discovery" | "operational" | "followup";

export interface ProactiveConfig {
  /** Casual check-ins master switch (/proactive off). Event categories unaffected. */
  enabled: boolean;
  /** Max casual check-ins rolling7 days (default 2). */
  casualPerWeek: number;
  /** Minimum hours between two casual check-ins (default 24). */
  minGapHours: number;
  /** Quiet hours in IST: [quietStart, 24) ∪ [0, quietEnd). Default 21 → 7. */
  quietStartHour: number;
  quietEndHour: number;
  /** ISO timestamp until which casual sends are paused (/quiet). */
  quietUntil: string | null;
}

export const DEFAULT_PROACTIVE: ProactiveConfig = {
  enabled: true,
  casualPerWeek: 2,
  minGapHours: 24,
  quietStartHour: 21,
  quietEndHour: 7,
  quietUntil: null,
};

/** Corrupt/foreign meta JSON degrades to defaults, never throws. */
export function normalizeProactiveConfig(raw: unknown): ProactiveConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ...DEFAULT_PROACTIVE };
  const o = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, dflt: number): number =>
    typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? Math.floor(v) : dflt;
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : DEFAULT_PROACTIVE.enabled,
    casualPerWeek: num(o.casualPerWeek, 0, 14, DEFAULT_PROACTIVE.casualPerWeek),
    minGapHours: num(o.minGapHours, 1, 168, DEFAULT_PROACTIVE.minGapHours),
    quietStartHour: num(o.quietStartHour, 0, 23, DEFAULT_PROACTIVE.quietStartHour),
    quietEndHour: num(o.quietEndHour, 0, 23, DEFAULT_PROACTIVE.quietEndHour),
    quietUntil: typeof o.quietUntil === "string" && Number.isFinite(Date.parse(o.quietUntil)) ? o.quietUntil : null,
  };
}

export interface SendRecord {
  category: string;
  trigger: string;
  sentAt: string;
}

export type BlockReason =
  | "casual_disabled"
  | "quiet_hours"
  | "quiet_paused"
  | "weekly_cap"
  | "min_gap"
  | "duplicate_trigger";

export interface SendCheck {
  category: ProactiveCategory;
  trigger: string;
  now: Date;
  config: ProactiveConfig;
  /** Sends of this chat from proactive_log within the last 7 days. */
  recent: SendRecord[];
}

/** IST hour (0-23) of an instant — Asia/Kolkata, no DST, fixed +05:30. */
export function istHour(now: Date): number {
  const h = Math.floor((now.getTime() + 5.5 * 3_600_000) / 3_600_000) % 24;
  return ((h % 24) + 24) % 24;
}

export function isQuietHours(now: Date, cfg: ProactiveConfig): boolean {
  const h = istHour(now);
  const { quietStartHour: s, quietEndHour: e } = cfg;
  if (s === e) return false;
  return s > e ? h >= s || h < e : h >= s && h < e;
}

/**
 * The single decision point for every proactive send.
 *
 * Casual gets the full battery (switch, quiet hours, /quiet pause, weekly
 * cap, min gap). Every category — including operational — is blocked on an
 * unchanged duplicate trigger: "no repeat of unchanged info" is absolute.
 */
export function checkSend(input: SendCheck): { ok: true } | { ok: false; reason: BlockReason } {
  const { category, trigger, now, config, recent } = input;
  const nowMs = now.getTime();
  const weekAgo = nowMs - 7 * 86_400_000;
  const recentWeek = recent.filter((r) => {
    const t = Date.parse(r.sentAt);
    return Number.isFinite(t) && t >= weekAgo && t <= nowMs;
  });

  // Absolute: never resend unchanged information (any category).
  const dup = recentWeek.find((r) => r.trigger === trigger);
  if (dup) return { ok: false, reason: "duplicate_trigger" };

  if (category !== "casual") return { ok: true };

  if (!config.enabled) return { ok: false, reason: "casual_disabled" };
  if (config.quietUntil && nowMs < Date.parse(config.quietUntil)) return { ok: false, reason: "quiet_paused" };
  if (isQuietHours(now, config)) return { ok: false, reason: "quiet_hours" };

  const casual = recentWeek.filter((r) => r.category === "casual");
  if (casual.length >= config.casualPerWeek) return { ok: false, reason: "weekly_cap" };

  const lastCasual = casual.reduce<number | null>(
    (acc, r) => Math.max(acc ?? 0, Date.parse(r.sentAt)),
    null,
  );
  if (lastCasual !== null && nowMs - lastCasual < config.minGapHours * 3_600_000) {
    return { ok: false, reason: "min_gap" };
  }
  return { ok: true };
}

// ---------- Grounded candidate selection ----------

/**
 * Real signals only — each candidate's trigger states a fact the caller
 * actually queried. Nothing here invents an event, a deadline or an
 * observation the data does not contain.
 */
export interface CheckinSignals {
  /** Reminders due in the rest of today (IST). */
  remindersToday: number;
  /** Open tasks/schedules due today (IST). */
  tasksDueToday: number;
  /** Hours since the user's last inbound message. */
  hoursSinceUserMessage: number;
}

export interface Candidate {
  id: "absence" | "quiet_day" | "due_today";
  trigger: string;
}

export function buildCasualCandidates(sig: CheckinSignals): Candidate[] {
  const out: Candidate[] = [];
  if (sig.hoursSinceUserMessage >= 72) {
    const days = Math.floor(sig.hoursSinceUserMessage / 24);
    out.push({ id: "absence", trigger: `no user message for ${days} days` });
  }
  if (sig.remindersToday === 0 && sig.tasksDueToday === 0) {
    out.push({ id: "quiet_day", trigger: "clear calendar: no reminders or tasks today" });
  } else if (sig.tasksDueToday > 0) {
    out.push({ id: "due_today", trigger: `${sig.tasksDueToday} tasks due today` });
  }
  return out;
}

// ---------- Message wording ----------

// Day-keyed rotation: the same signal reads differently on different days
// (anti-repetition), and humour off/low drops the witty banks entirely.
const QUIET_DAY: Record<"witty" | "plain", readonly string[]> = {
  witty: [
    "Nothing due today — no reminders, no tasks. Suspiciously peaceful; I've checked twice.",
    "Your calendar is completely clear today. Enjoy it; it won't last.",
    "Quiet day on the board: zero reminders, zero deadlines. I'm almost bored.",
  ],
  plain: ["Nothing is due today — your calendar is clear."],
};

const DUE_TODAY: Record<"witty" | "plain", readonly string[]> = {
  witty: [
    "Heads up — {n} on your list today. Not overdue, just… waiting. There's a difference.",
    "{n} things due today. Nothing's on fire yet; the day is young.",
  ],
  plain: ["You have {n} things due today."],
};

const ABSENCE: Record<"witty" | "plain", readonly string[]> = {
  witty: [
    "It's been a few days. I'm not judging — okay, slightly. Everything still running on your side?",
    "Quiet spell over here. The reminders are fine; I just wanted to check you are too.",
  ],
  plain: ["Haven't heard from you in a few days — everything alright?"],
};

/**
 * Grounded check-in wording. The trigger (a real fact) is always reflected
 * in the text; tone follows the humour config; wording rotates by day.
 * Returns null only for an unknown candidate id.
 */
export function buildCheckinMessage(
  candidate: Candidate,
  personality: PersonalityConfig,
  dayKey: string,
  istNow: number,
): string | null {
  const reg = personality.humour === "off" || personality.humour === "low" ? "plain" : "witty";
  const banks: Record<Candidate["id"], Record<"witty" | "plain", readonly string[]>> = {
    quiet_day: QUIET_DAY,
    due_today: DUE_TODAY,
    absence: ABSENCE,
  };
  const bank = banks[candidate.id]?.[reg];
  if (!bank || bank.length === 0) return null;
  const line = bank[hashString(`${dayKey}:${candidate.id}`) % bank.length];
  const text = line.replace("{n}", candidate.trigger.split(" ")[0]);
  // Silence is allowed to be warm but never fake-observant: no greeting
  // prefix needed for an absence note; other check-ins get a light opener.
  if (candidate.id === "absence") return text;
  const opener = partOfDay(istNow) === "morning" ? "Morning — " : "";
  return `${opener}${text}`;
}

// ---------- Controls (/proactive, /quiet) ----------

export type ProactiveCmd =
  | { kind: "status" }
  | { kind: "enable" }
  | { kind: "disable" }
  | { kind: "set_cap"; n: number }
  | { kind: "help" };

/** `/proactive [on|off|<N>]` — N sets the weekly casual cap. */
export function parseProactiveCommand(arg: string): ProactiveCmd {
  const a = arg.trim().toLowerCase();
  if (!a) return { kind: "status" };
  if (a === "on" || a === "enable" || a === "start") return { kind: "enable" };
  if (a === "off" || a === "disable" || a === "stop") return { kind: "disable" };
  if (/^\d$/.test(a)) return { kind: "set_cap", n: Number(a) };
  return { kind: "help" };
}

export type QuietCmd =
  | { kind: "status" }
  | { kind: "off" }
  | { kind: "pause"; untilIso: string }
  | { kind: "help" };

/**
 * `/quiet` status, `/quiet off`, `/quiet 8h`, or `/quiet until 7pm`
 * (absolute times resolved with the reminder parser against `now`).
 */
export function parseQuietCommand(arg: string, now: Date, parseTime: (s: string, now: Date) => { ok: boolean; dueAt?: string }): QuietCmd {
  const a = arg.trim().toLowerCase();
  if (!a) return { kind: "status" };
  if (a === "off" || a === "end" || a === "resume") return { kind: "off" };
  const hrs = /^(\d{1,3})\s*h?$/.exec(a);
  if (hrs) {
    const n = Number(hrs[1]);
    if (n >= 1 && n <= 168) return { kind: "pause", untilIso: new Date(now.getTime() + n * 3_600_000).toISOString() };
    return { kind: "help" };
  }
  const until = /^until\s+(.+)$/.exec(a);
  if (until) {
    const p = parseTime(until[1], now);
    if (p.ok && p.dueAt) return { kind: "pause", untilIso: p.dueAt };
    return { kind: "help" };
  }
  return { kind: "help" };
}

/** Human-readable status lines (deterministic, no model). */
export function describeProactive(cfg: ProactiveConfig, now: Date): string {
  const state = cfg.enabled ? "on" : "off";
  const quiet = isQuietHours(now, cfg)
    ? "quiet hours right now"
    : `${cfg.quietStartHour}:00–${cfg.quietEndHour}:00 IST`;
  const paused =
    cfg.quietUntil && now.getTime() < Date.parse(cfg.quietUntil)
      ? `, paused until ${cfg.quietUntil}`
      : "";
  return (
    `Casual check-ins: ${state} (max ${cfg.casualPerWeek}/week, min ${cfg.minGapHours}h apart). ` +
    `Quiet hours: ${quiet}${paused}. Operational and discovery updates are unaffected.`
  );
}
