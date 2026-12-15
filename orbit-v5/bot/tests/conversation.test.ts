// ORBIT 5.1 Phase 1 — dialogue state, follow-up interpretation and the
// scripted multi-turn conversation (spec Phase 6: test whole sequences,
// not isolated messages).

import { describe, it, expect } from "vitest";
import {
  MAX_ASKS,
  MAX_TOOL_OPS,
  PENDING_TTL_MS,
  captureOpenQuestion,
  clearPending,
  consumeProactiveRef,
  emptyDialogue,
  evaluateAnswer,
  groundingNote,
  isPendingLive,
  normalizeDialogue,
  parseClarifyQuestion,
  recordToolOp,
  setPending,
  setProactiveRef,
  type DialogueState,
  type PendingReminder,
} from "../src/conversation";
import { parseWhen } from "../src/reminders";

// Fixed clock: Tuesday 2026-12-15 10:30 IST (Friday of that week = 2026-12-18).
const NOW = new Date("2026-12-15T05:00:00.000Z"); // 10:30 IST
const NOW_MS = NOW.getTime();
const NOW_ISO = NOW.toISOString();

function remPending(over: Partial<PendingReminder> = {}): PendingReminder {
  return {
    kind: "reminder_time",
    title: "call my friend",
    question: "When should it fire?",
    whenPartial: "",
    askCount: 0,
    createdAt: NOW_ISO,
    ...over,
  };
}

function stateWith(pending: PendingReminder | undefined, extra: Partial<DialogueState> = {}): DialogueState {
  const s = emptyDialogue(NOW_ISO);
  if (pending) s.pending = pending;
  return { ...s, ...extra };
}

describe("normalizeDialogue", () => {
  it("degrades corrupt input to an empty state (never throws)", () => {
    for (const bad of [null, "hi", 42, [1, 2], undefined]) {
      const s = normalizeDialogue(bad, NOW_MS);
      expect(s.pending).toBeUndefined();
      expect(s.updatedAt).toBe(NOW_ISO);
    }
  });

  it("drops an expired pending (short-term context must not persist)", () => {
    const old = new Date(NOW_MS - PENDING_TTL_MS - 1000).toISOString();
    const s = normalizeDialogue({ pending: remPending({ createdAt: old }), updatedAt: old }, NOW_MS);
    expect(s.pending).toBeUndefined();
  });

  it("keeps a live pending and sanitises its fields", () => {
    const s = normalizeDialogue(
      { pending: remPending({ title: "x".repeat(500), whenPartial: "y".repeat(500) }), updatedAt: NOW_ISO },
      NOW_MS,
    );
    expect(s.pending?.kind).toBe("reminder_time");
    expect((s.pending as PendingReminder).title.length).toBe(200);
    expect((s.pending as PendingReminder).whenPartial.length).toBeLessThanOrEqual(120);
  });

  it("expires an old lastProactive ref and caps lastTools", () => {
    const stale = new Date(NOW_MS - 5 * 3600_000).toISOString();
    const many = Array.from({ length: 6 }, (_, i) => ({ name: `t${i}`, ok: true, at: NOW_ISO }));
    const s = normalizeDialogue({ lastProactive: { category: "casual", trigger: "x", at: stale }, lastTools: many }, NOW_MS);
    expect(s.lastProactive).toBeUndefined();
    expect(s.lastTools?.length).toBe(MAX_TOOL_OPS);
  });
});

describe("pending lifecycle", () => {
  it("isPendingLive honours the 30-minute TTL", () => {
    expect(isPendingLive(remPending(), NOW_MS)).toBe(true);
    expect(isPendingLive(remPending({ createdAt: new Date(NOW_MS - PENDING_TTL_MS - 1).toISOString() }), NOW_MS)).toBe(false);
  });

  it("setPending replaces rather than stacks", () => {
    let s = stateWith(remPending({ title: "one" }));
    s = setPending(s, remPending({ title: "two" }), "reminder: two", NOW_ISO);
    s = setPending(s, remPending({ title: "three" }), "reminder: three", NOW_ISO);
    expect((s.pending as PendingReminder).title).toBe("three");
    expect(Object.keys(s).filter((k) => k === "pending")).toHaveLength(1);
  });

  it("clearPending removes pending and topic but keeps other state", () => {
    const s = clearPending(stateWith(remPending(), { lastTools: [{ name: "save_record", ok: true, at: NOW_ISO }] }), NOW_ISO);
    expect(s.pending).toBeUndefined();
    expect(s.topic).toBeUndefined();
    expect(s.lastTools).toHaveLength(1);
  });

  it("recordToolOp keeps newest first, capped", () => {
    let s = emptyDialogue(NOW_ISO);
    for (const n of ["a", "b", "c", "d"]) s = recordToolOp(s, n, true, NOW_ISO);
    expect(s.lastTools?.map((t) => t.name)).toEqual(["d", "c", "b"]);
  });

  it("consumeProactiveRef is one-shot", () => {
    let s = setProactiveRef(emptyDialogue(NOW_ISO), { category: "casual", trigger: "topic", at: NOW_ISO }, NOW_ISO);
    expect(s.lastProactive).toBeDefined();
    s = consumeProactiveRef(s, NOW_ISO);
    expect(s.lastProactive).toBeUndefined();
  });
});

