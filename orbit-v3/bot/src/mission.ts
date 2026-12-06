// Mission mode — pure composition, unit-tested (vitest).
//
// The mission is a deterministic selection from what already exists: the
// active day plan (preferred) or the priority ranking as fallback. No model
// call, no fabrication — the "command centre" feel comes from structure and
// hierarchy, not invented content.
//
// Primary objective = the earliest-scheduled pending task (allocation already
// placed it by priority). Supporting = the rest of today's scheduled work.

export interface MissionTask {
  item_id: number | null; // plan_items.id — required for inline buttons
  record_id: string | null;
  title: string;
  start: string | null;
  end: string | null;
  effort_minutes: number | null;
  score: number | null;
  band: string | null;
  status: string; // pending | done | postponed | skipped
}

export interface MissionInput {
  date: string;
  mode: string | null;
  hasPlan: boolean;
  planReason?: string | null;
  /** Set when the whole day is blocked (exception/all-day commitment). */
  blockedReason?: string | null;
  tasks: MissionTask[];
  /** Used only when there is no plan at all (plan build blocked the day). */
  fallbackFocus?: { record_id: string; title: string; score: number; band: string }[];
}

export interface Mission {
  date: string;
  mode: string | null;
  hasPlan: boolean;
  planReason: string | null;
  blockedReason: string | null;
  primary: MissionTask | null;
  supporting: MissionTask[];
  completed: MissionTask[];
  carried: MissionTask[];
  done: number;
  total: number;
  plannedEffortMinutes: number; // pending scheduled effort only
  unscheduledCount: number;
}

const MAX_SUPPORTING = 4;

export function buildMission(i: MissionInput): Mission {
  const tasks = i.tasks;
  const scheduledPending = tasks
    .filter((t) => t.status === "pending" && t.start)
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  const done = tasks.filter((t) => t.status === "done");
  const carried = tasks.filter((t) => t.status === "postponed" || t.status === "skipped");
  const unscheduled = tasks.filter((t) => t.status === "pending" && !t.start);

  let primary: MissionTask | null = null;
  let supporting: MissionTask[] = [];

  if (i.hasPlan) {
    primary = scheduledPending[0] ?? null;
    supporting = scheduledPending.slice(1, 1 + MAX_SUPPORTING);
  } else if (i.fallbackFocus?.length) {
    // No plan: fall back to the raw priority ranking, clearly not scheduled.
    const f = i.fallbackFocus;
    primary = {
      item_id: null,
      record_id: f[0].record_id,
      title: f[0].title,
      start: null,
      end: null,
      effort_minutes: null,
      score: f[0].score,
      band: f[0].band,
      status: "pending",
    };
    supporting = f.slice(1, 1 + MAX_SUPPORTING).map((x) => ({
      item_id: null,
      record_id: x.record_id,
      title: x.title,
      start: null,
      end: null,
      effort_minutes: null,
      score: x.score,
      band: x.band,
      status: "pending",
    }));
  }

  const plannedEffortMinutes = scheduledPending.reduce((sum, t) => sum + (t.effort_minutes ?? 0), 0);
  const counted = done.length + carried.length + tasks.filter((t) => t.status === "pending").length;

  return {
    date: i.date,
    mode: i.mode,
    hasPlan: i.hasPlan,
    planReason: i.planReason ?? null,
    blockedReason: i.blockedReason ?? null,
    primary,
    supporting,
    completed: done,
    carried,
    done: done.length,
    total: counted,
    plannedEffortMinutes,
    unscheduledCount: unscheduled.length,
  };
}

export function composeMission(m: Mission): string {
  const lines: string[] = [];
  const head = `MISSION — ${m.date}${m.mode ? ` · ${m.mode}` : ""}`;
  lines.push(m.planReason ? `${head} (revised: ${m.planReason})` : head);
  if (!m.hasPlan) lines.push("(no day plan yet — showing ranked priorities; use /plan or \"Plan my day\")");

  if (m.blockedReason) lines.push("", `DAY BLOCKED — ${m.blockedReason}`);

  if (m.primary) {
    lines.push("", m.blockedReason ? "PRIMARY OBJECTIVE (day blocked — only if you want it anyway):" : "PRIMARY OBJECTIVE");
    const slot = m.primary.start && m.primary.end ? ` ${m.primary.start}-${m.primary.end}` : "";
    const effort = m.primary.effort_minutes ? ` · ${m.primary.effort_minutes}m` : "";
    const score = m.primary.score != null ? ` [${m.primary.score}${m.primary.band ? ` ${m.primary.band}` : ""}]` : "";
    lines.push(`▸ ${m.primary.title}${slot}${effort}${score}`);
    if (m.primary.item_id != null) lines.push(`  (item ${m.primary.item_id})`);
  } else if (m.blockedReason) {
    lines.push("", "PRIMARY OBJECTIVE", "▸ (none — day is blocked)");
  } else {
    lines.push("", "PRIMARY OBJECTIVE", "▸ (nothing scheduled — you're clear)");
  }

  if (m.supporting.length) {
    lines.push("", "SUPPORTING OBJECTIVES");
    for (const s of m.supporting) {
      const slot = s.start && s.end ? ` ${s.start}-${s.end}` : "";
      const score = s.score != null ? ` [${s.score}]` : "";
      lines.push(`▸ ${s.title}${slot}${score}${s.item_id != null ? ` (${s.item_id})` : ""}`);
    }
  }

  if (m.completed.length) {
    lines.push("", "COMPLETED");
    for (const c of m.completed) lines.push(`✓ ${c.title}`);
  }
  if (m.carried.length) {
    lines.push("", "CARRIED OVER");
    for (const c of m.carried) lines.push(`- ${c.title} [${c.status}]`);
  }

  const effort = m.plannedEffortMinutes ? ` · planned effort ${m.plannedEffortMinutes}m` : "";
  lines.push("", `PROGRESS ${m.done}/${m.total} · ${m.supporting.length + (m.primary ? 1 : 0)} objectives live${effort}`);
  if (m.unscheduledCount) lines.push(`${m.unscheduledCount} task(s) had no slot — see /plan`);
  return lines.join("\n");
}

/** Inline keyboard for a mission view (null when nothing is actionable). */
export function missionMarkup(m: Mission): unknown {
  if (!m.hasPlan || !m.primary?.item_id) return undefined;
  const id = m.primary.item_id;
  return {
    inline_keyboard: [
      [
        { text: "✓ Done", callback_data: `m:done:${id}` },
        { text: "↷ Postpone", callback_data: `m:post:${id}` },
      ],
      [{ text: "↻ Refresh", callback_data: "m:refresh" }],
    ],
  };
}
