// ORBIT 5.0 Phase 1 — personality system tests.

import { describe, it, expect } from "vitest";
import {
  DEFAULT_PERSONALITY,
  HUMOUR_LEVELS,
  WIT_REGISTERS,
  applyPersonalityPatch,
  buildPersonaBlock,
  classifyContext,
  describePersonality,
  effectiveHumour,
  effectiveSarcasm,
  hashString,
  normalizeStoredPersonality,
  parsePersonalityPatch,
  registerForDay,
} from "../src/personality";

describe("classifyContext", () => {
  it("estop forces emergency regardless of wording", () => {
    expect(classifyContext({ text: "hello there", estop: true })).toBe("emergency");
    expect(classifyContext({ text: "", estop: true })).toBe("emergency");
  });

  it("crisis wording is an emergency", () => {
    expect(classifyContext({ text: "EMERGENCY call mom now" })).toBe("emergency");
    expect(classifyContext({ text: "the house is on fire" })).toBe("emergency");
    expect(classifyContext({ text: "stop everything right now" })).toBe("emergency");
  });

  it("work wording is focused", () => {
    expect(classifyContext({ text: "plan my day" })).toBe("focused");
    expect(classifyContext({ text: "physics assignment due tomorrow" })).toBe("focused");
    expect(classifyContext({ text: "remind me to revise" })).toBe("focused");
    expect(classifyContext({ text: "deploy the bot" })).toBe("focused");
  });

  it("greetings and chat are casual", () => {
    expect(classifyContext({ text: "hey" })).toBe("casual");
    expect(classifyContext({ text: "tell me something interesting" })).toBe("casual");
    expect(classifyContext({ text: "" })).toBe("casual");
  });

  it("'fire' as a word inside another word is not an emergency", () => {
    expect(classifyContext({ text: "the firewall update finished" })).toBe("casual");
  });

  // ORBIT 5.1 Phase 3: project and technical contexts (spec calibration
  // table) — checked after focused so work wording keeps its class.
  it("project wording classifies as project", () => {
    expect(classifyContext({ text: "status of the Orbit project?" })).toBe("project");
    expect(classifyContext({ text: "milestone 2 is done" })).toBe("project");
    expect(classifyContext({ text: "how is the client phase 1 going" })).toBe("project");
  });

  it("code-shaped wording classifies as technical", () => {
    expect(classifyContext({ text: "why does this regex fail" })).toBe("technical");
    expect(classifyContext({ text: "there is a bug in the parser" })).toBe("technical");
    expect(classifyContext({ text: "write a sql query for this" })).toBe("technical");
  });

  it("work keywords still win over project/technical", () => {
    expect(classifyContext({ text: "plan the project milestones" })).toBe("focused");
    expect(classifyContext({ text: "fix the bug in the parser" })).toBe("focused");
  });

  it("generic words do not hijack casual chat", () => {
    expect(classifyContext({ text: "the update finished, all good" })).toBe("casual");
    expect(classifyContext({ text: "tell me something interesting" })).toBe("casual");
  });
});

describe("effectiveHumour / effectiveSarcasm", () => {
  const high = { ...DEFAULT_PERSONALITY, humour: "high" as const, sarcasm: "regular" as const };

  it("casual keeps the configured level", () => {
    expect(effectiveHumour(high, "casual")).toBe("high");
    expect(effectiveSarcasm(high, "casual")).toBe("regular");
  });

  it("focused caps humour at low and sarcasm at light", () => {
    expect(effectiveHumour(high, "focused")).toBe("low");
    expect(effectiveSarcasm(high, "focused")).toBe("light");
  });

  it("emergency is humour-free and sarcasm-free whatever the config", () => {
    expect(effectiveHumour(high, "emergency")).toBe("off");
    expect(effectiveSarcasm(high, "emergency")).toBe("off");
  });

  it("an off config stays off in every context", () => {
    const off = { ...DEFAULT_PERSONALITY, humour: "off" as const, sarcasm: "off" as const };
    expect(effectiveHumour(off, "casual")).toBe("off");
    expect(effectiveHumour(off, "focused")).toBe("off");
    expect(effectiveHumour(off, "emergency")).toBe("off");
  });

  it("low config is not raised by a casual context", () => {
    const low = { ...DEFAULT_PERSONALITY, humour: "low" as const };
    expect(effectiveHumour(low, "casual")).toBe("low");
  });

  // ORBIT 5.1 Phase 3 calibration table: casual=high(config), project=medium,
  // technical=low, task(focused)=low, emergency=none.
  it("project caps humour at medium, technical at low", () => {
    expect(effectiveHumour(high, "project")).toBe("medium");
    expect(effectiveHumour(high, "technical")).toBe("low");
    expect(effectiveSarcasm(high, "project")).toBe("light");
    expect(effectiveSarcasm(high, "technical")).toBe("light");
  });

  it("the caps only ever clamp down, never up", () => {
    const low = { ...DEFAULT_PERSONALITY, humour: "low" as const };
    expect(effectiveHumour(low, "project")).toBe("low");
    const off = { ...DEFAULT_PERSONALITY, humour: "off" as const };
    expect(effectiveHumour(off, "project")).toBe("off");
    expect(effectiveHumour(off, "technical")).toBe("off");
  });
});

