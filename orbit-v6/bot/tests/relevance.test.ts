// ORBIT 6.0 Stage 4 — relevance engine (P4, plan D5).
//
// Pins: spec-seeded profile, per-dimension scoring, drop-when-no-fit
// (no project match → dropped, never shown), tri-state honesty (unknown
// stays unknown), and the 7-part recommendation format (what/why/oss/free/
// hardware-fit/which-project/try-now).

import { describe, it, expect } from "vitest";
import {
  DEFAULT_PROFILE,
  DROP_THRESHOLD,
  WEIGHTS,
  addHardware,
  composeRecommendations,
  formatProfile,
  formatRecommendation,
  hardwareFit,
  openness,
  parseProfile,
  projectMatch,
  removeHardware,
  removeProject,
  scoreItem,
  tokens,
  upsertProject,
  type Profile,
  type ScoreableItem,
} from "../src/relevance";

const WEIGHTS_SUM =
  WEIGHTS.interest + WEIGHTS.project + WEIGHTS.hardware + WEIGHTS.openness;

function item(over: Partial<ScoreableItem> = {}): ScoreableItem {
  return { title: "thing", excerpt: "", ...over };
}

const HW_WEIGHTS: Record<string, number> = {
  "ai-ml": 0.95,
  "software-engineering": 0.9,
  entrepreneurship: 0.55,
  hardware: 0.65,
  "creative-tech": 0.6,
  education: 0.5,
  general: 0.35,
};

// ---------------------------------------------------------------------------

describe("spec-seeded profile", () => {
  it("contains every known project from the spec", () => {
    const names = DEFAULT_PROFILE.projects.map((p) => p.name.toLowerCase());
    for (const expected of [
      "orbit",
      "feedguard",
      "ai tutor",
      "scope smart glove",
      "raspberry pi",
      "video editing tool",
      "idea capture system",
      "etsy shop",
      "gumroad side",
    ]) {
      expect(names.some((n) => n.includes(expected))).toBe(true);
    }
  });

  it("contains every spec hardware item", () => {
    const hw = DEFAULT_PROFILE.hardware.join(" | ").toLowerCase();
    expect(hw).toContain("windows laptop");
    expect(hw).toContain("intel core 7 240h");
    expect(hw).toContain("rtx 4050");
    expect(hw).toContain("6gb");
    expect(hw).toContain("16gb ram");
    expect(hw).toContain("raspberry pi 5");
  });
});

describe("profile parsing & editing", () => {
  it("parseProfile rejects garbage and partial shapes", () => {
    expect(parseProfile(null)).toBeNull();
    expect(parseProfile("string")).toBeNull();
    expect(parseProfile([1, 2])).toBeNull();
    expect(parseProfile({ projects: "no" })).toBeNull();
    expect(parseProfile({ projects: [], hardware: [] })).toEqual({ projects: [], hardware: [] });
  });

  it("parseProfile drops invalid entries, keeps valid ones", () => {
    const p = parseProfile({
      projects: [{ name: "ok", description: "d" }, { name: "", description: "x" }, "junk"],
      hardware: ["16GB RAM", 42, "  "],
    });
    expect(p?.projects).toEqual([{ name: "ok", description: "d" }]);
    expect(p?.hardware).toEqual(["16GB RAM"]);
  });

  it("upsert adds new and updates existing case-insensitively", () => {
    let p = upsertProject(DEFAULT_PROFILE, "New Tool", "does things");
    expect(p.projects).toHaveLength(DEFAULT_PROFILE.projects.length + 1);
    p = upsertProject(p, "new tool", "updated description");
    expect(p.projects).toHaveLength(DEFAULT_PROFILE.projects.length + 1);
    expect(p.projects.find((x) => x.name === "New Tool")?.description).toBe("updated description");
    // original default untouched (immutability)
    expect(DEFAULT_PROFILE.projects).toHaveLength(9);
  });

  it("removeProject removes only the named project", () => {
    const p = removeProject(DEFAULT_PROFILE, "etsy shop");
    expect(p.projects).toHaveLength(8);
    expect(p.projects.some((x) => x.name === "Etsy shop")).toBe(false);
    expect(removeProject(DEFAULT_PROFILE, "not-there").projects).toHaveLength(9);
  });

  it("hardware add dedupes; remove is 1-based and validates", () => {
    const p = addHardware(DEFAULT_PROFILE, "32GB RAM");
    expect(p.hardware).toHaveLength(5);
    expect(addHardware(p, "32GB RAM")).toBe(p); // dupe → same reference, no write
    expect(removeHardware(p, 5).hardware).toHaveLength(4);
    expect(removeHardware(p, 0)).toBe(p);
    expect(removeHardware(p, 99)).toBe(p);
    expect(removeHardware(p, 1.5)).toBe(p);
  });

  it("formatProfile shows both lists and the edit syntax", () => {
    const msg = formatProfile(DEFAULT_PROFILE);
    expect(msg).toContain("ORBIT — personal AI assistant on Telegram");
    expect(msg).toContain("1. Windows laptop");
    expect(msg).toContain("/profile project <name> | <desc>");
    expect(msg).toContain("/profile reset");
  });
});

