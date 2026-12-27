// Adaptive day planner — pure logic, unit-tested (vitest).
//
// Design rules:
// - Deterministic: given the same inputs, the same plan. No model calls here.
// - Read-only over schedules and records: this module only computes.
// - Honest about gaps: tasks that don't fit are reported with a real reason;
//   missing effort gets a disclosed default, never a silent guess.
// - All times HH:MM 24h, Asia/Kolkata (IST).

export interface TimeRange {
  start: string; // HH:MM
  end: string; // HH:MM
}

/** Fallback window when no availability schedule exists — always disclosed. */
export const DEFAULT_WINDOW: TimeRange = { start: "08:00", end: "22:00" };
/** Fragments smaller than this are not realistic work slots. */
export const MIN_SLOT_MINUTES = 20;
/** Used when a task has no user-stated effort — disclosed in the output. */
export const DEFAULT_EFFORT_MINUTES = 30;

export function toMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function toHHMM(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validate a user/LLM-stated window (both ends HH:MM, end after start). */
export function isValidWindow(start: unknown, end: unknown): start is string {
  return (
    typeof start === "string" &&
    typeof end === "string" &&
    TIME_RE.test(start) &&
    TIME_RE.test(end) &&
    toMinutes(end) > toMinutes(start)
  );
}

/**
 * Free time = window minus timed fixed commitments. Overlapping fixed items
 * are merged; fragments shorter than minSlot are dropped.
 */
export function computeFreeBlocks(window: TimeRange, fixed: TimeRange[], minSlot = MIN_SLOT_MINUTES): TimeRange[] {
  const wStart = toMinutes(window.start);
  const wEnd = toMinutes(window.end);
  if (wEnd <= wStart) return [];
  const spans = fixed
    .map((f) => ({ s: Math.max(toMinutes(f.start), wStart), e: Math.min(toMinutes(f.end), wEnd) }))
    .filter((f) => f.e > f.s)
    .sort((a, b) => a.s - b.s);
  const out: TimeRange[] = [];
  let cursor = wStart;
  for (const sp of spans) {
    if (sp.s > cursor) out.push({ start: toHHMM(cursor), end: toHHMM(sp.s) });
    cursor = Math.max(cursor, sp.e);
  }
  if (cursor < wEnd) out.push({ start: toHHMM(cursor), end: toHHMM(wEnd) });
  return out.filter((b) => toMinutes(b.end) - toMinutes(b.start) >= minSlot);
}

export interface TaskCandidate {
  record_id: string;
  title: string;
  effort_minutes: number | null; // null = not stated → default + disclosure
  score: number; // from the priority engine (rankFocus)
  band: string;
}

export interface PlannedSlot {
  record_id: string;
  title: string;
  start: string;
  end: string;
  effort_minutes: number;
  score: number;
  band: string;
}

export interface UnscheduledTask {
  record_id: string;
  title: string;
  score: number;
  reason: string;
}

export interface PlanAssumption {
  record_id: string; // "" for plan-level notes
  note: string;
}

export interface AllocateResult {
  slots: PlannedSlot[];
  unscheduled: UnscheduledTask[];
  assumptions: PlanAssumption[]; // disclosures (default effort, etc.)
}

/**
 * Greedy first-fit in priority order: the highest-scoring task gets the first
 * slot that fully contains its effort. Tasks are never partially scheduled
 * and never overlap fixed items (blocks are already fixed-free).
 */
export function allocateTasks(
  blocks: TimeRange[],
  tasks: TaskCandidate[],
  opts: { minSlot?: number; defaultEffort?: number } = {},
): AllocateResult {
  const minSlot = opts.minSlot ?? MIN_SLOT_MINUTES;
  const defEffort = opts.defaultEffort ?? DEFAULT_EFFORT_MINUTES;
  const assumptions: PlanAssumption[] = [];
  const sorted = [...tasks].sort((a, b) => b.score - a.score || a.record_id.localeCompare(b.record_id));
  const starts = blocks.map((b) => toMinutes(b.start));
  const ends = blocks.map((b) => toMinutes(b.end));
  const cursors = [...starts];
  const slots: PlannedSlot[] = [];
  const unscheduled: UnscheduledTask[] = [];

  for (const t of sorted) {
    let effort = t.effort_minutes;
    if (effort == null || effort <= 0) {
      effort = defEffort;
      assumptions.push({
        record_id: t.record_id,
        note: `${t.title}: no effort stated — planned at ${defEffort}m (say "takes N hours" to correct)`,
      });
    }
    let placed = false;
    for (let i = 0; i < blocks.length && !placed; i++) {
      const remaining = ends[i] - cursors[i];
      if (remaining >= effort && remaining >= minSlot) {
        const s = cursors[i];
        slots.push({
          record_id: t.record_id,
          title: t.title,
          start: toHHMM(s),
          end: toHHMM(s + effort),
          effort_minutes: effort,
          score: t.score,
          band: t.band,
        });
        cursors[i] = s + effort;
        placed = true;
      }
    }
    if (!placed) {
      const biggest = blocks.length ? Math.max(...blocks.map((_, i) => ends[i] - cursors[i])) : 0;
      unscheduled.push({
        record_id: t.record_id,
        title: t.title,
        score: t.score,
        reason:
          blocks.length === 0
            ? "no free time in the window"
            : biggest < effort
              ? `needs ${effort}m, largest remaining slot is ${Math.max(biggest, 0)}m`
              : "no room left today",
      });
    }
  }
  return { slots, unscheduled, assumptions };
}

export interface BuildPlanInput {
  window: TimeRange;
  fixed: TimeRange[]; // timed fixed commitments for the day
  allDayBlocked?: boolean; // whole-day exception or all-day fixed item
  allDayReason?: string | null;
  tasks: TaskCandidate[];
  fromTime?: string | null; // "reorganise remaining day": ignore time before this
}

export interface BuildPlanResult {
  window: TimeRange; // effective window after fromTime clamp
  freeBlocks: TimeRange[];
  slots: PlannedSlot[];
  unscheduled: UnscheduledTask[];
  assumptions: PlanAssumption[];
  blockedReason: string | null;
}

export function buildPlan(inp: BuildPlanInput): BuildPlanResult {
  if (inp.allDayBlocked) {
    return {
      window: inp.window,
      freeBlocks: [],
      slots: [],
      unscheduled: inp.tasks.map((t) => ({
        record_id: t.record_id,
        title: t.title,
        score: t.score,
        reason: inp.allDayReason ?? "day marked unavailable",
      })),
      assumptions: [],
      blockedReason: inp.allDayReason ?? "day marked unavailable",
    };
  }

  let window = inp.window;
  if (inp.fromTime) {
    const from = toMinutes(inp.fromTime);
    const ws = Math.max(toMinutes(window.start), from);
    const we = toMinutes(window.end);
    window = ws < we ? { start: toHHMM(ws), end: toHHMM(we) } : { start: window.end, end: window.end };
  }

  const freeBlocks = computeFreeBlocks(window, inp.fixed);
  const { slots, unscheduled, assumptions } = allocateTasks(freeBlocks, inp.tasks);
  if (inp.fromTime && !freeBlocks.length) {
    assumptions.push({ record_id: "", note: `reorganised from ${inp.fromTime} — no free time left in the window` });
  }
  return { window, freeBlocks, slots, unscheduled, assumptions, blockedReason: null };
}

// ---------- View composition (deterministic, never model-generated) ----------

export interface PlanViewItem {
  kind: "task" | "fixed";
  title: string;
  start: string | null;
  end: string | null;
  status: string;
  record_id: string | null;
  score?: number | null;
  band?: string | null;
  note?: string | null;
}

export interface PlanViewInput {
  date: string;
  version: number;
  reason?: string | null;
  mode?: string | null; // operating mode line, e.g. "exams (until 2026-12-20)"
  window: TimeRange;
  windowNote: string; // where the window came from (disclosed)
  items: PlanViewItem[];
  notes?: string[];
}

const timeOf = (i: PlanViewItem): string =>
  i.start && i.end ? `${i.start}-${i.end}` : i.kind === "fixed" ? "all day" : "no slot";

export function composePlanView(i: PlanViewInput): string {
  const lines: string[] = [];
  const head = `PLAN v${i.version} — ${i.date}`;
  lines.push(i.reason ? `${head} (revised: ${i.reason})` : head);
  lines.push(`Mode: ${i.mode ?? "normal"} · window ${i.window.start}-${i.window.end} (${i.windowNote})`);

  const fixed = i.items.filter((x) => x.kind === "fixed").sort((a, b) => (a.start ?? "99").localeCompare(b.start ?? "99"));
  const tasks = i.items.filter((x) => x.kind === "task");
  const pending = tasks.filter((x) => x.status === "pending" && x.start).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  const done = tasks.filter((x) => x.status === "done").sort((a, b) => (a.start ?? "99").localeCompare(b.start ?? "99"));
  const other = tasks.filter((x) => x.status === "postponed" || x.status === "skipped");
  const unscheduled = tasks.filter((x) => x.status === "pending" && !x.start);

  if (fixed.length) {
    lines.push("", "Fixed:");
    for (const x of fixed) lines.push(`- ${timeOf(x)} ${x.title}`);
  }
  if (pending.length) {
    lines.push("", "Scheduled:");
    for (const x of pending) {
      lines.push(`- ${timeOf(x)} ${x.title} · [${x.score ?? "?"} ${x.band ?? ""}] (${x.record_id})`);
    }
  } else {
    lines.push("", "Scheduled: (nothing placed)");
  }
  if (done.length) {
    lines.push("", "Completed:");
    for (const x of done) lines.push(`- ${timeOf(x)} ${x.title} [done]`);
  }
  if (other.length) {
    lines.push("", "Carried over:");
    for (const x of other) lines.push(`- ${x.title} [${x.status}]${x.note ? ` — ${x.note}` : ""}`);
  }
  if (unscheduled.length) {
    lines.push("", "Not scheduled:");
    for (const x of unscheduled) lines.push(`- ${x.title} — ${x.note ?? "no slot at plan time"}`);
  }
  if (i.notes?.length) {
    lines.push("", "Notes:");
    for (const n of i.notes) lines.push(`- ${n}`);
  }
  const total = pending.length + done.length + other.length + unscheduled.length;
  lines.push("", `Progress: ${done.length}/${total} tasks done`);
  return lines.join("\n");
}
