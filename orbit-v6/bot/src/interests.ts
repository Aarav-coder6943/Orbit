// ORBIT 6.0 Stage 1 — structured interest profile (P1).
//
// Design (plan D3): the profile is base weights (user-owned, seeded by
// migration 0017) + learned deltas (feedback-driven, resettable).
// effective = clamp(base + delta, 0, 1). Nothing in this module ever writes
// base_weight except setBaseWeight(), which only the /interests edit command
// calls — learning can never silently rewrite the original profile.
//
// Everything here is pure or takes a minimal db interface, so the weight
// math, category validation and base-immutability rules are unit-testable
// without D1 (same pattern as cronruns.ts).

/** The 7 fixed categories (spec P1). */
export const INTEREST_CATEGORIES = [
  "ai-ml",
  "software-engineering",
  "entrepreneurship",
  "hardware",
  "creative-tech",
  "education",
  "general",
] as const;

export type InterestCategory = (typeof INTEREST_CATEGORIES)[number];

export const INTEREST_LABELS: Record<InterestCategory, string> = {
  "ai-ml": "AI & Machine Learning",
  "software-engineering": "Software Engineering",
  entrepreneurship: "Entrepreneurship",
  hardware: "Hardware & Technology",
  "creative-tech": "Creative Technology",
  education: "Education",
  general: "General",
};

/** Tie-break order when a topic scores equally: spec priority (AI first). */
const CATEGORY_PRIORITY: InterestCategory[] = [...INTEREST_CATEGORIES];

export function isInterestCategory(x: string): x is InterestCategory {
  return (INTEREST_CATEGORIES as readonly string[]).includes(x);
}

/** Lowercase, punctuation→spaces, collapse — used for input + keywords. */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Fuzzy category validation for /interests edits and tool args.
 * Accepts slugs ("ai-ml"), labels ("AI & Machine Learning"), aliases
 * ("ai", "dev tools", "business"). Returns null for anything unknown —
 * callers must reject rather than guess (validation, not coercion).
 */
export function normalizeCategory(input: string): InterestCategory | null {
  const n = norm(input);
  if (!n) return null;
  if ((INTEREST_CATEGORIES as readonly string[]).includes(n)) return n as InterestCategory;

  const ALIASES: Record<string, InterestCategory> = {
    ai: "ai-ml",
    "ai ml": "ai-ml",
    "ai machine learning": "ai-ml",
    ml: "ai-ml",
    "machine learning": "ai-ml",
    "artificial intelligence": "ai-ml",
    "ai and machine learning": "ai-ml",
    "ai agents": "ai-ml",
    software: "software-engineering",
    "software engineering": "software-engineering",
    swe: "software-engineering",
    "dev tools": "software-engineering",
    devtools: "software-engineering",
    "developer tools": "software-engineering",
    programming: "software-engineering",
    "local ai infrastructure": "software-engineering",
    business: "entrepreneurship",
    startups: "entrepreneurship",
    hw: "hardware",
    "hardware technology": "hardware",
    "hardware and technology": "hardware",
    electronics: "hardware",
    technology: "hardware",
    creative: "creative-tech",
    "creative technology": "creative-tech",
    "game dev": "creative-tech",
    edu: "education",
    "general interests": "general",
  };
  if (ALIASES[n]) return ALIASES[n];

  // Label/slug partial match as a last resort (e.g. "engineering").
  for (const c of INTEREST_CATEGORIES) {
    if (norm(c) === n || norm(INTEREST_LABELS[c]) === n) return c;
  }
  return null;
}

/** Parse a user-supplied weight: "0.75" → 0.75, anything else → null. */
export function parseWeight(input: string): number | null {
  const n = Number(String(input).trim());
  if (!Number.isFinite(n) || n < 0 || n > 1) return null;
  return n;
}

/** effective = clamp(base + delta, 0, 1). Never stored — always computed. */
export function effectiveWeight(base: number, delta: number): number {
  const e = base + delta;
  return Math.min(1, Math.max(0, e));
}

/** Feedback deltas (spec P1: learn from save/explore/reject/ignore). */
export const FEEDBACK_DELTA: Record<FeedbackAction, number> = {
  save: 0.08,
  explore: 0.05,
  reject: -0.1,
  ignore: -0.04,
  log: 0, // a plain tally is not feedback — history only
};

export type FeedbackAction = "save" | "explore" | "reject" | "ignore" | "log";

export function isFeedbackAction(x: string): x is FeedbackAction {
  return x in FEEDBACK_DELTA;
}

/** Cumulative learned delta, clamped so one topic can't own the profile. */
export const DELTA_MIN = -0.5;
export const DELTA_MAX = 0.5;

export function nextLearnedDelta(current: number, action: FeedbackAction): number {
  const step = FEEDBACK_DELTA[action];
  return Math.min(DELTA_MAX, Math.max(DELTA_MIN, current + step));
}

// ---------------------------------------------------------------------------
// Topic → category classifier (log_interest)
// ---------------------------------------------------------------------------

interface Rule {
  kw: string; // normalized: single token or phrase
  score: number; // phrases count double (more specific)
}

