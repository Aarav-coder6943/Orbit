// ORBIT 6.0 Stage 1 — interest intelligence (P1).
//
// Pins the three spec guarantees:
//   1. weighted profile math (effective = base + learned, clamped)
//   2. 7-category validation (fuzzy input, garbage rejected, never guessed)
//   3. base weights are NEVER touched by learning — only the explicit edit
//      path writes base_weight, and it never touches learned_delta.

import { describe, it, expect } from "vitest";
import {
  INTEREST_CATEGORIES,
  INTEREST_LABELS,
  FEEDBACK_DELTA,
  DELTA_MIN,
  DELTA_MAX,
  categorizeTopic,
  effectiveWeight,
  formatInterestProfile,
  isFeedbackAction,
  loadProfile,
  loadRecentEvents,
  nextLearnedDelta,
  normalizeCategory,
  parseWeight,
  applyDiscoveryFeedback,
  applyFeedback,
  resetLearnedDeltas,
  setBaseWeight,
  type InterestDb,
  type ProfileRow,
  type EventRow,
} from "../src/interests";

// ---------------------------------------------------------------------------
// Fake D1: interprets only the six statements interests.ts issues, keeps
// row state, and logs every SQL string for immutability assertions.
// ---------------------------------------------------------------------------
interface State {
  profile: Map<string, { base: number; delta: number; source: string }>;
  events: Array<{ category: string; topic: string | null; action: string; delta: number; created_at: string }>;
  sqlLog: string[];
}

function fakeDb(state: State): InterestDb {
  return {
    prepare(sql: string) {
      state.sqlLog.push(sql);
      const exec = (params: unknown[]) => {
        if (sql.includes("SELECT category, base_weight")) {
          return {
            results: [...state.profile.entries()].map(([category, r]) => ({
              category,
              base_weight: r.base,
              learned_delta: r.delta,
              updated_at: "2026-12-27T00:00:00Z",
              source: r.source,
            })),
          };
        }
        if (sql.includes("FROM interest_events")) {
          const limit = Number(params[0] ?? 5);
          return { results: state.events.slice(-limit).reverse() };
        }
        if (sql.includes("SET base_weight")) {
          const [weight, , category] = params as [number, string, string];
          const row = state.profile.get(category);
          if (row) {
            row.base = weight;
            row.source = "user";
          }
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("INSERT INTO interest_events")) {
          const [category, topic, action, delta, created_at] = params as [
            string, string | null, string, number, string,
          ];
          state.events.push({ category, topic, action, delta, created_at });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET learned_delta = ?")) {
          const [delta, , category] = params as [number, string, string];
          const row = state.profile.get(category);
          if (row) {
            row.delta = delta;
            row.source = "learning";
          }
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("SET learned_delta = 0")) {
          let changes = 0;
          for (const row of state.profile.values()) {
            if (row.delta !== 0) {
              row.delta = 0;
              row.source = "user";
              changes++;
            }
          }
          return { meta: { changes } };
        }
        if (sql.includes("SELECT learned_delta FROM interest_profile")) {
          const [category] = params as [string];
          const row = state.profile.get(category);
          return row ? { learned_delta: row.delta } : null;
        }
        throw new Error(`unexpected sql: ${sql}`);
      };
      return {
        bind: (...params: unknown[]) => ({
          run: async () => exec(params),
          all: async <T>() => exec(params) as { results: T[] | null },
          first: async <T>() => exec(params) as T | null,
        }),
        all: async <T>() => exec([]) as { results: T[] | null },
      };
    },
  };
}

function seedState(): State {
  const profile = new Map<string, { base: number; delta: number; source: string }>();
  for (const c of INTEREST_CATEGORIES) {
    profile.set(c, { base: 0.5, delta: 0, source: "seed" });
  }
  return { profile, events: [], sqlLog: [] };
}

// ---------------------------------------------------------------------------

