// Mission Control view composers — pure functions, unit-tested.
// Everything here is deterministic: no LLM, no I/O. Structure is never
// model-generated; the model only writes the prose parts of briefings.

import { scoreRecord, explainPriority, type PriorityResult } from "./priority";
import {
  composeDay,
  WEEKDAY_NAMES,
  type Schedule,
  type ScheduleException,
  type OperatingMode,
} from "./schedule";
import { addDays, weekdayOfDate } from "./time";

// ---------- focus ranking (Phase 2) ----------

export interface ScoreableRecord {
  id: string;
  kind: string;
  body: string;
  due_date: string | null;
  importance: number | null;
  effort_minutes: number | null;
  postpone_cost: number | null;
  depends_on: string | null;
  priority_score?: number | null;
}

export interface ProjectInfo {
  id: string;
  body: string;
  active: boolean;
  stalled_days: number;
}

export interface FocusItem {
  record: ScoreableRecord;
  result: PriorityResult;
}

/**
 * Rank records for /focus. Scoring is explainable and discloses unknowns —
 * records with no stated metadata rank lower but are never fabricated data.
 */
export function rankFocus(
  records: ScoreableRecord[],
  projects: ProjectInfo[],
  today: string,
): FocusItem[] {
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const items: FocusItem[] = records
    .map((r) => {
      const link = r.depends_on ? projectById.get(r.depends_on) : undefined;
      const result = scoreRecord(
        {
          due_date: r.due_date,
          importance: r.importance,
          effort_minutes: r.effort_minutes,
          postpone_cost: r.postpone_cost,
          depends_on: link ? null : r.depends_on, // project link ≠ blocker
          project_active: link ? link.active : undefined,
          stalled_days: link ? link.stalled_days : null,
        },
        today,
      );
      return { record: r, result };
    });
  items.sort((a, b) => b.result.score - a.result.score || a.record.id.localeCompare(b.record.id));
  return items;
}

/** Compact focus block: top items with score + one-line explanation. */
export function focusLines(items: FocusItem[], limit = 5, explainTop = 2): string {
  if (!items.length) return "(nothing open — capture a commitment to get started)";
  const top = items.slice(0, limit);
  return top
    .map((it, i) => {
      const due = it.record.due_date ? ` · due ${it.record.due_date}` : "";
      const head = `${i + 1}. [${it.result.score} ${it.result.band}] ${it.record.body}${due} (${it.record.id})`;
      const explain = i < explainTop ? `\n${explainPriority(it.result)}` : "";
      return head + explain;
    })
    .join("\n");
}

// ---------- Mission Control commands (Phase 4) ----------

export interface StatusInput {
  day: string;
  dayBlock: string; // composeDay(...) output
  focus: FocusItem[];
  overdue: { id: string; body: string; due_date: string }[];
  decisionsDue: number;
  stalledProjects: { id: string; body: string; stalled_days: number }[];
  memoryCount: number;
  /** formatUpcomingReminders(...) output for today — omitted when empty. */
  reminders?: string;
}

export function composeStatus(i: StatusInput): string {
  const lines: string[] = [];
  lines.push(`ORBIT status — ${i.day}`);
  lines.push("", i.dayBlock);
  if (i.reminders) lines.push("", i.reminders);
  if (i.focus.length) {
    lines.push("", "Top focus:");
    lines.push(focusLines(i.focus, 3, 1));
  }
  if (i.overdue.length) {
    lines.push("", "Overdue:");
    for (const o of i.overdue) lines.push(`- ${o.due_date}: ${o.body} (${o.id})`);
  }
  if (i.stalledProjects.length) {
    lines.push("", "Stalled projects:");
    for (const p of i.stalledProjects) lines.push(`- ${p.body} — no activity ${p.stalled_days}d (${p.id})`);
  }
  if (i.decisionsDue) lines.push("", `Decisions awaiting review: ${i.decisionsDue} (/review)`);
  lines.push(`Memory: ${i.memoryCount} items (/memory)`);
  return lines.join("\n");
}

