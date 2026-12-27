// ORBIT 6.0 Stage 5 — discovery memory (P9, D4, P1-feedback).
//
// Covers: period query logic, provenance-split display (source facts
// verbatim, AI lines only when present and clearly marked), ID visibility
// rules (management vs conversation, D9), idempotent feedback writes, and
// the lookup-by-title path that keeps internal IDs out of chat.

import { describe, it, expect } from "vitest";
import {
  FEEDBACK_ACTIONS,
  formatDiscoveries,
  isDiscoveryFeedback,
  normalizePeriod,
  periodLabel,
  periodStart,
  queryDiscoveries,
  setDiscoveryFeedback,
  type DiscoveryDb,
  type DiscoveryRow,
  type Period,
} from "../src/discoveries";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const NOW_ISO = "2026-12-27T12:00:00.000Z";

// ---------------------------------------------------------------------------
// Fake D1: interprets the SELECT shape queryDiscoveries issues and the two
// feedback statements; keeps row state; logs SQL for write assertions.
// ---------------------------------------------------------------------------

function row(over: Partial<DiscoveryRow> = {}): DiscoveryRow {
  return {
    id: "orbit-discovery-0001",
    url: "https://example.com/story",
    title: "A discovery",
    published_at: "2026-12-25T08:00:00.000Z",
    discovered_at: "2026-12-26T09:00:00.000Z",
    category: "ai-ml",
    source_name: "hackernews",
    extract: "original snippet",
    interpretation: null,
    relevance_reason: null,
    verification: "single_source",
    stage: "release",
    feedback: null,
    explored: 0,
    ...over,
  };
}

interface Log {
  sql: string;
  params: unknown[];
}

function fakeDb(rows: DiscoveryRow[]): DiscoveryDb & { log: Log[] } {
  const log: Log[] = [];
  return {
    log,
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          const record = () => log.push({ sql, params });
          const simulate = (): DiscoveryRow[] => {
            let out = [...rows];
            let p = 0;
            if (sql.includes("discovered_at >= ?")) {
              const start = params[p++] as string;
              out = out.filter((r) => r.discovered_at >= start);
            }
            if (sql.includes("category = ?")) {
              const cat = params[p++] as string;
              out = out.filter((r) => r.category === cat);
            }
            if (sql.includes("LIKE ?")) {
              const like = String(params[p++]);
              const like2 = String(params[p++]);
              const toRx = (s: string) =>
                new RegExp(
                  `^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`,
                  "i",
                );
              out = out.filter((r) => toRx(like).test(r.title) || toRx(like2).test(r.extract));
            }
            out.sort((a, b) => b.discovered_at.localeCompare(a.discovered_at));
            const limit = Number(params[params.length - 1]);
            return out.slice(0, limit);
          };
          return {
            run: async () => {
              record();
              if (sql.includes("UPDATE discoveries")) {
                const [feedback, exploreFlag, , id] = params as [string, string, string, string];
                const r = rows.find((x) => x.id === id);
                if (r) {
                  r.feedback = feedback;
                  if (exploreFlag === "explore") r.explored = 1;
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              }
              throw new Error(`unexpected run: ${sql}`);
            },
            all: async <T>() => {
              record();
              return { results: simulate() as T[] | null };
            },
            first: async <T>() => {
              record();
              const pick = (r: DiscoveryRow) =>
                ({ id: r.id, category: r.category, title: r.title, feedback: r.feedback }) as T;
              if (sql.includes("WHERE id = ?")) {
                const r = rows.find((x) => x.id === (params[0] as string));
                return r ? pick(r) : null;
              }
              if (sql.includes("WHERE title = ?")) {
                const title = params[0] as string;
                const hits = rows
                  .filter((x) => x.title === title)
                  .sort((a, b) => b.discovered_at.localeCompare(a.discovered_at));
                return hits[0] ? pick(hits[0]) : null;
              }
              throw new Error(`unexpected first: ${sql}`);
            },
          };
        },
        all: async <T>() => ({ results: [] as T[] | null }),
      };
    },
  };
}

// ---------------------------------------------------------------------------