describe("registerForDay", () => {
  it("is deterministic for the same day", () => {
    expect(registerForDay("2026-12-09")).toBe(registerForDay("2026-12-09"));
  });

  it("stays within the register list", () => {
    for (let d = 1; d <= 31; d++) {
      const key = `2026-12-${String(d).padStart(2, "0")}`;
      expect(WIT_REGISTERS).toContain(registerForDay(key) as (typeof WIT_REGISTERS)[number]);
    }
  });

  it("rotates across days (not one permanent register)", () => {
    const days = new Set<string>();
    for (let d = 1; d <= 31; d++) days.add(registerForDay(`2026-12-${String(d).padStart(2, "0")}`));
    expect(days.size).toBeGreaterThan(1);
  });

  it("hashString is stable and spread", () => {
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
  });
});

describe("parsePersonalityPatch", () => {
  it("parses key=value pairs", () => {
    const r = parsePersonalityPatch("humour=low verbosity=concise");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch).toEqual({ humour: "low", verbosity: "concise" });
  });

  it("accepts comma separators and is case-insensitive", () => {
    const r = parsePersonalityPatch("Humour=OFF, emoji=Sparse");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch).toEqual({ humour: "off", emoji: "sparse" });
  });

  it("rejects unknown fields with the valid list", () => {
    const r = parsePersonalityPatch("volume=11");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("unknown setting");
  });

  it("rejects invalid values with the allowed list", () => {
    const r = parsePersonalityPatch("humour=extreme");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("off | low | medium | high");
  });

  it("rejects non key=value tokens", () => {
    const r = parsePersonalityPatch("funny");
    expect(r.ok).toBe(false);
  });

  it("rejects empty input", () => {
    expect(parsePersonalityPatch("").ok).toBe(false);
    expect(parsePersonalityPatch("   ").ok).toBe(false);
  });

  it("does not half-apply when one field is bad", () => {
    const r = parsePersonalityPatch("humour=low nonsense=1");
    expect(r.ok).toBe(false);
  });
});

describe("normalizeStoredPersonality", () => {
  it("keeps valid stored values", () => {
    const out = normalizeStoredPersonality({ humour: "low", emoji: "sparse" });
    expect(out.humour).toBe("low");
    expect(out.emoji).toBe("sparse");
    expect(out.verbosity).toBe(DEFAULT_PERSONALITY.verbosity);
  });

  it("drops invalid values to defaults (never throws)", () => {
    expect(normalizeStoredPersonality({ humour: "extreme" }).humour).toBe(DEFAULT_PERSONALITY.humour);
    expect(normalizeStoredPersonality({ humour: 42 }).humour).toBe(DEFAULT_PERSONALITY.humour);
    expect(normalizeStoredPersonality(null).humour).toBe(DEFAULT_PERSONALITY.humour);
    expect(normalizeStoredPersonality("hi").humour).toBe(DEFAULT_PERSONALITY.humour);
    expect(normalizeStoredPersonality([1, 2]).humour).toBe(DEFAULT_PERSONALITY.humour);
  });

  it("unknown extra keys are ignored", () => {
    const out = normalizeStoredPersonality({ humour: "low", future_field: "x" });
    expect(out).toEqual({ ...DEFAULT_PERSONALITY, humour: "low" });
  });
});

describe("applyPersonalityPatch", () => {
  it("merges over an existing config", () => {
    const next = applyPersonalityPatch(DEFAULT_PERSONALITY, { formality: "formal" });
    expect(next.formality).toBe("formal");
    expect(next.humour).toBe(DEFAULT_PERSONALITY.humour);
  });

  it("result is always a complete valid config", () => {
    const next = applyPersonalityPatch(DEFAULT_PERSONALITY, { humour: "off" });
    expect(Object.keys(next).sort()).toEqual(["emoji", "formality", "humour", "sarcasm", "verbosity"]);
  });
});