describe("projectMatch", () => {
  it("matches by name even when the description dilutes the tokens", () => {
    // "ORBIT v6 released" — name-only overlap must win over name+desc
    const m = projectMatch(item({ title: "ORBIT v6 released today" }), DEFAULT_PROFILE);
    expect(m.matched).toContain("ORBIT");
  });

  it("stems plurals/gerunds (tutor ↔ tutoring)", () => {
    const m = projectMatch(
      item({ title: "New tutoring features for the AI tutor" }),
      DEFAULT_PROFILE,
    );
    expect(m.matched).toContain("AI tutor");
    expect(tokens("tools tooling").has("tool")).toBe(true);
  });

  it("does not match unrelated items", () => {
    const m = projectMatch(item({ title: "10 productivity hacks for busy people" }), DEFAULT_PROFILE);
    expect(m.matched).toEqual([]);
    expect(m.score).toBeLessThan(0.5);
  });

  it("requires half the project tokens (threshold behaviour)", () => {
    // mentions "video" only → 1/3 of "video editing tool" → no match
    const m = projectMatch(item({ title: "video of a cat" }), DEFAULT_PROFILE);
    expect(m.matched).not.toContain("video editing tool");
  });
});

describe("hardwareFit", () => {
  const profile = DEFAULT_PROFILE;

  it("RAM requirement within 16GB → fits, with the stated number", () => {
    const v = hardwareFit(item({ title: "tool", excerpt: "requires 8GB RAM" }), profile);
    expect(v.fit).toBeGreaterThanOrEqual(0.9);
    expect(v.notes.join(" ")).toContain("8GB RAM");
    expect(v.notes.join(" ")).toContain("16GB");
  });

  it("RAM requirement above 16GB → mismatch note", () => {
    const v = hardwareFit(item({ title: "tool", excerpt: "needs 32GB RAM minimum" }), profile);
    expect(v.fit).toBeLessThan(0.2);
    expect(v.notes.join(" ")).toContain("above your 16GB");
  });

  it("VRAM requirement within 6GB → fits the RTX 4050", () => {
    const v = hardwareFit(item({ title: "tool", excerpt: "uses 4GB VRAM" }), profile);
    expect(v.fit).toBeGreaterThanOrEqual(0.9);
    expect(v.notes.join(" ")).toContain("4GB VRAM");
    expect(v.notes.join(" ")).toContain("6GB");
  });

  it("Mac-only → fails (no Mac in the setup)", () => {
    const v = hardwareFit(item({ title: "tool", excerpt: "macOS only" }), profile);
    expect(v.fit).toBeLessThan(0.2);
    expect(v.notes.join(" ")).toContain("Mac");
  });

  it("Linux-only → fits the Raspberry Pi 5", () => {
    const v = hardwareFit(item({ title: "tool", excerpt: "Linux only" }), profile);
    expect(v.fit).toBeGreaterThanOrEqual(0.85);
    expect(v.notes.join(" ")).toContain("Pi 5");
  });

  it("browser extension → fits the laptop", () => {
    const v = hardwareFit(item({ title: "Chrome extension for GitHub" }), profile);
    expect(v.fit).toBeGreaterThanOrEqual(0.85);
    expect(v.notes.join(" ")).toContain("browser");
  });

  it("no stated requirements → neutral fit, honest note", () => {
    const v = hardwareFit(item({ title: "a thing" }), profile);
    expect(v.fit).toBe(0.6);
    expect(v.notes).toEqual(["no stated requirements"]);
  });
});

describe("openness (tri-state honesty)", () => {
  it("license or 'open source' text → yes", () => {
    expect(openness(item({ title: "x", license: "MIT" })).openSource).toBe("yes");
    expect(openness(item({ title: "an open source tool" })).openSource).toBe("yes");
  });

  it("'proprietary' → no; nothing stated → unknown", () => {
    expect(openness(item({ title: "proprietary suite" })).openSource).toBe("no");
    expect(openness(item({ title: "a thing" })).openSource).toBe("unknown");
    expect(openness(item({ title: "a thing" })).free).toBe("unknown");
    expect(openness(item({ title: "a thing" })).score).toBe(0.5);
  });

  it("free signals vs pricing signals", () => {
    expect(openness(item({ title: "free local LLM runner" })).free).toBe("yes");
    expect(openness(item({ title: "tool", excerpt: "$9/month subscription" })).free).toBe("no");
  });

  it("NOASSERTION license is not treated as open source", () => {
    expect(openness(item({ title: "x", license: "NOASSERTION" })).openSource).toBe("unknown");
  });
});

