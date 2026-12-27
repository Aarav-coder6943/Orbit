// ORBIT 6.0 Stage 5 — discovery memory (P9, plan D4/P1-feedback).
//
// Query + display + feedback writes for the `discoveries` table populated
// by Stages 2–3. The display enforces the provenance split: original
// source facts (title, source, published date, URL) are rendered as-is;
// AI-written fields (interpretation, relevance_reason) only ever appear on
// a line explicitly prefixed "AI:" — and only when they exist (never
// fabricated to fill a line).
//
// Feedback (save/explore/reject/ignore) updates the row idempotently and
// returns what changed so the caller can feed the Stage 1 interest deltas
// through interests.applyDiscoveryFeedback. Internal IDs are shown only
// when the caller asks for them (management command), never in tool output
// the model might echo (D9).

export type Period = "day" | "week" | "month" | "all";

export const PERIODS: Period[] = ["day", "week", "month", "all"];

const PERIOD_MS: Record<Exclude<Period, "all">, number> = {
  day: 24 * 3600_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
};

export function normalizePeriod(input: string): Period | null {
  const s = input.trim().toLowerCase();
  if (!s) return "week";
  if (s === "today" || s === "1d" || s === "day") return "day";
  if (s === "7d" || s === "week" || s === "weekly") return "week";
  if (s === "30d" || s === "month" || s === "monthly") return "month";
  if (s === "all" || s === "everything") return "all";
  return null;
}

export function periodLabel(period: Period): string {
  return period === "all" ? "all time" : `last ${period === "day" ? "24h" : period === "week" ? "7 days" : "30 days"}`;
}

/** ISO lower bound for the period; null = no time filter (all). */
export function periodStart(period: Period, nowMs: number): string | null {
  if (period === "all") return null;
  return new Date(nowMs - PERIOD_MS[period]).toISOString();
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

export interface DiscoveryRow {
  id: string;
  url: string;
  title: string;
  published_at: string | null;
  discovered_at: string;
  category: string;
  source_name: string;
  extract: string;
  interpretation: string | null;
  relevance_reason: string | null;
  verification: string;
  stage: string;
  feedback: string | null;
  explored: number;
}

export interface DiscoveryQuery {
  period: Period;
  category?: string;
  q?: string;
  limit?: number;
  nowMs?: number;
}

export interface DiscoveryDb {
  prepare(sql: string): {
    bind(...params: unknown[]): {
      run(): Promise<{ meta: { changes: number } }>;
      all<T>(): Promise<{ results: T[] | null }>;
      first<T>(): Promise<T | null>;
    };
    all<T>(): Promise<{ results: T[] | null }>;
  };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

const SELECT_COLS =
  "id, url, title, published_at, discovered_at, category, source_name, extract, " +
  "interpretation, relevance_reason, verification, stage, feedback, explored";

export async function queryDiscoveries(
  db: DiscoveryDb,
  opts: DiscoveryQuery,
): Promise<DiscoveryRow[]> {
  const now = opts.nowMs ?? Date.now();
  const start = periodStart(opts.period, now);
  const where: string[] = [];
  const params: unknown[] = [];
  if (start) {
    where.push("discovered_at >= ?");
    params.push(start);
  }
  if (opts.category) {
    where.push("category = ?");
    params.push(opts.category);
  }
  if (opts.q) {
    where.push("(title LIKE ? ESCAPE '\\' OR extract LIKE ? ESCAPE '\\')");
    const like = `%${escapeLike(opts.q)}%`;
    params.push(like, like);
  }
  const sql =
    `SELECT ${SELECT_COLS} FROM discoveries` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY discovered_at DESC LIMIT ?";
  params.push(Math.min(Math.max(1, opts.limit ?? 10), 50));
  const res = await db.prepare(sql).bind(...params).all<DiscoveryRow>();
  return res.results ?? [];
}

// ---------------------------------------------------------------------------
// Display (provenance split)
// ---------------------------------------------------------------------------

export interface FormatOptions {
  period: Period;
  includeIds?: boolean; // management command only (D9)
}

/**
 * Render discoveries with the provenance split visible: source facts on
 * the "source:" line, AI text only on an "AI:"-prefixed line when present.
 */
export function formatDiscoveries(rows: DiscoveryRow[], opts: FormatOptions): string {
  if (!rows.length) {
    return `Discoveries — ${periodLabel(opts.period)}: nothing recorded yet.`;
  }
  const lines: string[] = [
    `Discoveries — ${periodLabel(opts.period)}: ${rows.length} item${rows.length === 1 ? "" : "s"}`,
    "",
  ];
  rows.forEach((r, i) => {
    const pub = r.published_at
      ? r.published_at.slice(0, 10)
      : "date not given by source"; // P2: never invent a date
    lines.push(`${i + 1}. ${r.title}`);
    lines.push(`   source: ${r.source_name} · published ${pub}`);
    lines.push(`   ${r.url}`);
    if (r.interpretation) lines.push(`   AI: ${r.interpretation}`);
    if (r.relevance_reason) lines.push(`   AI relevance: ${r.relevance_reason}`);
    const status = [r.verification, r.stage !== "unknown" ? r.stage : null]
      .filter(Boolean)
      .join(" · ");
    const fb = r.feedback ? ` · feedback: ${r.feedback}` : "";
    lines.push(`   ${status}${fb}`);
    if (opts.includeIds) lines.push(`   ${r.id}`);
  });
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Feedback write (idempotent; returns what changed for the delta hook)
// ---------------------------------------------------------------------------

export type FeedbackAction = "save" | "explore" | "reject" | "ignore";

export const FEEDBACK_ACTIONS: FeedbackAction[] = ["save", "explore", "reject", "ignore"];

export function isDiscoveryFeedback(x: string): x is FeedbackAction {
  return (FEEDBACK_ACTIONS as string[]).includes(x);
}

export interface FeedbackLookup {
  id?: string;
  title?: string;
}

export interface FeedbackResult {
  status: "recorded" | "unchanged" | "not-found" | "invalid";
  row?: Pick<DiscoveryRow, "id" | "category" | "title" | "feedback">;
}

/**
 * Set a discovery's feedback idempotently. Same feedback twice →
 * "unchanged" (no write, so the interest delta moves exactly once).
 * Lookup by id (management) or by latest title match (conversation — no
 * internal IDs needed, D9).
 */
export async function setDiscoveryFeedback(
  db: DiscoveryDb,
  lookup: FeedbackLookup,
  action: string,
  now: string,
): Promise<FeedbackResult> {
  if (!isDiscoveryFeedback(action)) return { status: "invalid" };

  const found = lookup.id
    ? await db
        .prepare("SELECT id, category, title, feedback FROM discoveries WHERE id = ? LIMIT 1")
        .bind(lookup.id)
        .first<Pick<DiscoveryRow, "id" | "category" | "title" | "feedback">>()
    : lookup.title
      ? await db
          .prepare(
            "SELECT id, category, title, feedback FROM discoveries WHERE title = ? ORDER BY discovered_at DESC LIMIT 1",
          )
          .bind(lookup.title)
          .first<Pick<DiscoveryRow, "id" | "category" | "title" | "feedback">>()
      : null;

  if (!found) return { status: "not-found" };
  if (found.feedback === action) return { status: "unchanged", row: found };

  await db
    .prepare(
      "UPDATE discoveries SET feedback = ?, explored = CASE WHEN ? = 'explore' THEN 1 ELSE explored END, updated_at = ? WHERE id = ?",
    )
    .bind(action, action, now, found.id)
    .run();

  return { status: "recorded", row: { ...found, feedback: action } };
}