// Ordered by spec priority — used only as a tie-break after score.
const RULES: Array<{ cat: InterestCategory; rules: Rule[] }> = [
  {
    cat: "ai-ml",
    rules: [
      "artificial intelligence", "machine learning", "large language model", "open weight",
      "reasoning model", "computer use", "vibe coding", "hugging face", "fine tune",
      "multimodal", "chatbot", "benchmark", "dataset", "embedding", "diffusion",
      "transformer", "neural", "inference", "prompt", "llm", "gpt", "rag", "agent",
      "agents", "ai", "ml",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
  {
    cat: "software-engineering",
    rules: [
      "open source", "opensource", "developer tools", "local ai infrastructure",
      "typescript", "javascript", "cloudflare", "framework", "repository", "automation",
      "programming", "refactor", "database", "compiler", "debug", "python", "rust",
      "n8n", "npm", "pypi", "sdk", "cli", "ide", "git", "api", "mcp", "devops",
      "code", "coding", "software", "developer", "library", "editor", "worker",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
  {
    cat: "entrepreneurship",
    rules: [
      "digital product", "side project", "passive income", "monetisation",
      "monetization", "subscription", "startup", "founder", "freelance", "revenue",
      "marketing", "business", "pricing", "profit", "customer", "commerce", "etsy",
      "gumroad", "saas", "indie", "sales",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
  {
    cat: "hardware",
    rules: [
      "raspberry pi", "3d printer", "microcontroller", "wearable", "robotics",
      "electronics", "embedded", "firmware", "circuit", "sensor", "drone", "arduino",
      "raspberry", "hardware", "glove", "gpu", "gpus", "cpu", "rtx", "iot", "pcb",
      "ram", "robot",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
  {
    cat: "creative-tech",
    rules: [
      "video editing", "video generation", "motion graphics", "game development",
      "game dev", "interactive experience", "virtual reality", "gamedev", "blender",
      "animation", "shader", "unity", "unreal", "graphics", "creative", "video",
      "editing", "motion", "vfx", "3d",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
  {
    cat: "education",
    rules: [
      "computer science", "mathematics", "psychology", "chemistry", "knowledge",
      "learning", "studying", "teaching", "curriculum", "scholarship", "revision",
      "homework", "education", "student", "teacher", "course", "exam", "igcse",
      "cambridge", "school", "study", "tutor", "maths", "math", "physics", "learn",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
  {
    cat: "general",
    rules: [
      "knowledge management", "productivity", "filmmaking", "storytelling",
      "scientific", "gaming", "science", "space", "news", "technology",
    ].map((kw) => ({ kw, score: kw.includes(" ") ? 2 : 1 })),
  },
];

/**
 * Deterministic topic → category. Scores keyword hits (phrases weight 2),
 * ties break by spec priority (AI first). No hits → 'general'.
 * Pure: the same topic always categorizes the same way (tested).
 */
export function categorizeTopic(topic: string): InterestCategory {
  const n = norm(topic);
  if (!n) return "general";
  const tokens = new Set(n.split(" "));

  let best: InterestCategory = "general";
  let bestScore = 0;
  for (const { cat, rules } of RULES) {
    let score = 0;
    for (const { kw, score: s } of rules) {
      const hit = kw.includes(" ") ? n.includes(kw) : tokens.has(kw) || tokens.has(kw + "s");
      if (hit) score += s;
    }
    if (score > bestScore) {
      bestScore = score;
      best = cat;
    }
    // equal scores keep the earlier (higher-priority) category
  }
  return best;
}

// ---------------------------------------------------------------------------
// Presentation (/interests view)
// ---------------------------------------------------------------------------

export interface ProfileRow {
  category: string;
  base_weight: number;
  learned_delta: number;
  updated_at: string;
  source: string;
}

export interface EventRow {
  category: string;
  topic: string | null;
  action: string;
  delta: number;
  created_at: string;
}

/**
 * The /interests message: effective weight with base and learned shown
 * SEPARATELY (the original profile is never hidden behind the learning),
 * top topics, recent learning, edit syntax.
 */
export function formatInterestProfile(
  rows: ProfileRow[],
  topics: Array<{ topic: string; count: number }>,
  events: EventRow[],
): string {
  const valid = rows.filter((r) => isInterestCategory(r.category));
  const sorted = [...valid].sort(
    (a, b) => effectiveWeight(b.base_weight, b.learned_delta) - effectiveWeight(a.base_weight, a.learned_delta),
  );

  const lines: string[] = ["Interest profile (effective = base + learned):", ""];
  if (!sorted.length) {
    lines.push("(not initialised yet)");
  }
  for (const r of sorted) {
    const eff = effectiveWeight(r.base_weight, r.learned_delta);
    const d = r.learned_delta;
    const dStr = d === 0 ? "±0.00" : `${d > 0 ? "+" : ""}${d.toFixed(2)}`;
    lines.push(
      `${INTEREST_LABELS[r.category as InterestCategory]} — ${eff.toFixed(2)} ` +
        `(base ${r.base_weight.toFixed(2)}, learned ${dStr})`,
    );
  }

  if (topics.length) {
    lines.push("", "Top topics:");
    for (const t of topics.slice(0, 8)) lines.push(`- ${t.topic} (${t.count}×)`);
  }

  if (events.length) {
    lines.push("", "Recent learning:");
    for (const e of events.slice(0, 5)) {
      const label = INTEREST_LABELS[e.category as InterestCategory] ?? e.category;
      const dStr = e.delta === 0 ? "" : ` ${e.delta > 0 ? "+" : ""}${e.delta.toFixed(2)}`;
      const what = e.topic ? `"${e.topic}"` : label;
      lines.push(`- ${e.action} ${what} → ${label}${dStr} (${e.created_at.slice(0, 10)})`);
    }
  }

  lines.push("", "Edit base: /interests base <category> <0–1>  ·  reset learning: /interests reset");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Persistence (minimal db surface — unit-testable with a fake)
// ---------------------------------------------------------------------------

export interface InterestDb {
  prepare(sql: string): {
    bind(...params: unknown[]): {
      run(): Promise<{ meta: { changes: number } }>;
      all<T>(): Promise<{ results: T[] | null }>;
      first<T>(): Promise<T | null>;
    };
    all<T>(): Promise<{ results: T[] | null }>;
  };
}

export async function loadProfile(db: InterestDb): Promise<ProfileRow[]> {
  const res = await db
    .prepare(
      "SELECT category, base_weight, learned_delta, updated_at, source FROM interest_profile",
    )
    .all<ProfileRow>();
  return res.results ?? [];
}

export async function loadRecentEvents(db: InterestDb, limit = 5): Promise<EventRow[]> {
  const res = await db
    .prepare(
      "SELECT category, topic, action, delta, created_at FROM interest_events ORDER BY id DESC LIMIT ?",
    )
    .bind(limit)
    .all<EventRow>();
  return res.results ?? [];
}

/**
 * The ONLY writer of base_weight — called exclusively by the explicit
 * /interests base edit command. Learning paths never reach this.
 */
export async function setBaseWeight(
  db: InterestDb,
  category: InterestCategory,
  weight: number,
  now: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE interest_profile SET base_weight = ?, updated_at = ?, source = 'user' WHERE category = ?",
    )
    .bind(weight, now, category)
    .run();
}

/**
 * Apply one feedback action: append the event, then (only when the delta
 * actually changes) update learned_delta — never base_weight.
 * Returns the applied step and the new cumulative delta.
 */
export async function applyFeedback(
  db: InterestDb,
  category: InterestCategory,
  action: FeedbackAction,
  topic: string | null,
  now: string,
  currentDelta: number,
): Promise<{ step: number; newDelta: number }> {
  const step = FEEDBACK_DELTA[action];
  const newDelta = nextLearnedDelta(currentDelta, action);
  await db
    .prepare(
      "INSERT INTO interest_events (category, topic, action, delta, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(category, topic, action, step, now)
    .run();
  if (newDelta !== currentDelta) {
    await db
      .prepare("UPDATE interest_profile SET learned_delta = ?, updated_at = ?, source = 'learning' WHERE category = ?")
      .bind(newDelta, now, category)
      .run();
  }
  return { step, newDelta };
}

/** Reset learned deltas to 0 — base weights untouched (D3: resettable). */
export async function resetLearnedDeltas(db: InterestDb, now: string): Promise<number> {
  const res = await db
    .prepare("UPDATE interest_profile SET learned_delta = 0, updated_at = ?, source = 'user' WHERE learned_delta != 0")
    .bind(now)
    .run();
  return res.meta.changes;
}

// ---------------------------------------------------------------------------
// Stage 5 delta hook — discovery feedback → learned interest movement
// ---------------------------------------------------------------------------

export interface DiscoveryFeedbackOutcome {
  category: InterestCategory;
  step: number;
  newDelta: number;
  changed: boolean;
}

/**
 * Feed a discovery feedback action (save/explore/reject/ignore) into the
 * Stage 1 learned deltas. Normalizes the category (falls back to the
 * topic classifier), rejects 'log' (a tally is not feedback), and reads the
 * CURRENT delta itself so the caller can't double-apply. Profile row
 * missing (pre-migration) → null: the discovery feedback is still saved by
 * the caller, no weights move, nothing throws.
 */
export async function applyDiscoveryFeedback(
  db: InterestDb,
  category: string,
  action: string,
  topic: string,
  now: string,
): Promise<DiscoveryFeedbackOutcome | null> {
  if (!isFeedbackAction(action) || action === "log") return null;
  const cat = normalizeCategory(category) ?? categorizeTopic(topic);
  const cur = await db
    .prepare("SELECT learned_delta FROM interest_profile WHERE category = ?")
    .bind(cat)
    .first<{ learned_delta: number }>();
  if (!cur) return null;
  const { step, newDelta } = await applyFeedback(db, cat, action, topic, now, cur.learned_delta);
  return { category: cat, step, newDelta, changed: newDelta !== cur.learned_delta };
}