describe("evaluateAnswer — no pending / dismiss / pivot", () => {
  it("returns a bare llm action when nothing is pending", () => {
    expect(evaluateAnswer(emptyDialogue(NOW_ISO), "tomorrow at seven", NOW)).toEqual({ action: "llm", note: "" });
  });

  it("treats an expired pending as no pending", () => {
    const s = stateWith(remPending({ createdAt: new Date(NOW_MS - PENDING_TTL_MS - 1).toISOString() }));
    expect(evaluateAnswer(s, "tomorrow at seven", NOW)).toEqual({ action: "llm", note: "" });
  });

  it("dismisses explicit abandonment", () => {
    for (const t of ["never mind", "cancel that", "forget it", "drop it", "nope."]) {
      const r = evaluateAnswer(stateWith(remPending()), t, NOW);
      expect(r.action).toBe("dismiss");
    }
  });

  it("does NOT dismiss on a bare no (ambiguous — the model decides)", () => {
    const r = evaluateAnswer(stateWith(remPending()), "no", NOW);
    expect(r.action).toBe("llm");
    if (r.action === "llm") expect(r.note).toContain("call my friend");
  });

  it("a fresh reminder request supersedes the pending one silently", () => {
    const r = evaluateAnswer(stateWith(remPending()), "remind me to water plants at 5", NOW);
    expect(r.action).toBe("llm");
    if (r.action === "llm") expect(r.dropPending).toBe(true);
  });
});

describe("evaluateAnswer — reminder_time resolution", () => {
  it("resumes on a complete time answer (the spec's 1.1 example)", () => {
    const r = evaluateAnswer(stateWith(remPending()), "Tomorrow at 7pm", NOW);
    expect(r).toEqual({ action: "resume", title: "call my friend", when: "Tomorrow at 7pm" });
  });

  it("asks the parser's question on a bare hour and stores the partial", () => {
    const r = evaluateAnswer(stateWith(remPending()), "seven", NOW);
    expect(r.action).toBe("ask");
    if (r.action === "ask") {
      expect(r.question).toContain("AM or PM");
      expect(r.whenPartial).toBe("7");
      expect(r.askCount).toBe(1);
    }
  });

  it("accumulates fragments: friday → seven → evening", () => {
    let s = stateWith(remPending());
    const t2 = evaluateAnswer(s, "friday", NOW);
    expect(t2.action).toBe("ask");
    if (t2.action !== "ask") throw new Error("expected ask");
    s = setPending(s, { ...remPending(), whenPartial: t2.whenPartial, askCount: t2.askCount, question: t2.question }, "r", NOW_ISO);

    const t3 = evaluateAnswer(s, "seven", NOW);
    expect(t3.action).toBe("ask");
    if (t3.action !== "ask") throw new Error("expected ask");
    expect(t3.question).toContain("AM or PM");
    s = setPending(s, { ...remPending(), whenPartial: t3.whenPartial, askCount: t3.askCount, question: t3.question }, "r", NOW_ISO);

    const t4 = evaluateAnswer(s, "evening", NOW);
    expect(t4).toEqual({ action: "resume", title: "call my friend", when: "friday 7 pm" });
    // The final string parses to Friday 19:00 IST — what create_reminder stores.
    const w = parseWhen("friday 7 pm", NOW);
    expect(w.ok).toBe(true);
    if (w.ok) expect(w.dueAt).toBe("2026-12-18T13:30:00.000Z");
  });

  it("a stored partial date beats a bare-time answer (friday + 5pm ≠ today)", () => {
    const s = stateWith(remPending({ whenPartial: "friday" }));
    const r = evaluateAnswer(s, "5pm", NOW);
    expect(r).toEqual({ action: "resume", title: "call my friend", when: "friday 5pm" });
    const w = parseWhen("friday 5pm", NOW);
    expect(w.ok).toBe(true);
    if (w.ok) expect(w.dueAt).toBe("2026-12-18T11:30:00.000Z"); // Fri 17:00 IST
  });

  it("keeps a recurring partial recurring (every day + 9am ≠ one-time)", () => {
    const s = stateWith(remPending({ whenPartial: "every day" }));
    const r = evaluateAnswer(s, "9am", NOW);
    expect(r).toEqual({ action: "resume", title: "call my friend", when: "every day 9am" });
  });

  it("accepts a recurring answer directly", () => {
    const r = evaluateAnswer(stateWith(remPending()), "every day at 9am", NOW);
    expect(r.action).toBe("resume");
    if (r.action === "resume") expect(r.when).toBe("every day at 9am");
  });

  it("hands an unparseable answer to the model with the grounding note", () => {
    const r = evaluateAnswer(stateWith(remPending()), "actually make it the day after tomorrow", NOW);
    expect(r.action).toBe("llm");
    if (r.action === "llm") expect(r.note).toContain("When should it fire?");
  });

  it("stops deterministic asks after MAX_ASKS and falls back to the model", () => {
    const s = stateWith(remPending({ askCount: MAX_ASKS }));
    const r = evaluateAnswer(s, "seven", NOW);
    expect(r.action).toBe("llm");
  });
});

