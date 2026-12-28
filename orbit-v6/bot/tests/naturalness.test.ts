// ORBIT 6.0 Stage 7 — natural interaction (P5, plan §7).
//
// Pins: the prompt contract (§Conversation V6 rules exist and are actually
// embedded in SYSTEM_PROMPT), the conversational post-processor (ID strip
// D9, banned opener/trailing-offer removal, heading flatten, robotic-line
// drop, untouched ordinary replies), and follow-up suppression (formulaic
// closing offers never pin the next pending question).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  CONVERSATION_RULES,
  CONVERSATION_RULES_TEXT,
  captureFollowUp,
  composeDeadlineReply,
  naturalizeReply,
} from "../src/naturalness";

const NOW = "2026-12-28T09:00:00.000Z";

// ---------------------------------------------------------------------------
// Prompt contract
// ---------------------------------------------------------------------------

describe("prompt contract (§Conversation V6 rules)", () => {
  const rules = CONVERSATION_RULES.join("\n");

  it("covers every P5 clause the plan requires", () => {
    expect(rules).toMatch(/already established/); // context-aware, no repeating known info
    expect(rules).toMatch(/No headings/); // restrained headings
    expect(rules).toMatch(/status-report/); // no robotic/status-report phrasing
    expect(rules).toMatch(/never invent\s+activities/); // no fabricated activities/feelings
    expect(rules).toMatch(/unnecessary follow-ups/); // no unnecessary follow-ups
    expect(rules).toMatch(/internal record IDs/); // D9 — never expose internal IDs
    expect(rules).toMatch(/humour/); // occasional humour per config
    expect(rules).toMatch(/list only when the content is genuinely list-shaped|short lists/);
  });

  it("every rule is a bullet and non-empty", () => {
    expect(CONVERSATION_RULES.length).toBeGreaterThanOrEqual(6);
    for (const r of CONVERSATION_RULES) {
      expect(r.startsWith("- ")).toBe(true);
      expect(r.length).toBeGreaterThan(20);
    }
    expect(CONVERSATION_RULES_TEXT).toBe(CONVERSATION_RULES.join("\n"));
  });

  it("SYSTEM_PROMPT actually embeds the rules block", () => {
    const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(src).toContain("${CONVERSATION_RULES_TEXT}");
    expect(src).toContain("Conversation (how every reply reads)");
  });

  it("rules do not contradict the hard store rules (no 'invent due dates' drift)", () => {
    expect(rules).not.toMatch(/invent a due_date|NEVER invent a due_date/);
  });
});

// ---------------------------------------------------------------------------
// Post-processor
// ---------------------------------------------------------------------------

