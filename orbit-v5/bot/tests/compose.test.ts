// ORBIT 5.1 Phase 2 — response composition tests: markdown polish
// (diagnosis §4: raw **bold** leaked to Telegram) and the social fast-path
// (diagnosis §8: "thanks" burned a full LLM call).

import { describe, it, expect } from "vitest";
import {
  classifySocial,
  isEmptyReply,
  partOfDay,
  polishReply,
  socialReply,
} from "../src/compose";
import { DEFAULT_PERSONALITY, type PersonalityConfig } from "../src/personality";

const WITTY: PersonalityConfig = { ...DEFAULT_PERSONALITY, humour: "high" };
const PLAIN: PersonalityConfig = { ...DEFAULT_PERSONALITY, humour: "off" };
const DAY = "2026-12-15";

describe("polishReply", () => {
  it("strips bold, code and strike markers Telegram shows literally", () => {
    expect(polishReply("**finish my Physics paper** at **19:00 IST**")).toBe(
      "finish my Physics paper at 19:00 IST",
    );
    expect(polishReply("run `npm test` first")).toBe("run npm test first");
    expect(polishReply("~~cancelled~~ done")).toBe("cancelled done");
    expect(polishReply("__important__")).toBe("important");
  });

  it("rewrites markdown links to plain text with the URL", () => {
    expect(polishReply("see [the docs](https://example.com/a)")).toBe(
      "see the docs (https://example.com/a)",
    );
  });

  it("leaves single asterisks and underscores alone (genuine content)", () => {
    expect(polishReply("2 * 3 = 6 and snake_case_name")).toBe("2 * 3 = 6 and snake_case_name");
  });

  it("collapses excessive blank lines and trims", () => {
    expect(polishReply("  line\n\n\n\n\nline  ")).toBe("line\n\nline");
  });

  it("is idempotent (safe to call twice)", () => {
    const once = polishReply("**a** and `b`");
    expect(polishReply(once)).toBe(once);
  });

  it("handles empty/undefined without throwing", () => {
    expect(polishReply("")).toBe("");
    expect(polishReply(undefined as unknown as string)).toBe("");
  });

  it("isEmptyReply detects markup-only noise", () => {
    expect(isEmptyReply("** **")).toBe(true);
    expect(isEmptyReply("real text")).toBe(false);
  });
});

describe("classifySocial", () => {
  it("recognises purely phatic messages", () => {
    expect(classifySocial("thanks")).toBe("thanks");
    expect(classifySocial("Thank you!")).toBe("thanks");
    expect(classifySocial("good morning")).toBe("greeting");
    expect(classifySocial("hey")).toBe("greeting");
    expect(classifySocial("bye")).toBe("bye");
    expect(classifySocial("ok")).toBe("ack");
    expect(classifySocial("lol")).toBe("reaction");
    // 5.1 health fix: presence checks answered without an LLM call.
    expect(classifySocial("you there?")).toBe("presence");
    expect(classifySocial("Hey orbit you there?")).toBe("presence");
    expect(classifySocial("are you there")).toBe("presence");
    expect(classifySocial("still there?")).toBe("presence");
  });

  it("never hijacks a message with real content", () => {
    expect(classifySocial("thanks, and remind me to call mom")).toBeNull();
    expect(classifySocial("ok what about friday")).toBeNull();
    expect(classifySocial("thanks for the reminder — set it for 7pm")).toBeNull();
    expect(classifySocial("are you there in the morning?")).toBeNull();
    expect(classifySocial("you there? also remind me to eat")).toBeNull();
    expect(classifySocial("")).toBeNull();
    expect(classifySocial("x".repeat(200))).toBeNull();
  });
});

describe("socialReply", () => {
  it("gives a plain bank line when humour is off", () => {
    expect(socialReply("thanks", PLAIN, DAY)).toBe("You're welcome.");
  });

  it("gives a witty bank line when humour is high", () => {
    const line = socialReply("thanks", WITTY, DAY);
    expect(line.length).toBeGreaterThan(10);
    expect(line).not.toBe("You're welcome.");
  });

  it("rotates by day — not the same line every time", () => {
    const days = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"];
    const lines = new Set(days.map((d) => socialReply("thanks", WITTY, d)));
    expect(lines.size).toBeGreaterThan(1);
  });

  it("is deterministic for the same day (stable within a day)", () => {
    expect(socialReply("greeting", WITTY, DAY)).toBe(socialReply("greeting", WITTY, DAY));
  });

  it("prefixes greetings with the real part of day (no Morning at night)", () => {
    expect(socialReply("greeting", WITTY, DAY, 8)).toMatch(/^Morning/i);
    expect(socialReply("greeting", WITTY, DAY, 19)).toMatch(/^(Evening|Hey)/i);
    expect(socialReply("greeting", WITTY, DAY, 2)).toMatch(/^(Up late|Hey)/i);
  });

  it("never contains claims about facts, dates or observations", () => {
    for (const kind of ["thanks", "greeting", "bye", "ack", "reaction", "presence"] as const) {
      const line = socialReply(kind, WITTY, DAY, 9);
      expect(line).not.toMatch(/\b(reminder|schedule|meeting|deploy|today at|tomorrow)\b/i);
      expect(line).not.toContain("**");
      expect(line).not.toContain("`");
    }
  });

  it("answers presence checks in both registers", () => {
    expect(socialReply("presence", PLAIN, DAY)).toBe("Still here.");
    expect(socialReply("presence", WITTY, DAY)).not.toBe("Still here.");
  });
});

describe("partOfDay", () => {
  it("maps IST hours to parts of day", () => {
    expect(partOfDay(0)).toBe("night");
    expect(partOfDay(8)).toBe("morning");
    expect(partOfDay(13)).toBe("afternoon");
    expect(partOfDay(19)).toBe("evening");
    expect(partOfDay(23)).toBe("night");
  });
});