describe("period logic", () => {
  it("normalizes aliases and rejects unknown windows", () => {
    expect(normalizePeriod("")).toBe("week"); // default
    expect(normalizePeriod("today")).toBe("day");
    expect(normalizePeriod("7d")).toBe("week");
    expect(normalizePeriod("Week")).toBe("week");
    expect(normalizePeriod("monthly")).toBe("month");
    expect(normalizePeriod("everything")).toBe("all");
    expect(normalizePeriod("fortnight")).toBeNull();
  });

  it("computes ISO lower bounds from now", () => {
    expect(periodStart("day", NOW)).toBe(new Date(NOW - 86_400_000).toISOString());
    expect(periodStart("week", NOW)).toBe(new Date(NOW - 7 * 86_400_000).toISOString());
    expect(periodStart("month", NOW)).toBe(new Date(NOW - 30 * 86_400_000).toISOString());
    expect(periodStart("all", NOW)).toBeNull();
  });

  it("labels periods for display", () => {
    expect(periodLabel("week")).toBe("last 7 days");
    expect(periodLabel("all")).toBe("all time");
  });
});

describe("queryDiscoveries", () => {
  const rows = [
    row({ id: "orbit-discovery-0003", discovered_at: "2026-12-27T01:00:00.000Z", title: "Fresh find" }),
    row({ id: "orbit-discovery-0002", discovered_at: "2026-12-25T01:00:00.000Z", title: "llama.cpp update" }),
    row({ id: "orbit-discovery-0001", discovered_at: "2026-11-01T01:00:00.000Z", title: "Old find", category: "hardware" }),
  ];

  it("week window excludes older rows, newest first", async () => {
    const db = fakeDb(rows);
    const out = await queryDiscoveries(db, { period: "week", nowMs: NOW });
    expect(out.map((r) => r.id)).toEqual(["orbit-discovery-0003", "orbit-discovery-0002"]);
  });

  it("all period has no time filter", async () => {
    const db = fakeDb(rows);
    const out = await queryDiscoveries(db, { period: "all", nowMs: NOW });
    expect(out).toHaveLength(3);
  });

  it("filters by category", async () => {
    const db = fakeDb(rows);
    const out = await queryDiscoveries(db, { period: "all", category: "hardware", nowMs: NOW });
    expect(out.map((r) => r.id)).toEqual(["orbit-discovery-0001"]);
  });

  it("keyword filter matches titles case-insensitively", async () => {
    const db = fakeDb(rows);
    const out = await queryDiscoveries(db, { period: "all", q: "LLAMA", nowMs: NOW });
    expect(out.map((r) => r.id)).toEqual(["orbit-discovery-0002"]);
  });

  it("clamps the limit into 1..50", async () => {
    const db = fakeDb(rows);
    expect(await queryDiscoveries(db, { period: "all", limit: 0, nowMs: NOW })).toHaveLength(1);
    expect(await queryDiscoveries(db, { period: "all", limit: 999, nowMs: NOW })).toHaveLength(3);
  });

  it("selects the provenance columns (source and AI fields both read)", async () => {
    const db = fakeDb(rows);
    await queryDiscoveries(db, { period: "week", nowMs: NOW });
    const sql = db.log[0].sql;
    for (const col of ["url", "title", "published_at", "source_name", "extract", "interpretation", "relevance_reason", "feedback"]) {
      expect(sql).toContain(col);
    }
  });
});

describe("formatDiscoveries (provenance split, D4)", () => {
  it("renders source facts verbatim with the source line", () => {
    const msg = formatDiscoveries([row()], { period: "week", includeIds: true });
    expect(msg).toContain("A discovery");
    expect(msg).toContain("source: hackernews · published 2026-12-25");
    expect(msg).toContain("https://example.com/story");
    expect(msg).toContain("single_source · release");
  });

  it("never invents a missing published date (P2)", () => {
    const msg = formatDiscoveries([row({ published_at: null })], { period: "week" });
    expect(msg).toContain("date not given by source");
  });

  it("AI lines appear only when AI text exists, clearly marked", () => {
    const noAi = formatDiscoveries([row()], { period: "week" });
    expect(noAi).not.toContain("AI:");
    expect(noAi).not.toContain("AI relevance");

    const withAi = formatDiscoveries(
      [
        row({
          interpretation: "This pairs with your ORBIT project.",
          relevance_reason: "matches local-LLM interest",
        }),
      ],
      { period: "week" },
    );
    expect(withAi).toContain("AI: This pairs with your ORBIT project.");
    expect(withAi).toContain("AI relevance: matches local-LLM interest");
  });

  it("IDs are shown only for the management command (D9)", () => {
    const withIds = formatDiscoveries([row()], { period: "week", includeIds: true });
    const withoutIds = formatDiscoveries([row()], { period: "week", includeIds: false });
    expect(withIds).toContain("orbit-discovery-0001");
    expect(withoutIds).not.toContain("orbit-discovery");
  });

  it("shows feedback state when recorded", () => {
    expect(formatDiscoveries([row({ feedback: "save" })], { period: "week" })).toContain(
      "feedback: save",
    );
    expect(formatDiscoveries([row()], { period: "week" })).not.toContain("feedback:");
  });

  it("an empty window is an honest empty state", () => {
    const msg = formatDiscoveries([], { period: "week" });
    expect(msg).toContain("nothing recorded yet");
    expect(msg).toContain("last 7 days");
  });
});

