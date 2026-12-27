// Priority engine — pure logic, unit-tested (vitest).
//
// Rules (from ORBIT 2.0 spec):
// - Score is explainable: every factor contributes a visible component.
// - NEVER invent deadlines or missing information: absent factors contribute
//   0 and are listed as "unknown", not assumed.
// - Score range 0–100.

import { isValidDate } from "./schedule";
import { dateToUtcMs } from "./time";

export interface PriorityInput {
  due_date?: string | null; // commitment deadline (explicit only)
  importance?: number | null; // 1-5, user-stated; null = unknown
  effort_minutes?: number | null; // user-stated; null = unknown
  depends_on?: string | null; // blocking record id
  postpone_cost?: number | null; // 1-5, user-stated; null = unknown
  stalled_days?: number | null; // days since last activity on the project
  project_active?: boolean; // linked to an active project
}

export interface PriorityFactor {
  name: string;
  score: number; // points contributed
  weight: number;
  detail: string; // human explanation
}

export interface PriorityResult {
  score: number; // 0-100
  band: "critical" | "high" | "medium" | "low" | "someday";
  factors: PriorityFactor[];
  unknowns: string[]; // factors with no data — disclosed, never guessed
}

const DAY_MS = 86_400_000;

// Weights sum to 1.0; each factor scales its weight to 100 points.
const WEIGHTS = {
  urgency: 0.3,
  importance: 0.2,
  postpone_cost: 0.15,
  effort_fit: 0.15,
  dependency: 0.1,
  relevance: 0.1,
};

/** Urgency from deadline proximity (days). Overdue = max. */
function urgencyFactor(due: string | null | undefined, today: string): PriorityFactor | null {
  if (!due || !isValidDate(due)) return null;
  const days = Math.round((dateToUtcMs(due) - dateToUtcMs(today)) / DAY_MS);
  let pts: number;
  let detail: string;
  if (days < 0) {
    pts = 1;
    detail = `overdue by ${-days}d (${due})`;
  } else if (days === 0) {
    pts = 1;
    detail = `due today (${due})`;
  } else if (days <= 2) {
    pts = 0.85;
    detail = `due in ${days}d (${due})`;
  } else if (days <= 7) {
    pts = 0.6;
    detail = `due in ${days}d (${due})`;
  } else if (days <= 30) {
    pts = 0.3;
    detail = `due in ${days}d (${due})`;
  } else {
    pts = 0.1;
    detail = `due in ${days}d (${due})`;
  }
  return { name: "urgency", score: pts * 100 * WEIGHTS.urgency, weight: WEIGHTS.urgency, detail };
}

function scale(v: number, max: number): number {
  return Math.max(0, Math.min(1, v / max));
}

/**
 * Score one record. `today` is the IST date string (YYYY-MM-DD).
 * Factors with no user-provided data go to `unknowns` and contribute 0.
 */
export function scoreRecord(inp: PriorityInput, today: string): PriorityResult {
  const factors: PriorityFactor[] = [];
  const unknowns: string[] = [];

  // Urgency (deadline proximity)
  const urg = urgencyFactor(inp.due_date, today);
  if (urg) factors.push(urg);
  else unknowns.push("no due date stated");

  // Importance (user-stated 1-5)
  if (inp.importance != null && inp.importance >= 1 && inp.importance <= 5) {
    const pts = scale(inp.importance, 5) * 100 * WEIGHTS.importance;
    factors.push({ name: "importance", score: pts, weight: WEIGHTS.importance, detail: `importance ${inp.importance}/5 (stated)` });
  } else {
    unknowns.push("importance not stated");
  }

  // Consequences of postponement (user-stated 1-5)
  if (inp.postpone_cost != null && inp.postpone_cost >= 1 && inp.postpone_cost <= 5) {
    const pts = scale(inp.postpone_cost, 5) * 100 * WEIGHTS.postpone_cost;
    factors.push({ name: "postpone_cost", score: pts, weight: WEIGHTS.postpone_cost, detail: `cost of postponing ${inp.postpone_cost}/5 (stated)` });
  } else {
    unknowns.push("postpone cost not stated");
  }

  // Effort fit: unknown effort = unknown (do NOT assume small/large).
  if (inp.effort_minutes != null && inp.effort_minutes > 0) {
    // Smaller tasks score higher for "do it now" fit; 15min=1.0, 8h+=0.15.
    const fit = Math.max(0.15, 1 - Math.log10(inp.effort_minutes / 15) * 0.55);
    const pts = fit * 100 * WEIGHTS.effort_fit;
    const detail = `effort ~${inp.effort_minutes < 60 ? `${inp.effort_minutes}m` : `${Math.round(inp.effort_minutes / 60)}h`}`;
    factors.push({ name: "effort_fit", score: pts, weight: WEIGHTS.effort_fit, detail });
  } else {
    unknowns.push("effort not stated");
  }

  // Dependencies: something blocks this → it's gated, score penalty is honest
  // (a blocked task can't be done now, so it should NOT outrank unblocked work).
  if (inp.depends_on) {
    factors.push({
      name: "dependency",
      score: 0.25 * 100 * WEIGHTS.dependency,
      weight: WEIGHTS.dependency,
      detail: `blocked by ${inp.depends_on}`,
    });
  } else {
    factors.push({ name: "dependency", score: 1 * 100 * WEIGHTS.dependency, weight: WEIGHTS.dependency, detail: "no blockers" });
  }

  // Project relevance: active project link or recent stall.
  if (inp.project_active) {
    let pts = 1;
    let detail = "active project";
    if (inp.stalled_days != null && inp.stalled_days > 7) {
      pts = 0.5;
      detail = `active project, stalled ${inp.stalled_days}d`;
    }
    factors.push({ name: "relevance", score: pts * 100 * WEIGHTS.relevance, weight: WEIGHTS.relevance, detail });
  } else {
    unknowns.push("no active project link");
  }

  const score = Math.round(factors.reduce((sum, f) => sum + f.score, 0));
  const band = bandOfScore(score);

  return { score, band, factors, unknowns };
}

/** Single source of truth for score → band (used by scoring and /stats). */
export function bandOfScore(score: number): PriorityResult["band"] {
  return score >= 75 ? "critical" : score >= 55 ? "high" : score >= 35 ? "medium" : score >= 15 ? "low" : "someday";
}

/** Explain a score as compact lines (for /focus and briefings). */
export function explainPriority(r: PriorityResult): string {
  const lines = r.factors.map((f) => `  ${f.name}: +${f.score.toFixed(0)} — ${f.detail}`);
  if (r.unknowns.length) lines.push(`  unknown: ${r.unknowns.join("; ")}`);
  return lines.join("\n");
}