describe("evaluateAnswer — open questions", () => {
  it("any answer to an open question goes to the model with its text", () => {
    const s = stateWith({ kind: "open", question: "Should I create the reminder for 7 PM?", createdAt: NOW_ISO });
    const r = evaluateAnswer(s, "yes", NOW);
    expect(r.action).toBe("llm");
    if (r.action === "llm") expect(r.note).toContain("Should I create the reminder for 7 PM?");
  });
});

describe("groundingNote", () => {
  it("is null with nothing to ground", () => {
    expect(groundingNote(emptyDialogue(NOW_ISO), NOW_MS)).toBeNull();
  });

  it("describes a pending reminder question", () => {
    const note = groundingNote(stateWith(remPending()), NOW_MS);
    expect(note).toContain("When should it fire?");
    expect(note).toContain("call my friend");
    expect(note).toContain("resolve it first");
  });

  it("carries the proactive trigger for reply continuity", () => {
    const s = setProactiveRef(emptyDialogue(NOW_ISO), { category: "casual", trigger: "deployment trouble on Orbit", at: NOW_ISO }, NOW_ISO);
    const note = groundingNote(s, NOW_MS);
    expect(note).toContain("proactive message");
    expect(note).toContain("deployment trouble on Orbit");
    expect(note).toContain("do not claim you observed anything");
  });

  it("lists fresh tool operations (cross-turn results are not in history)", () => {
    let s = emptyDialogue(NOW_ISO);
    s = recordToolOp(s, "create_reminder", true, NOW_ISO);
    const note = groundingNote(s, NOW_MS);
    expect(note).toContain("create_reminder → ok");
  });

  it("ignores stale tool operations", () => {
    const s = emptyDialogue(NOW_ISO);
    s.lastTools = [{ name: "save_record", ok: true, at: new Date(NOW_MS - 3600_000).toISOString() }];
    expect(groundingNote(s, NOW_MS)).toBeNull();
  });
});

describe("capture helpers", () => {
  it("captures a question-shaped final reply", () => {
    const p = captureOpenQuestion("7 AM or 7 PM?", NOW_ISO);
    expect(p).toEqual({ kind: "open", question: "7 AM or 7 PM?", createdAt: NOW_ISO });
  });

  it("captures a question that ends with a parenthetical example", () => {
    const p = captureOpenQuestion('When? (e.g., "tomorrow 9am", "in 2 hours")', NOW_ISO);
    expect(p?.question).toBe('When? (e.g., "tomorrow 9am", "in 2 hours")');
  });

  it("ignores statements and oversized replies", () => {
    expect(captureOpenQuestion("Done.", NOW_ISO)).toBeNull();
    expect(captureOpenQuestion("Reminder set for 19:00 (in 3 hours).", NOW_ISO)).toBeNull();
    expect(captureOpenQuestion(`${"q".repeat(400)}?`, NOW_ISO)).toBeNull();
    expect(captureOpenQuestion("", NOW_ISO)).toBeNull();
  });

  it("extracts the question and title from a create_reminder clarify output", () => {
    expect(
      parseClarifyQuestion('clarify: What time tomorrow? — ask the user; do not guess the time. | title: physics paper'),
    ).toEqual({ question: "What time tomorrow?", title: "physics paper" });
    // No title suffix (older format) still yields the question.
    expect(parseClarifyQuestion("clarify: What time tomorrow? — ask the user; do not guess the time.")).toEqual({
      question: "What time tomorrow?",
      title: null,
    });
    expect(parseClarifyQuestion("confirmCreated: orbit-rem-0001")).toBeNull();
    expect(parseClarifyQuestion("error: title is required")).toBeNull();
  });
});