export interface TodayInput {
  day: string;
  dayBlock: string;
  dueToday: { id: string; body: string; due_date: string }[];
  focus: FocusItem[];
  /** formatUpcomingReminders(...) output for today — omitted when empty. */
  reminders?: string;
}

export function composeToday(i: TodayInput): string {
  const lines: string[] = [];
  lines.push(`Today — ${i.day}`, "", i.dayBlock);
  if (i.reminders) lines.push("", i.reminders);
  if (i.dueToday.length) {
    lines.push("", "Due today:");
    for (const d of i.dueToday) lines.push(`- ${d.body} (${d.id})`);
  } else {
    lines.push("", "Due today: (none)");
  }
  if (i.focus.length) {
    lines.push("", "Do these next:");
    lines.push(focusLines(i.focus, 3, 1));
  }
  return lines.join("\n");
}

/** Next-7-days agenda: one line per day with active occurrences + deadlines. */
export function composeWeek(
  schedules: Schedule[],
  exceptions: ScheduleException[],
  modes: OperatingMode[],
  due: { id: string; body: string; due_date: string }[],
  from: string,
): string {
  const lines: string[] = [`Week ahead (from ${from})`];
  for (let off = 0; off < 7; off++) {
    const day = addDays(from, off);
    const wd = WEEKDAY_NAMES[weekdayOfDate(day)];
    const block = composeDay(schedules, exceptions, modes, day);
    // ComposeDay is multi-line; compress to the schedule entries only.
    const entries = block
      .split("\n")
      .filter((l) => l.startsWith("- ") || l.startsWith("! "))
      .map((l) => l.slice(2));
    const dayDue = due.filter((d) => d.due_date === day);
    const parts: string[] = [];
    if (entries.length) parts.push(entries.join("; "));
    if (dayDue.length) parts.push(`DUE: ${dayDue.map((d) => d.body).join(", ")}`);
    lines.push(`${wd} ${day}: ${parts.length ? parts.join(" | ") : "—"}`);
  }
  return lines.join("\n");
}

export interface ProjectView {
  id: string;
  body: string;
  status: string;
  stalled_days: number;
  openCommitments: number;
  dueSoon: string | null; // nearest commitment due_date
}

export function composeProjects(projects: ProjectView[]): string {
  if (!projects.length) return "(no projects yet — say \"start project: ...\")";
  return projects
    .map((p) => {
      const bits = [`- ${p.body} (${p.id})`];
      if (p.status !== "active") bits.push(`[${p.status}]`);
      if (p.stalled_days > 7) bits.push(`stalled ${p.stalled_days}d`);
      if (p.openCommitments) bits.push(`${p.openCommitments} open`);
      if (p.dueSoon) bits.push(`next due ${p.dueSoon}`);
      return bits.join(" · ");
    })
    .join("\n");
}

// ---------- interest-based opportunity radar (Phase 6) ----------

export interface RadarItem {
  title: string;
  url?: string;
}

export interface RadarMatch {
  item: RadarItem;
  matched: string[]; // interests that hit
}

/**
 * Rank discovery items against tracked interests. Interest match = case-
 * insensitive substring on word-ish tokens (min length 3). Items with no
 * match keep their original order at the bottom — nothing is fabricated.
 */
export function rankByInterests(items: RadarItem[], interests: string[]): RadarMatch[] {
  const tokensOf = (s: string): string[] =>
    s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  const matches: RadarMatch[] = items.map((item) => {
    const toks = tokensOf(item.title);
    const hit = interests.filter((interest) => {
      const iTokens = tokensOf(interest);
      return iTokens.some((t) => toks.includes(t));
    });
    return { item, matched: hit };
  });
  matches.sort((a, b) => b.matched.length - a.matched.length); // stable-ish: JS sort is stable
  return matches;
}