describe("category validation", () => {
  it("has exactly the 7 spec categories", () => {
    expect(INTEREST_CATEGORIES).toHaveLength(7);
    expect(new Set(INTEREST_CATEGORIES).size).toBe(7);
    for (const c of INTEREST_CATEGORIES) expect(INTEREST_LABELS[c]).toBeTruthy();
  });

  it("accepts slugs, labels and common aliases", () => {
    expect(normalizeCategory("ai-ml")).toBe("ai-ml");
    expect(normalizeCategory("AI & Machine Learning")).toBe("ai-ml");
    expect(normalizeCategory("ai")).toBe("ai-ml");
    expect(normalizeCategory("dev tools")).toBe("software-engineering");
    expect(normalizeCategory("Software Engineering")).toBe("software-engineering");
    expect(normalizeCategory("business")).toBe("entrepreneurship");
    expect(normalizeCategory("hw")).toBe("hardware");
    expect(normalizeCategory("creative")).toBe("creative-tech");
    expect(normalizeCategory("edu")).toBe("education");
    expect(normalizeCategory("general interests")).toBe("general");
  });

  it("rejects garbage instead of guessing", () => {
    expect(normalizeCategory("")).toBeNull();
    expect(normalizeCategory("   ")).toBeNull();
    expect(normalizeCategory("quantum basket weaving")).toBeNull();
    expect(normalizeCategory("123")).toBeNull();
  });

  it("parseWeight only accepts 0..1 numbers", () => {
    expect(parseWeight("0.75")).toBe(0.75);
    expect(parseWeight("0")).toBe(0);
    expect(parseWeight("1")).toBe(1);
    expect(parseWeight("1.5")).toBeNull();
    expect(parseWeight("-0.2")).toBeNull();
    expect(parseWeight("high")).toBeNull();
  });
});

describe("weight math", () => {
  it("effective = base + delta, clamped to 0..1", () => {
    expect(effectiveWeight(0.5, 0.2)).toBeCloseTo(0.7);
    expect(effectiveWeight(0.95, 0.08)).toBe(1); // clamp up
    expect(effectiveWeight(0.1, -0.5)).toBe(0); // clamp down
    expect(effectiveWeight(0.5, 0)).toBe(0.5);
  });

  it("feedback steps match the spec actions", () => {
    expect(FEEDBACK_DELTA.save).toBeGreaterThan(0);
    expect(FEEDBACK_DELTA.explore).toBeGreaterThan(0);
    expect(FEEDBACK_DELTA.reject).toBeLessThan(0);
    expect(FEEDBACK_DELTA.ignore).toBeLessThan(0);
    expect(FEEDBACK_DELTA.log).toBe(0); // a tally is not feedback
    expect(isFeedbackAction("save")).toBe(true);
    expect(isFeedbackAction("banana")).toBe(false);
  });

  it("cumulative delta applies each step and clamps", () => {
    expect(nextLearnedDelta(0, "save")).toBeCloseTo(0.08);
    expect(nextLearnedDelta(0, "reject")).toBeCloseTo(-0.1);
    expect(nextLearnedDelta(0, "log")).toBe(0);
    expect(nextLearnedDelta(0.48, "save")).toBe(DELTA_MAX); // clamp up
    expect(nextLearnedDelta(-0.45, "reject")).toBe(DELTA_MIN); // clamp down
    expect(nextLearnedDelta(0.1, "save")).toBeCloseTo(0.18);
  });
});

describe("base weights are never rewritten by learning", () => {
  it("applyFeedback issues no UPDATE touching base_weight", async () => {
    const state = seedState();
    const db = fakeDb(state);
    state.sqlLog.length = 0;
    await applyFeedback(db, "ai-ml", "save", "agents", "2026-12-27T00:00:00Z", 0);
    const updates = state.sqlLog.filter((s) => s.startsWith("UPDATE"));
    expect(updates.length).toBe(1);
    for (const u of updates) expect(u).not.toContain("base_weight");
    expect(state.profile.get("ai-ml")!.base).toBe(0.5);
    expect(state.profile.get("ai-ml")!.delta).toBeCloseTo(0.08);
  });

  it("setBaseWeight writes base only — learned_delta untouched", async () => {
    const state = seedState();
    const db = fakeDb(state);
    state.profile.get("hardware")!.delta = 0.15;
    state.sqlLog.length = 0;
    await setBaseWeight(db, "hardware", 0.8, "2026-12-27T00:00:00Z");
    expect(state.sqlLog).toHaveLength(1);
    expect(state.sqlLog[0]).toContain("base_weight");
    expect(state.sqlLog[0]).not.toContain("learned_delta = ?");
    expect(state.profile.get("hardware")).toEqual({ base: 0.8, delta: 0.15, source: "user" });
  });

  it("reset clears deltas but leaves base weights alone", async () => {
    const state = seedState();
    const db = fakeDb(state);
    state.profile.get("ai-ml")!.delta = 0.2;
    state.profile.get("general")!.delta = -0.1;
    const changed = await resetLearnedDeltas(db, "2026-12-27T00:00:00Z");
    expect(changed).toBe(2);
    expect(state.profile.get("ai-ml")!.delta).toBe(0);
    expect(state.profile.get("ai-ml")!.base).toBe(0.5);
    expect(state.profile.get("general")!.base).toBe(0.5);
    // second reset is a no-op
    expect(await resetLearnedDeltas(db, "2026-12-27T00:00:01Z")).toBe(0);
  });

  it("only the explicit edit path sets source='user' on base", async () => {
    const state = seedState();
    const db = fakeDb(state);
    await applyFeedback(db, "education", "reject", "quizlet", "2026-12-27T00:00:00Z", 0);
    expect(state.profile.get("education")!.source).toBe("learning");
    await setBaseWeight(db, "education", 0.4, "2026-12-27T00:01:00Z");
    expect(state.profile.get("education")!.source).toBe("user");
  });
});