// ---------- Scripted conversation (spec Phase 6) ----------

/**
 * Minimal harness mirroring handleMessage's deterministic dialogue layer:
 * pending state + evaluateAnswer + the ask/dismiss/resume transitions.
 * Turn 1 is the model's create_reminder call returning a clarify (exactly
 * what index.ts records). Model turns are simulated as the tool contract
 * they must follow — the real LLM path is verified live, not faked here.
 */
function runScript(turns: string[]): { replies: string[]; finalWhen: string | null; finalTitle: string | null; llmTurns: number } {
  let state = emptyDialogue(NOW_ISO);
  const replies: string[] = [];
  let llmTurns = 0;
  let finalWhen: string | null = null;
  let finalTitle: string | null = null;

  for (const [i, text] of turns.entries()) {
    if (i === 0) {
      // Model called create_reminder(title, when="") → clarify → pending.
      state = setPending(state, remPending({ question: parseClarifyQuestion('clarify: When should it fire? (e.g. "in 45 minutes") — ask the user; do not guess the time.')?.question ?? "" }), "reminder: call my friend", NOW_ISO);
      replies.push("When should it fire?");
      continue;
    }
    const act = evaluateAnswer(state, text, NOW);
    if (act.action === "dismiss") {
      replies.push(act.reply);
      state = clearPending(state, NOW_ISO);
    } else if (act.action === "ask") {
      replies.push(act.question);
      state = setPending(state, { ...remPending(), question: act.question, whenPartial: act.whenPartial, askCount: act.askCount }, state.topic ?? "reminder", NOW_ISO);
    } else if (act.action === "resume") {
      finalWhen = act.when;
      finalTitle = act.title;
      replies.push(`Done. ${act.title} — ${act.when}.`);
      state = clearPending(state, NOW_ISO);
    } else {
      llmTurns++;
      replies.push(`[model${act.dropPending ? " drop-pending" : ""}] ${act.note || "(no note)"}`);
      if (act.dropPending) state = clearPending(state, NOW_ISO);
    }
  }
  return { replies, finalWhen, finalTitle, llmTurns };
}

describe("scripted conversation — the spec's reminder dialogue", () => {
  it("runs Friday → Seven → Evening to a Friday 19:00 reminder with 0 extra model turns", () => {
    const { replies, finalWhen, finalTitle, llmTurns } = runScript([
      "Can you remind me to call my friend?",
      "Friday",
      "Seven",
      "Evening",
    ]);

    // Each turn gets a natural, non-empty answer.
    expect(replies).toHaveLength(4);
    for (const r of replies) expect(r.length).toBeGreaterThan(3);

    // Turn 2 and 3 are deterministic parser clarifies (no model).
    expect(replies[1].toLowerCase()).toContain("friday");
    expect(replies[2]).toContain("AM or PM");

    // Turn 4 completes deterministically with the exact final parameters
    // create_reminder receives (the DB state the live E2E verifies).
    expect(finalWhen).toBe("Friday 7 pm");
    expect(finalTitle).toBe("call my friend");
    expect(llmTurns).toBe(0);

    const w = parseWhen(finalWhen!, NOW);
    expect(w.ok).toBe(true);
    if (w.ok) expect(w.dueAt).toBe("2026-12-18T13:30:00.000Z"); // Fri 19:00 IST
  });

  it("handles the spec's correction turn without restarting the interaction", () => {
    const { replies, finalWhen, llmTurns } = runScript([
      "Can you remind me to call my friend?",
      "Tomorrow at 7pm",
    ]);
    // Complete answer → resume immediately, no clarify ping-pong.
    expect(replies[1]).toContain("Tomorrow at 7pm");
    expect(finalWhen).toBe("Tomorrow at 7pm");
    expect(llmTurns).toBe(0);
  });

  it("drops the pending question when the user explicitly abandons it", () => {
    const { replies, finalWhen } = runScript([
      "Can you remind me to call my friend?",
      "never mind",
    ]);
    expect(replies[1]).toContain("dropped");
    expect(finalWhen).toBeNull();
  });

  it("an unreadable answer falls to the model with grounding, not a guess", () => {
    const { replies, llmTurns } = runScript([
      "Can you remind me to call my friend?",
      "sometime next week I think, or maybe the week after",
    ]);
    expect(llmTurns).toBe(1);
    expect(replies[1]).toContain("Dialogue state");
    expect(replies[1]).toContain("call my friend");
  });
});