describe("buildPersonaBlock", () => {
  const day = "2026-12-09";

  it("never allows humour in an emergency, whatever the config", () => {
    const block = buildPersonaBlock({ ...DEFAULT_PERSONALITY, humour: "high" }, "emergency", day);
    expect(block).toContain("humour: off");
    expect(block).toContain("EMERGENCY");
  });

  it("caps humour at low when focused", () => {
    const block = buildPersonaBlock({ ...DEFAULT_PERSONALITY, humour: "high" }, "focused", day);
    expect(block).toContain("humour: low");
    expect(block).toContain("Context: focused work");
  });

  it("keeps high humour when casual", () => {
    const block = buildPersonaBlock({ ...DEFAULT_PERSONALITY, humour: "high" }, "casual", day);
    expect(block).toContain("humour: high");
  });

  it("carries the anti-repetition and no-filler rules", () => {
    const block = buildPersonaBlock(DEFAULT_PERSONALITY, "casual", day);
    expect(block).toContain("Never repeat a joke");
    expect(block).toContain("How may I assist you further?");
    expect(block).toContain("No forced references");
    expect(block).toContain("no filler");
  });

  it("subordinates personality to facts and tool results", () => {
    const block = buildPersonaBlock(DEFAULT_PERSONALITY, "casual", day);
    expect(block).toContain("never WHAT is true");
    expect(block).toContain("NEVER invents actions, results, dates");
    expect(block).toContain("only tool results are evidence");
  });

  it("requires the complex-task structure", () => {
    const block = buildPersonaBlock(DEFAULT_PERSONALITY, "casual", day);
    expect(block).toContain("what you understood");
    expect(block).toContain("what you verified");
    expect(block).toContain("next steps");
  });

  it("keeps errors plain regardless of config", () => {
    const block = buildPersonaBlock({ ...DEFAULT_PERSONALITY, humour: "high" }, "casual", day);
    expect(block).toContain("Errors, failures and emergencies stay plain");
  });

  it("mentions the day's register", () => {
    const block = buildPersonaBlock(DEFAULT_PERSONALITY, "casual", day);
    expect(block).toContain(`Register for ${day}: ${registerForDay(day)}`);
  });

  it("reflects every configured field", () => {
    const cfg = {
      humour: "medium" as const,
      verbosity: "concise" as const,
      formality: "formal" as const,
      emoji: "sparse" as const,
      sarcasm: "off" as const,
    };
    const block = buildPersonaBlock(cfg, "casual", day);
    expect(block).toContain("humour: medium");
    expect(block).toContain("verbosity: concise");
    expect(block).toContain("formality: formal");
    expect(block).toContain("emoji: at most one per reply");
    expect(block).toContain("sarcasm: none");
  });

  it("emergency block contains no high-humour line", () => {
    const block = buildPersonaBlock({ ...DEFAULT_PERSONALITY, humour: "high" }, "emergency", day);
    expect(block).not.toContain("humour: high");
    expect(block).not.toContain("humour: medium");
  });

  // ORBIT 5.1 Phase 2/3: naturalness, repair and calibration guidance.
  it("carries the robotic-phrase bans and continuity rules", () => {
    const block = buildPersonaBlock(DEFAULT_PERSONALITY, "casual", day);
    expect(block).toContain("Certainly!");
    expect(block).toContain("Anything else");
    expect(block).toContain("mid-conversation greetings");
    expect(block).toContain("successfully");
    expect(block).toContain("Plain text for Telegram");
  });

  it("carries conversational repair and the no-action rule", () => {
    const block = buildPersonaBlock(DEFAULT_PERSONALITY, "casual", day);
    expect(block).toContain("never defend the mistake");
    expect(block).toContain("Never ask again for information");
    expect(block).toContain("A reaction can just be a reaction");
  });

  it("describes the project and technical contexts", () => {
    expect(buildPersonaBlock(DEFAULT_PERSONALITY, "project", day)).toContain("Context: project update");
    expect(buildPersonaBlock(DEFAULT_PERSONALITY, "technical", day)).toContain("Context: technical question");
  });
});

describe("describePersonality", () => {
  it("lists all five fields", () => {
    const out = describePersonality(DEFAULT_PERSONALITY);
    for (const f of ["humour", "verbosity", "formality", "emoji", "sarcasm"]) expect(out).toContain(f);
  });

  it("shows effective values when a context is given", () => {
    const out = describePersonality(DEFAULT_PERSONALITY, "emergency");
    expect(out).toContain("effective now: off");
  });
});

describe("defaults", () => {
  it("humour starts high per the Phase 1 decision", () => {
    expect(DEFAULT_PERSONALITY.humour).toBe("high");
  });

  it("every default is a legal level", () => {
    expect(HUMOUR_LEVELS).toContain(DEFAULT_PERSONALITY.humour);
    expect(DEFAULT_PERSONALITY.emoji).toBe("off"); // v4 plain-text replies preserved
  });
});