describe("event log", () => {
  it("records action, topic, category and step", async () => {
    const state = seedState();
    const db = fakeDb(state);
    await applyFeedback(db, "ai-ml", "explore", "llama.cpp", "2026-12-27T00:00:00Z", 0);
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toEqual({
      category: "ai-ml",
      topic: "llama.cpp",
      action: "explore",
      delta: FEEDBACK_DELTA.explore,
      created_at: "2026-12-27T00:00:00Z",
    });
  });

  it("'log' records history but never moves the delta", async () => {
    const state = seedState();
    const db = fakeDb(state);
    state.sqlLog.length = 0;
    const r = await applyFeedback(db, "ai-ml", "log", "local LLMs", "2026-12-27T00:00:00Z", 0.1);
    expect(r.newDelta).toBe(0.1); // unchanged
    expect(state.events).toHaveLength(1);
    expect(state.events[0].delta).toBe(0);
    expect(state.sqlLog.every((s) => !s.includes("SET learned_delta"))).toBe(true);
    expect(state.profile.get("ai-ml")!.delta).toBe(0);
  });

  it("loadProfile / loadRecentEvents round-trip through the fake", async () => {
    const state = seedState();
    const db = fakeDb(state);
    await applyFeedback(db, "ai-ml", "save", "x", "2026-12-27T00:00:00Z", 0);
    const rows: ProfileRow[] = await loadProfile(db);
    expect(rows).toHaveLength(7);
    const events: EventRow[] = await loadRecentEvents(db, 5);
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe("save");
  });
});

describe("categorizeTopic", () => {
  it("routes spec topics to their categories", () => {
    expect(categorizeTopic("AI agents")).toBe("ai-ml");
    expect(categorizeTopic("local LLMs")).toBe("ai-ml");
    expect(categorizeTopic("open-weight models")).toBe("ai-ml");
    expect(categorizeTopic("Cloudflare Workers API")).toBe("software-engineering");
    expect(categorizeTopic("Python dev tools")).toBe("software-engineering");
    expect(categorizeTopic("Etsy shop launch")).toBe("entrepreneurship");
    expect(categorizeTopic("SaaS pricing")).toBe("entrepreneurship");
    expect(categorizeTopic("Raspberry Pi 5 sensors")).toBe("hardware");
    expect(categorizeTopic("GPU upgrades")).toBe("hardware");
    expect(categorizeTopic("AI video generation")).toBe("creative-tech");
    expect(categorizeTopic("video editing tool")).toBe("creative-tech");
    expect(categorizeTopic("IGCSE math tutor")).toBe("education");
    expect(categorizeTopic("physics revision")).toBe("education");
    expect(categorizeTopic("gaming and productivity")).toBe("general");
    expect(categorizeTopic("filmmaking storytelling")).toBe("general");
  });

  it("phrase specificity beats a bare 'ai'", () => {
    // spec puts AI video generation under Creative Technology
    expect(categorizeTopic("AI video generation")).toBe("creative-tech");
  });

  it("ties break toward AI/agents/dev-tools first", () => {
    expect(categorizeTopic("AI API")).toBe("ai-ml");
  });

  it("falls back to general for unknown or empty input", () => {
    expect(categorizeTopic("chess")).toBe("general");
    expect(categorizeTopic("")).toBe("general");
  });

  it("is deterministic", () => {
    const t = "local LLM inference on a Raspberry Pi";
    expect(categorizeTopic(t)).toBe(categorizeTopic(t));
  });
});

