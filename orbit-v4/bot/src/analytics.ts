// Personal analytics + smart-capture validation — pure logic, unit-tested.
//
// Analytics discipline (from the spec):
// - Everything here is MEASURED data derived from stored rows.
// - Estimates and model interpretations are never mixed into these numbers;
//   the weekly review labels its model-written part separately.
// - No judgmental language: counts and rates, not praise or blame.

export const CAPTURE_CATEGORIES = [
  "idea",
  "task",
  "commitment",
  "project_update",
  "interest",
  "memory",
  "reference",
  "capture",
] as const;

export type CaptureCategory = (typeof CAPTURE_CATEGORIES)[number];
export type CaptureBasis = "explicit" | "inferred";

export interface CaptureInput {
  category?: unknown;
  basis?: unknown;
  due_date?: unknown;
  effort_minutes?: unknown;
}

/**
 * Deterministic gate on smart capture. The hard rule: a deadline or effort
 * figure may only be stored when the user explicitly stated it — inferred
 * information never becomes a date. Returns an error string, or null if OK.
 */
export function validateCapture(i: CaptureInput): string | null {
  if (i.category != null && !(CAPTURE_CATEGORIES as readonly unknown[]).includes(i.category)) {
    return `error: category must be one of ${CAPTURE_CATEGORIES.join(", ")}`;
  }
  if (i.basis != null && i.basis !== "explicit" && i.basis !== "inferred") {
    return "error: basis must be explicit or inferred";
  }
  if (i.due_date != null) {
    if (typeof i.due_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(i.due_date)) {
      return "error: due_date must be YYYY-MM-DD";
    }
    if (i.basis === "inferred") {
      return "error: never set a deadline from inferred information — ask the user to state the date first";
    }
  }
  if (i.effort_minutes != null) {
    const n = Number(i.effort_minutes);
    if (!Number.isFinite(n) || n <= 0 || n > 24 * 60) {
      return "error: effort_minutes must be a positive number of minutes (max 1440)";
    }
    if (i.basis === "inferred") {
      return "error: never store inferred effort — only user-stated estimates";
    }
  }
  return null;
}

// ---------- measured analytics ----------

export interface PlanItemStat {
  status: string; // pending | done | postponed | skipped
  effort_minutes: number | null;
  actual_minutes: number | null;
}

export interface PlannedVsCompleted {
  planned: number;
  done: number;
  postponed: number;
  skipped: number;
  open: number;
  completionRate: number | null; // null when nothing tracked
}

export function plannedVsCompleted(items: PlanItemStat[]): PlannedVsCompleted {
  const planned = items.length;
  const done = items.filter((x) => x.status === "done").length;
  const postponed = items.filter((x) => x.status === "postponed").length;
  const skipped = items.filter((x) => x.status === "skipped").length;
  const open = items.filter((x) => x.status === "pending").length;
  return { planned, done, postponed, skipped, open, completionRate: planned ? Math.round((100 * done) / planned) : null };
}

export interface BandDistribution {
  critical: number;
  high: number;
  medium: number;
  low: number;
  someday: number;
  unscored: number;
}

/** Count records by the priority engine's own band labels (never re-banded). */
export function priorityDistribution(bands: (string | null | undefined)[]): BandDistribution {
  const d: BandDistribution = { critical: 0, high: 0, medium: 0, low: 0, someday: 0, unscored: 0 };
  for (const b of bands) {
    if (b === "critical") d.critical++;
    else if (b === "high") d.high++;
    else if (b === "medium") d.medium++;
    else if (b === "low") d.low++;
    else if (b === "someday") d.someday++;
    else d.unscored++;
  }
  return d;
}

export interface EffortAccuracy {
  compared: number;               // items with BOTH estimate and actual
  avgDeltaMinutes: number;        // positive = took longer than planned
  within20pct: number;
}

/** Estimated vs actual effort — only over items where the user reported both. */
export function effortAccuracy(items: PlanItemStat[]): EffortAccuracy | null {
  const pairs = items.filter(
    (x) => x.effort_minutes != null && x.actual_minutes != null && x.effort_minutes > 0 && x.actual_minutes > 0,
  );
  if (!pairs.length) return null;
  const deltas = pairs.map((x) => x.actual_minutes! - x.effort_minutes!);
  const avg = Math.round(deltas.reduce((a, b) => a + b, 0) / deltas.length);
  const within = pairs.filter((x) => Math.abs(x.actual_minutes! - x.effort_minutes!) / x.effort_minutes! <= 0.2).length;
  return { compared: pairs.length, avgDeltaMinutes: avg, within20pct: within };
}

export const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/**
 * Completion pattern by weekday. Dates are ISO (YYYY-MM-DD); weekday index
 * is computed with a pure algorithm (no Date/UTC surprises for IST dates).
 */
export function completionByWeekday(doneDates: string[]): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0]; // Mon..Sun
  for (const d of doneDates) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) continue;
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const wd = date.getUTCDay(); // 0=Sun..6=Sat
    counts[(wd + 6) % 7]++;      // 0=Mon..6=Sun
  }
  return counts;
}

export interface StatsInput {
  day: string;
  plannedVsCompleted: PlannedVsCompleted;
  distribution: BandDistribution;
  effort: EffortAccuracy | null;
  completionPattern: number[];
  postponements7d: number;
  captures7d: number;
  closed7d: number;
}

/** Measured-stats view — every number here is counted from stored rows. */
export function composeStats(i: StatsInput): string {
  const lines: string[] = [];
  lines.push(`Stats — ${i.day} (all figures measured from stored data)`);
  lines.push("", "Execution:");
  const p = i.plannedVsCompleted;
  lines.push(
    `- plan items: ${p.planned} · done ${p.done} · open ${p.open} · postponed ${p.postponed} · skipped ${p.skipped}` +
      (p.completionRate != null ? ` · completion ${p.completionRate}%` : ""),
  );
  lines.push(`- last 7 days: ${i.captures7d} captured · ${i.closed7d} closed · ${i.postponements7d} postponements`);
  lines.push("", "Priority distribution (active scored records):");
  lines.push(
    `- critical ${i.distribution.critical} · high ${i.distribution.high} · medium ${i.distribution.medium} · ` +
      `low ${i.distribution.low} · someday ${i.distribution.someday} · unscored ${i.distribution.unscored}`,
  );
  lines.push("", "Effort (estimate vs self-reported actual):");
  if (i.effort) {
    const dir = i.effort.avgDeltaMinutes > 0 ? "over" : i.effort.avgDeltaMinutes < 0 ? "under" : "on";
    lines.push(
      `- ${i.effort.compared} task(s) compared · on average ${Math.abs(i.effort.avgDeltaMinutes)}m ${dir} plan · ` +
        `${i.effort.within20pct}/${i.effort.compared} within 20%`,
    );
  } else {
    lines.push("- no tasks with both an estimate and a reported actual yet");
  }
  lines.push("", "Completions by weekday:");
  lines.push(
    "- " + i.completionPattern.map((n, idx) => `${WEEKDAY_LABELS[idx]} ${n}`).join(" · "),
  );
  return lines.join("\n");
}