describe("scoreItem", () => {
  const profile = DEFAULT_PROFILE;

  it("dimension weights sum to 1", () => {
    expect(WEIGHTS_SUM).toBeCloseTo(1);
  });

  it("applies the effective interest weight for the item's category", () => {
    const base = scoreItem(
      item({ title: "AI agent framework release", category: "ai-ml" }),
      profile,
      HW_WEIGHTS,
    );
    expect(base.dimensions.interest).toBe(0.95);
    const low = scoreItem(
      item({ title: "AI agent framework release", category: "general" }),
      profile,
      HW_WEIGHTS,
    );
    expect(low.dimensions.interest).toBe(0.35);
    expect(base.total).toBeGreaterThan(low.total);
  });

  it("missing/unknown category → 0.3, not a free pass", () => {
    const r = scoreItem(item({ title: "AI agent framework release" }), profile, HW_WEIGHTS);
    expect(r.dimensions.interest).toBe(0.3);
    const bogus = scoreItem(
      item({ title: "AI agent framework release", category: "not-a-category" }),
      profile,
      HW_WEIGHTS,
    );
    expect(bogus.dimensions.interest).toBe(0.3);
  });

  it("no project match → dropped, whatever the total", () => {
    const r = scoreItem(
      item({ title: "10 productivity hacks for busy people", category: "ai-ml" }),
      profile,
      HW_WEIGHTS,
    );
    expect(r.matchedProjects).toEqual([]);
    expect(r.drop).toBe(true);
  });

  it("a relevant, hardware-fitting item is kept", () => {
    const r = scoreItem(
      item({
        title: "AI tutor adds offline practice mode",
        excerpt: "open source release for Cambridge students",
        category: "education",
      }),
      profile,
      HW_WEIGHTS,
    );
    expect(r.matchedProjects).toContain("AI tutor");
    expect(r.drop).toBe(false);
    expect(r.total).toBeGreaterThanOrEqual(DROP_THRESHOLD);
  });

  it("stated 32GB requirement tanks the hardware dimension", () => {
    const fit = scoreItem(item({ title: "AI tutor", excerpt: "needs 32GB RAM" }), profile, HW_WEIGHTS);
    const ok = scoreItem(item({ title: "AI tutor", excerpt: "needs 8GB RAM" }), profile, HW_WEIGHTS);
    expect(fit.dimensions.hardware).toBeLessThan(ok.dimensions.hardware);
    expect(fit.hardwareNotes.join(" ")).toContain("above your 16GB");
  });

  it("why names the strongest driver", () => {
    const r = scoreItem(
      item({ title: "AI tutor adds flashcards", category: "education" }),
      profile,
      HW_WEIGHTS,
    );
    expect(r.why.length).toBeGreaterThan(0);
    expect(r.why === "worth a look" || r.why.includes("AI tutor") || r.why.includes("Education")).toBe(true);
  });
});

describe("recommendation composer (7 answers, no generics)", () => {
  const profile = DEFAULT_PROFILE;

  it("formatRecommendation answers all seven required questions", () => {
    const it7 = item({
      title: "AI tutor adds offline practice mode",
      excerpt: "open source, free for students",
      category: "education",
    });
    const r = scoreItem(it7, profile, HW_WEIGHTS);
    const msg = formatRecommendation(it7, r, "https://example.com/story");
    expect(msg).toContain("AI tutor adds offline practice mode"); // what
    expect(msg).toMatch(/^  why: .+/m); // why
    expect(msg).toMatch(/^  open source: (yes|no|unknown) · free: (yes|no|unknown)$/m); // oss + free
    expect(msg).toMatch(/^  hardware: .+/m); // hardware-fit
    expect(msg).toContain("project: AI tutor"); // which-project
    expect(msg).toContain("try now: https://example.com/story"); // try-now
  });

  it("drops generic items and keeps relevant ones", () => {
    const generic = item({ title: "10 productivity hacks for busy people", category: "ai-ml" });
    const relevant = item({
      title: "ORBIT v6 adds the research engine",
      excerpt: "personal assistant update",
      category: "ai-ml",
    });
    const { kept, dropped } = composeRecommendations(
      [generic, relevant],
      profile,
      HW_WEIGHTS,
      new Map([[relevant.title, "https://example.com/orbit"]]),
    );
    expect(dropped).toBe(1);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain("ORBIT v6 adds the research engine");
    expect(kept.join("\n")).not.toContain("productivity hacks");
  });

  it("nothing is kept when nothing fits (empty output, honest count)", () => {
    const { kept, dropped } = composeRecommendations(
      [item({ title: "celebrity gossip round-up" })],
      profile,
      HW_WEIGHTS,
    );
    expect(kept).toEqual([]);
    expect(dropped).toBe(1);
  });
});