describe("formatInterestProfile", () => {
  const rows: ProfileRow[] = [
    { category: "general", base_weight: 0.35, learned_delta: 0, updated_at: "2026-12-27T00:00:00Z", source: "seed" },
    { category: "ai-ml", base_weight: 0.95, learned_delta: -0.1, updated_at: "2026-12-27T00:00:00Z", source: "learning" },
    { category: "hardware", base_weight: 0.65, learned_delta: 0.05, updated_at: "2026-12-27T00:00:00Z", source: "user" },
  ];

  it("shows base and learned separately, sorted by effective", () => {
    const msg = formatInterestProfile(rows, [], []);
    const aiIdx = msg.indexOf("AI & Machine Learning");
    const hwIdx = msg.indexOf("Hardware & Technology");
    const genIdx = msg.indexOf("General");
    expect(aiIdx).toBeGreaterThanOrEqual(0);
    expect(aiIdx).toBeLessThan(hwIdx); // 0.85 > 0.70
    expect(hwIdx).toBeLessThan(genIdx); // 0.70 > 0.35
    expect(msg).toContain("base 0.95, learned -0.10");
    expect(msg).toContain("base 0.65, learned +0.05");
    expect(msg).toContain("base 0.35, learned ±0.00");
    expect(msg).toContain("/interests base <category>");
    expect(msg).toContain("/interests reset");
  });

  it("lists top topics and recent learning when present", () => {
    const msg = formatInterestProfile(
      rows,
      [{ topic: "local LLMs", count: 3 }],
      [{ category: "ai-ml", topic: "agents", action: "save", delta: 0.08, created_at: "2026-12-26T00:00:00Z" }],
    );
    expect(msg).toContain("Top topics:");
    expect(msg).toContain("- local LLMs (3×)");
    expect(msg).toContain("Recent learning:");
    expect(msg).toContain('save "agents" → AI & Machine Learning +0.08 (2026-12-26)');
  });

  it("handles an empty profile honestly (pre-migration)", () => {
    const msg = formatInterestProfile([], [], []);
    expect(msg).toContain("(not initialised yet)");
  });

  it("ignores unknown category rows instead of crashing", () => {
    const msg = formatInterestProfile(
      [...rows, { category: "bogus", base_weight: 1, learned_delta: 0, updated_at: "", source: "seed" }],
      [],
      [],
    );
    expect(msg).not.toContain("bogus");
  });
});

// ---------------------------------------------------------------------------
// Stage 5: discovery feedback → learned interest deltas (the delta hook)
// ---------------------------------------------------------------------------

describe("applyDiscoveryFeedback (feedback→delta loop)", () => {
  const NOW = "2026-12-27T00:00:00Z";

  it("save moves the learned delta and reports the outcome", async () => {
    const state = seedState();
    const db = fakeDb(state);
    const out = await applyDiscoveryFeedback(db, "ai-ml", "save", "AI agents release", NOW);
    expect(out).toMatchObject({ category: "ai-ml", changed: true });
    expect(out!.step).toBeCloseTo(FEEDBACK_DELTA.save);
    expect(out!.newDelta).toBeCloseTo(0.08);
    expect(state.profile.get("ai-ml")!.delta).toBeCloseTo(0.08);
    expect(state.profile.get("ai-ml")!.base).toBe(0.5); // base untouched
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({ action: "save", topic: "AI agents release" });
  });

  it("reject moves the delta down", async () => {
    const state = seedState();
    const db = fakeDb(state);
    const out = await applyDiscoveryFeedback(db, "education", "reject", "quiz app", NOW);
    expect(out!.newDelta).toBeCloseTo(-0.1);
    expect(state.profile.get("education")!.delta).toBeCloseTo(-0.1);
  });

  it("'log' and unknown actions are refused with no write at all", async () => {
    const state = seedState();
    const db = fakeDb(state);
    state.sqlLog.length = 0;
    expect(await applyDiscoveryFeedback(db, "ai-ml", "log", "x", NOW)).toBeNull();
    expect(await applyDiscoveryFeedback(db, "ai-ml", "banana", "x", NOW)).toBeNull();
    expect(state.sqlLog).toHaveLength(0);
    expect(state.events).toHaveLength(0);
  });

  it("an unknown category falls back to the topic classifier", async () => {
    const state = seedState();
    const db = fakeDb(state);
    const out = await applyDiscoveryFeedback(db, "bogus-category", "explore", "Raspberry Pi sensors", NOW);
    expect(out!.category).toBe("hardware");
    expect(state.profile.get("hardware")!.delta).toBeCloseTo(FEEDBACK_DELTA.explore);
  });

  it("missing profile row → null, nothing written (pre-migration production)", async () => {
    const state = seedState();
    const db = fakeDb(state);
    state.profile.delete("education");
    const out = await applyDiscoveryFeedback(db, "education", "save", "x", NOW);
    expect(out).toBeNull();
    expect(state.events).toHaveLength(0);
  });

  it("reads the current delta each call — repeat feedback accumulates", async () => {
    const state = seedState();
    const db = fakeDb(state);
    await applyDiscoveryFeedback(db, "ai-ml", "reject", "x", NOW);
    await applyDiscoveryFeedback(db, "ai-ml", "reject", "x", NOW);
    expect(state.profile.get("ai-ml")!.delta).toBeCloseTo(-0.2);
    expect(state.events).toHaveLength(2);
  });
});
