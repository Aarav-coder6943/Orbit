// Project intelligence — pure logic, unit-tested (vitest).
//
// Rules from the spec:
// - Progress is computed ONLY from tracked milestones and tasks. When nothing
//   is tracked we return percent = null and the view says so — we never
//   fabricate a completion percentage.
// - Health is deterministic: explicit rules, priority-ordered, each with a
//   stated reason. No model in the loop.
// - Next action is derived from what actually exists (highest-scored open
//   task), never invented.

export interface Milestone {
  id: string;
  title: string;
  due_date: string | null;
  status: "active" | "done";
}

export interface ProjectTask {
  id: string;
  title: string;
  status: string; // active | done | archived
  due_date?: string | null;
  score?: number | null;
}

export interface ProgressSummary {
  milestonesDone: number;
  milestonesTotal: number;
  tasksDone: number;
  tasksTotal: number;
  itemsDone: number;
  itemsTotal: number;
  /** null when nothing is tracked — the view must say "no tracked progress". */
  percent: number | null;
}

export function projectProgress(milestones: Milestone[], tasks: ProjectTask[]): ProgressSummary {
  const milestonesTotal = milestones.length;
  const milestonesDone = milestones.filter((m) => m.status === "done").length;
  const tracked = tasks.filter((t) => t.status !== "archived");
  const tasksTotal = tracked.length;
  const tasksDone = tracked.filter((t) => t.status === "done").length;
  const itemsTotal = milestonesTotal + tasksTotal;
  const itemsDone = milestonesDone + tasksDone;
  return {
    milestonesDone,
    milestonesTotal,
    tasksDone,
    tasksTotal,
    itemsDone,
    itemsTotal,
    percent: itemsTotal ? Math.round((100 * itemsDone) / itemsTotal) : null,
  };
}

export type HealthStatus = "blocked" | "overdue" | "no-next-action" | "stalled" | "on-track";

export interface HealthInput {
  blocker?: string | null;          // project-level blocker note
  taskBlockers?: number;            // open tasks carrying a blocker note
  overdueCount: number;             // open commitments past due
  openTasks: number;                // open commitments linked to the project
  activeMilestones: number;         // milestones not yet done
  trackedItems: number;             // milestones + tasks ever recorded
  stalledDays: number;
}

export interface Health {
  status: HealthStatus;
  reason: string;
}

/**
 * Priority-ordered health rules. First match wins:
 *   blocked → overdue → no-next-action → stalled → on-track.
 * "idle" (nothing ever tracked) folds into no-next-action with a clear reason.
 */
export function projectHealth(i: HealthInput): Health {
  if (i.blocker) return { status: "blocked", reason: `blocker: ${i.blocker}` };
  if (i.taskBlockers && i.taskBlockers > 0) return { status: "blocked", reason: `${i.taskBlockers} task(s) marked blocked` };
  if (i.overdueCount > 0) return { status: "overdue", reason: `${i.overdueCount} commitment(s) past due` };
  if (i.openTasks === 0 && i.activeMilestones === 0) {
    return i.trackedItems === 0
      ? { status: "no-next-action", reason: "nothing tracked yet — add a milestone or first task" }
      : { status: "no-next-action", reason: "all tracked items closed — define the next step" };
  }
  if (i.stalledDays > 7) return { status: "stalled", reason: `no activity for ${i.stalledDays}d` };
  return { status: "on-track", reason: `${i.openTasks} open, ${i.activeMilestones} milestone(s) active` };
}

/** The clearest next step: highest-scored open task, or null (never invented). */
export function nextAction(tasks: ProjectTask[]): ProjectTask | null {
  const open = tasks.filter((t) => t.status === "active");
  if (!open.length) return null;
  return [...open].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.id.localeCompare(b.id))[0];
}

export interface ProjectDetailView {
  id: string;
  title: string;
  health: Health;
  progress: ProgressSummary;
  milestones: Milestone[];
  next: ProjectTask | null;
  openTasks: ProjectTask[];
}

export function composeProjectDetail(v: ProjectDetailView): string {
  const lines: string[] = [];
  lines.push(`${v.title} (${v.id})`);
  lines.push(`Health: ${v.health.status} — ${v.health.reason}`);
  lines.push(
    v.progress.percent === null
      ? "Progress: no tracked progress yet (add milestones/tasks — percentages are never guessed)"
      : `Progress: ${v.progress.percent}% — ${v.progress.itemsDone}/${v.progress.itemsTotal} items ` +
        `(milestones ${v.progress.milestonesDone}/${v.progress.milestonesTotal}, tasks ${v.progress.tasksDone}/${v.progress.tasksTotal})`,
  );
  if (v.milestones.length) {
    lines.push("", "Milestones:");
    for (const m of v.milestones) {
      lines.push(`- [${m.status === "done" ? "done" : "open"}] ${m.title}${m.due_date ? ` (due ${m.due_date})` : ""} (${m.id})`);
    }
  }
  if (v.next) {
    lines.push("", `Next action: ${v.next.title} (${v.next.id})${v.next.score != null ? ` [${v.next.score}]` : ""}`);
  } else {
    lines.push("", "Next action: none defined");
  }
  if (v.openTasks.length) {
    lines.push("", "Open tasks:");
    for (const t of v.openTasks.slice(0, 10)) lines.push(`- ${t.title} (${t.id})${t.due_date ? ` · due ${t.due_date}` : ""}`);
  }
  return lines.join("\n");
}

// ---------- /projects summary (upgraded from v2) ----------

export interface ProjectSummary {
  id: string;
  body: string;
  health: Health;
  progress: ProgressSummary;
  nextAction: string | null;
  stalledDays: number;
}

export function composeProjectSummaries(day: string, projects: ProjectSummary[]): string {
  if (!projects.length) return "(no projects yet — say \"start project: ...\")";
  const lines = [`Projects — ${day}`];
  for (const p of projects) {
    const bits: string[] = [`- ${p.body} (${p.id})`, `[${p.health.status}]`];
    bits.push(p.progress.percent === null ? "no tracked progress" : `${p.progress.percent}% (${p.progress.itemsDone}/${p.progress.itemsTotal})`);
    if (p.nextAction) bits.push(`next: ${p.nextAction}`);
    lines.push(bits.join(" · "));
    if (p.health.status !== "on-track") lines.push(`  ${p.health.reason}`);
  }
  return lines.join("\n");
}