describe("naturalizeReply (conversational post-process, D9)", () => {
  it("strips internal IDs — bare and wrapped", () => {
    expect(naturalizeReply("Top priority is submit form (orbit-commitment-0001)")).toBe(
      "Top priority is submit form",
    );
    expect(naturalizeReply("I updated orbit-schedule-0007 for you")).toBe(
      "I updated for you",
    );
  });

  it("removes a banned leading opener and re-capitalizes", () => {
    expect(naturalizeReply("Certainly! I've saved it.")).toBe("I've saved it.");
    expect(naturalizeReply("Sure thing, saved it.")).toBe("Saved it.");
    expect(naturalizeReply("Happy to help — done.")).toBe("Done.");
  });

  it("removes only a TRAILING formulaic offer, not a mid-reply one", () => {
    expect(naturalizeReply("Saved it. Anything else you need?")).toBe("Saved it.");
    expect(naturalizeReply("Done. How may I assist you further?")).toBe("Done.");
    // mid-reply mention stays (cutting mid-paragraph is worse)
    const mid = "Two things. First, done. Then: let me know if you need anything else later.";
    expect(naturalizeReply(mid)).toContain("let me know if you need anything else later");
  });

  it("flattens markdown headings Telegram would render literally", () => {
    expect(naturalizeReply("## Priority\nDo the thing")).toBe("Priority\nDo the thing");
    expect(naturalizeReply("# Status\nAll good")).toBe("Status\nAll good");
  });

  it("drops known robotic context lines, keeps legitimate schedule lists", () => {
    const echo = ["Mode: normal", "Schedule: (nothing scheduled)", "Your class is at 9."].join("\n");
    expect(naturalizeReply(echo)).toBe("Your class is at 9.");
    const cronHeader = "ORBIT briefing — 2026-12-28\n\nShip the thing.";
    expect(naturalizeReply(cronHeader)).toBe("Ship the thing.");
    // a schedule list the user asked for is NOT a robotic echo
    const legit = "Schedule:\n- 09:00 Class";
    expect(naturalizeReply(legit)).toBe(legit);
  });

  it("still applies markdown polish (**bold**, `code`)", () => {
    expect(naturalizeReply("**done** and `ok`")).toBe("done and ok");
  });

  it("leaves an ordinary reply byte-identical", () => {
    const plain = "Your exam is on the 20th — I've noted it.";
    expect(naturalizeReply(plain)).toBe(plain);
    expect(naturalizeReply("Why?")).toBe("Why?");
  });

  it("never throws on empty/garbage input", () => {
    expect(naturalizeReply("")).toBe("");
    expect(naturalizeReply("   ")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// Follow-up suppression
// ---------------------------------------------------------------------------

describe("captureFollowUp (follow-up suppression)", () => {
  it("a formulaic closing offer never becomes the pending question", () => {
    expect(captureFollowUp("Saved it. Anything else you need?", NOW)).toBeNull();
    expect(captureFollowUp("Done — is there anything else?", NOW)).toBeNull();
    expect(captureFollowUp("Set. How may I assist you further?", NOW)).toBeNull();
    expect(captureFollowUp("Done. Anything else?", NOW)).toBeNull();
  });

  it("a genuine question still captures", () => {
    const p = captureFollowUp("What time works for you — 3pm or 5pm?", NOW);
    expect(p).not.toBeNull();
    expect(p!.kind).toBe("open");
    expect(p!.question).toContain("3pm or 5pm");
  });

  it("an offer that needs a decision still captures", () => {
    expect(captureFollowUp("Done. Want me to set a reminder for it?", NOW)).not.toBeNull();
  });

  it("non-question replies never capture", () => {
    expect(captureFollowUp("Saved it.", NOW)).toBeNull();
    expect(captureFollowUp("", NOW)).toBeNull();
  });

  it("respects the original capture rules (over-long replies)", () => {
    const long = `${"Filler sentence. ".repeat(40)}And now a question?`;
    expect(captureFollowUp(long, NOW)).toBeNull();
  });

  it("suppresses AFTER naturalize strips the offer (belt and braces)", () => {
    const raw = "Locked in. Anything else you want me to do?";
    const natural = naturalizeReply(raw);
    expect(natural).toBe("Locked in.");
    expect(captureFollowUp(natural, NOW)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Turn-deadline fallback (hotfix 2026-12-28: waitUntil ~30s cancellation)
// ---------------------------------------------------------------------------

describe("composeDeadlineReply (turn-budget fallback)", () => {
  it("reports only reads as 'no changes' — never claims work that didn't run", () => {
    const r = composeDeadlineReply([
      { name: "search_records", ok: true },
      { name: "list_records", ok: true },
      { name: "search_schedules", ok: true },
    ]);
    expect(r).toMatch(/before making any changes/);
    expect(r).toMatch(/Send it again/);
    expect(r).not.toMatch(/Done/);
  });

  it("names completed mutations in plain language (no tool names, no IDs)", () => {
    const r = composeDeadlineReply([
      { name: "search_schedules", ok: true },
      { name: "update_record", ok: true },
      { name: "update_schedule", ok: true },
    ]);
    expect(r).toMatch(/^Done — /);
    expect(r).toContain("updated that record");
    expect(r).toContain("updated your schedule");
    expect(r).not.toMatch(/update_record|orbit-/);
  });

  it("dedupes repeated mutation phrases", () => {
    const r = composeDeadlineReply([
      { name: "save_record", ok: true },
      { name: "save_record", ok: true },
      { name: "save_record", ok: true },
    ]);
    expect(r.match(/saved your note/g)).toHaveLength(1);
  });

  it("partial failure says 'mostly' and asks to send again", () => {
    const r = composeDeadlineReply([
      { name: "update_schedule", ok: true },
      { name: "update_record", ok: false },
    ]);
    expect(r).toMatch(/^Mostly done/);
    expect(r).toMatch(/pick up the rest/);
  });

  it("all-mutation-failure never claims done", () => {
    const r = composeDeadlineReply([{ name: "update_record", ok: false }]);
    expect(r).not.toMatch(/Done/);
    expect(r).toMatch(/retry/);
  });

  it("an empty op list still answers honestly", () => {
    expect(composeDeadlineReply([])).toMatch(/ran out of processing time/);
  });

  it("the fallback survives naturalizeReply untouched (no stripping surprises)", () => {
    for (const ops of [
      [],
      [{ name: "update_schedule", ok: true }],
      [{ name: "save_record", ok: true }, { name: "delete_record", ok: false }],
    ]) {
      const r = composeDeadlineReply(ops);
      expect(naturalizeReply(r)).toBe(r);
      expect(captureFollowUp(r, NOW)).toBeNull(); // no question → no pending state
    }
  });
});

describe("turn-budget wiring (source contract)", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

  it("CHAT_TURN_BUDGET_MS is under the ~30s waitUntil cancellation cap", () => {
    const m = src.match(/const CHAT_TURN_BUDGET_MS = ([\d_]+)/);
    expect(m, "CHAT_TURN_BUDGET_MS not found").toBeTruthy();
    const ms = Number(m![1].replace(/_/g, ""));
    expect(ms).toBeGreaterThan(15_000); // enough for at least one slow round
    expect(ms).toBeLessThan(30_000); // must fit inside the cancellation cap
  });

  it("the chat loop passes the deadline into callLLM and handles TURN_DEADLINE", () => {
    expect(src).toContain("callLLM(env, messages, TOOLS, CHAT_MAX_TOKENS, deadlineAt)");
    expect(src).toContain('e.message === "TURN_DEADLINE"');
    expect(src).toContain("composeDeadlineReply(toolOps)");
  });

  it("translates a deadline-window abort (TimeoutError/AbortError) too", () => {
    // res.json()/res.text() body reads sit outside the fetch try/catch, so
    // the abort can surface as a plain TimeoutError — must still be honest.
    expect(src).toMatch(/e\.name === "TimeoutError"[\s\S]{0,80}Date\.now\(\) >= deadlineAt/);
  });

  it("the reply is sent BEFORE persistence (send-first, cancellation-safe)", () => {
    const send = src.indexOf("await sendText(env, chatId, safeReply)");
    const save = src.indexOf("await saveDialogue(env.DB, chatId, nextDlg)");
    const push = src.indexOf('await pushMessage(env.DB, chatId, "assistant", safeReply)');
    expect(send).toBeGreaterThan(-1);
    expect(save).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(-1);
    // Command paths (3635-3637) also persist — assert on the LAST
    // occurrences, which are the conversational tail's three statements.
    expect(src.lastIndexOf("await sendText(env, chatId, safeReply)")).toBeLessThan(
      src.lastIndexOf("await saveDialogue(env.DB, chatId, nextDlg)"),
    );
    expect(src.lastIndexOf("await saveDialogue(env.DB, chatId, nextDlg)")).toBeLessThan(
      src.lastIndexOf('await pushMessage(env.DB, chatId, "assistant", safeReply)'),
    );
  });

  it("cron callers are unaffected (no deadline argument)", () => {
    // Only the chat loop may pass deadlineAt; cron paths keep the old shape.
    expect(src.match(/callLLM\(env,/g)!.length).toBeGreaterThanOrEqual(2);
    expect(src).not.toContain("callLLM(env, messages, TOOLS, CRON_MAX_TOKENS, deadlineAt)");
  });
});
