// ORBIT 6.0 Stage 6 — Telegram quality (P6 + briefing parts of P5).
//
// Pure helpers that make the two cron briefings readable and honest:
//   - stripInternalIds: record codes (orbit-commitment-0001 …) never reach
//     chat, even if the model echoes them from context (D9/P5).
//   - overdueDisplay: ageing per plan decision — full detail for at most 3
//     mornings, then a single count line instead of a growing dump (P6).
//   - morningSchedule: natural schedule prose; an empty day produces NO
//     line at all (never "Schedule: (nothing scheduled)").
//   - shouldSendMorning: content gate — the briefing is only sent when it
//     has something real to say, never just because the cron ran (P6).
//   - splitForTelegram: long reports split at line boundaries (P6).
//   - composeEvening: discovery briefing = best items + why + original
//     link + next step, or an honest "nothing matched" line (P6).

import {
  activeMode,
  occurrencesFor,
  type OperatingMode,
  type Schedule,
  type ScheduleException,
} from "./schedule";

// ---------------------------------------------------------------------------
// Internal IDs (D9)
// ---------------------------------------------------------------------------

/** Remove record codes like orbit-commitment-0001 from outbound text. */
export function stripInternalIds(text: string): string {
  return text
    // "(orbit-kind-123)" / " [orbit-kind-123]" — drop the whole wrapper
    .replace(/\s*[\(\[]\s*orbit-[a-z]+-\d+\s*[\)\]]/gi, "")
    // bare tokens anywhere
    .replace(/\borbit-[a-z]+-\d+\b/gi, "")
    // tidy the punctuation a removed wrapper can leave behind
    .replace(/[ \t]+([,.;:])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/ +\n/g, "\n");
}

// ---------------------------------------------------------------------------
// Overdue ageing (plan decision: full ≤3 mornings, then a count line)
// ---------------------------------------------------------------------------

export interface OverdueRow {
  due_date: string;
  body: string;
}

export interface OverdueDisplay {
  lines: string[];
  /** Set when older rows were suppressed — shows their count instead. */
  countLine: string | null;
}

const OVERDUE_FULL_MORNINGS = 3;

function overdueDays(dueDate: string, today: string): number {
  const d = Date.parse(`${dueDate}T00:00:00Z`);
  const t = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(d) || Number.isNaN(t)) return 0;
  return Math.max(0, Math.round((t - d) / 86_400_000));
}

/**
 * Render due commitments without IDs. Not-yet-overdue rows get a plain
 * "due" line; each overdue item gets full detail only while it is at most
 * 3 mornings old; older ones collapse into one count line so the briefing
 * never becomes a repeating dump (P6).
 */
export function overdueDisplay(rows: OverdueRow[], today: string): OverdueDisplay {
  const sorted = [...rows].sort((a, b) => a.due_date.localeCompare(b.due_date));
  const lines: string[] = [];
  let suppressed = 0;
  for (const r of sorted) {
    if (r.due_date > today) {
      lines.push(`- ${r.body} — due ${r.due_date}`);
      continue;
    }
    if (r.due_date === today) {
      lines.push(`- ${r.body} — due today`);
      continue;
    }
    const days = overdueDays(r.due_date, today);
    if (days <= OVERDUE_FULL_MORNINGS) {
      lines.push(`- ${r.body} — overdue since ${r.due_date} (${days}d)`);
    } else {
      suppressed++;
    }
  }
  const countLine = suppressed ? `${suppressed} older commitment(s) still overdue` : null;
  return { lines, countLine };
}

// ---------------------------------------------------------------------------
// Morning schedule prose (natural; silence when nothing is scheduled)
// ---------------------------------------------------------------------------

/**
 * One compact, human line (or "") for the day's schedule. An empty day
 * yields "" — the caller omits the section entirely rather than printing
 * "(nothing scheduled)". Cancelled items are worth a mention; a mode that
 * ends soon is a heads-up.
 */