describe("setDiscoveryFeedback (idempotent, D9)", () => {
  it("rejects invalid actions before touching the db", async () => {
    const db = fakeDb([row()]);
    expect(await setDiscoveryFeedback(db, { title: "A discovery" }, "banana", NOW_ISO)).toEqual({
      status: "invalid",
    });
    expect(db.log).toHaveLength(0);
    expect(FEEDBACK_ACTIONS.every((a) => isDiscoveryFeedback(a))).toBe(true);
    expect(isDiscoveryFeedback("log")).toBe(false);
  });

  it("not-found when neither id nor title resolves", async () => {
    const db = fakeDb([]);
    expect((await setDiscoveryFeedback(db, {}, "save", NOW_ISO)).status).toBe("not-found");
    expect((await setDiscoveryFeedback(db, { title: "missing" }, "save", NOW_ISO)).status).toBe(
      "not-found",
    );
  });

  it("records by title (no internal ID needed) and returns the row for the delta hook", async () => {
    const rows = [row()];
    const db = fakeDb(rows);
    const res = await setDiscoveryFeedback(db, { title: "A discovery" }, "save", NOW_ISO);
    expect(res.status).toBe("recorded");
    expect(res.row).toMatchObject({ id: "orbit-discovery-0001", category: "ai-ml", feedback: "save" });
    expect(rows[0].feedback).toBe("save");
    expect(db.log.some((l) => l.sql.includes("UPDATE discoveries"))).toBe(true);
  });

  it("explore also sets the explored flag", async () => {
    const rows = [row()];
    const db = fakeDb(rows);
    await setDiscoveryFeedback(db, { title: "A discovery" }, "explore", NOW_ISO);
    expect(rows[0].explored).toBe(1);
    expect(rows[0].feedback).toBe("explore");
  });

  it("same feedback twice → unchanged, no second UPDATE (delta moves once)", async () => {
    const rows = [row({ feedback: "save" })];
    const db = fakeDb(rows);
    const res = await setDiscoveryFeedback(db, { title: "A discovery" }, "save", NOW_ISO);
    expect(res.status).toBe("unchanged");
    expect(db.log.filter((l) => l.sql.includes("UPDATE"))).toHaveLength(0);
    expect(rows[0].feedback).toBe("save");
  });

  it("lookup by id (management path) works and targets the right row", async () => {
    const rows = [row(), row({ id: "orbit-discovery-0002", title: "Other" })];
    const db = fakeDb(rows);
    const res = await setDiscoveryFeedback(db, { id: "orbit-discovery-0002" }, "reject", NOW_ISO);
    expect(res.status).toBe("recorded");
    expect(rows[1].feedback).toBe("reject");
    expect(rows[0].feedback).toBeNull();
  });

  it("title lookup picks the most recent match", async () => {
    const rows = [
      row({ id: "orbit-discovery-0001", discovered_at: "2026-12-20T00:00:00.000Z" }),
      row({ id: "orbit-discovery-0009", discovered_at: "2026-12-26T00:00:00.000Z" }),
    ];
    const db = fakeDb(rows);
    const res = await setDiscoveryFeedback(db, { title: "A discovery" }, "ignore", NOW_ISO);
    expect(res.row?.id).toBe("orbit-discovery-0009");
  });
});