export function morningSchedule(
  schedules: Schedule[],
  exceptions: ScheduleException[],
  modes: OperatingMode[],
  day: string,
): string {
  const mode = activeMode(modes, day);
  const dayExc = exceptions.filter((e) => e.date === day);
  const { active, blocked } = occurrencesFor(schedules, { date: day, exceptions: dayExc });

  const parts: string[] = [];
  if (mode) {
    parts.push(
      `Heads up: ${mode.name} mode${mode.ends_on ? ` until ${mode.ends_on}` : ""}.`,
    );
  }
  if (active.length) {
    const when = active
      .map((it) => {
        const t = it.schedule.start_time
          ? `${it.schedule.start_time}${it.schedule.end_time ? `-${it.schedule.end_time}` : ""}`
          : it.schedule.end_time
            ? `until ${it.schedule.end_time}`
            : "all day";
        return `${t} ${it.schedule.title}`;
      })
      .join(" · ");
    parts.push(`Today: ${when}.`);
  }
  for (const b of blocked) {
    parts.push(`Cancelled: ${b.schedule.title}${b.exception?.note ? ` — ${b.exception.note}` : ""}.`);
  }
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// Content gate — never send just because the cron ran (P6)
// ---------------------------------------------------------------------------

export interface MorningContent {
  focusCount: number;
  scheduleText: string;
  dueCount: number;
  reminderCount: number;
  decisionCount: number;
}

/** True only when at least one real section has content. */
export function shouldSendMorning(c: MorningContent): boolean {
  return (
    c.focusCount > 0 ||
    c.scheduleText.length > 0 ||
    c.dueCount > 0 ||
    c.reminderCount > 0 ||
    c.decisionCount > 0
  );
}

// ---------------------------------------------------------------------------
// Message splitting (P6: split long reports)
// ---------------------------------------------------------------------------

/**
 * Split at line boundaries so no message exceeds Telegram's cap and no line
 * is cut mid-way (a single over-long line is split hard as a last resort).
 */
export function splitForTelegram(text: string, max = 4000): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if (cur && cur.length + 1 + line.length > max) {
      out.push(cur);
      cur = line;
    } else {
      cur = cur ? `${cur}\n${line}` : line;
    }
    while (cur.length > max) {
      out.push(cur.slice(0, max));
      cur = cur.slice(max);
    }
  }
  if (cur) out.push(cur);
  return out;
}

// ---------------------------------------------------------------------------
// Evening discovery briefing (P6: best items + why + links + next step)
// ---------------------------------------------------------------------------

export interface EveningItem {
  title: string;
  url: string;
  why: string;
  source?: string;
}

/**
 * Render the evening briefing from relevance-scored discoveries. Each item
 * answers why it's here and links the original; the close invites the
 * feedback loop that tunes the interest profile (P1/P6).
 */
export function composeEvening(items: EveningItem[], date: string, keptNote?: string): string {
  if (!items.length) {
    return (
      `Nothing from today cleared the relevance bar.` +
      (keptNote ? ` ${keptNote}` : "") +
      ` Full list: /discoveries`
    );
  }
  const lines = [`Today's finds (${date}):`, ""];
  for (const it of items) {
    lines.push(`• ${it.title}`);
    lines.push(`  ${it.why}${it.source ? ` · ${it.source}` : ""}`);
    lines.push(`  ${it.url}`);
  }
  lines.push(
    "",
    "Save one with 'save <title>', or 'reject <title>' and I'll stop surfacing these.",
  );
  return lines.join("\n");
}

/**
 * One-line reason for an evening item, built from the relevance verdict —
 * only claims the scorer actually computed (never invented).
 */
export function eveningWhy(
  matchedProjects: string[],
  interestLabel: string | null,
  hardwareNote: string | null,
): string {
  const parts: string[] = [];
  if (matchedProjects.length) parts.push(`fits ${matchedProjects.join(", ")}`);
  if (interestLabel) parts.push(`matches your ${interestLabel} interest`);
  if (hardwareNote && hardwareNote !== "no stated requirements") parts.push(hardwareNote);
  return parts.length ? parts.join("; ") : "worth a look";
}
