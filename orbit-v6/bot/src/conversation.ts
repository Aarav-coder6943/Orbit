// ORBIT 5.1 Phase 1 — dialogue state and follow-up interpretation (pure).
//
// v5.0 had no conversational state: pending questions lived only in the
// 24-row message history, so every follow-up depended entirely on the model
// re-deriving context (diagnosis §9). This module owns the short-term layer:
//
//   - pending interaction state (an open question OR a reminder awaiting a
//     time), with a 30-minute TTL, replace-not-stack semantics,
//   - deterministic resolution of answers the parser owns completely
//     (complete times, am/pm completions of a stored partial, dismissals),
//   - grounding notes for the LLM path when the answer is NOT decidable
//     without reasoning,
//   - recent tool operations (cross-turn: tool results are not kept in
//     history, so "did you save that?" had no answer),
//   - proactive-message reply continuity (what triggered the message).
//
// Persistence (dialogue_state table, survives restarts) is wired in
// index.ts; everything here is pure and unit-tested. Casual sentences are
// never stored — only pending state, tool ops and proactive refs.

import { parseRecurrence, parseWhen } from "./reminders";

// ---------- State model ----------

export interface PendingReminder {
  kind: "reminder_time";
  title: string;
  question: string;
  /** Accumulated time text from earlier clarify rounds ("" until then). */
  whenPartial: string;
  askCount: number;
  createdAt: string;
}

export interface PendingOpen {
  kind: "open";
  question: string;
  createdAt: string;
}

export type Pending = PendingReminder | PendingOpen;

export interface ToolOp {
  name: string;
  ok: boolean;
  at: string;
}

export interface ProactiveRef {
  category: string;
  trigger: string;
  at: string;
}

export interface DialogueState {
  pending?: Pending;
  /** Short label of what the exchange is about, e.g. "reminder: physics paper". */
  topic?: string;
  /** The last proactive message we sent, until the user replies to it. */
  lastProactive?: ProactiveRef;
  /** Newest-first tool operations of this chat (capped), cross-turn. */
  lastTools?: ToolOp[];
  updatedAt: string;
}

export const PENDING_TTL_MS = 30 * 60_000;
export const PROACTIVE_NOTE_TTL_MS = 4 * 60 * 60_000;
export const TOOL_NOTE_TTL_MS = 30 * 60_000;
export const MAX_TOOL_OPS = 3;
export const MAX_WHEN_PARTIAL = 120;
export const MAX_ASKS = 3;

export function emptyDialogue(nowIso: string): DialogueState {
  return { updatedAt: nowIso };
}

/**
 * Corrupt/foreign JSON, expired pending, oversized fields: everything
 * degrades to a clean state, never throws, never blocks a reply.
 */
export function normalizeDialogue(raw: unknown, nowMs: number): DialogueState {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return emptyDialogue(new Date(nowMs).toISOString());
  const obj = raw as Record<string, unknown>;
  const out: DialogueState = { updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date(nowMs).toISOString() };

  const p = obj.pending as Pending | undefined;
  if (p && typeof p === "object" && (p.kind === "reminder_time" || p.kind === "open")) {
    if (isPendingLive(p, nowMs)) {
      if (p.kind === "reminder_time") {
        out.pending = {
          kind: "reminder_time",
          title: String(p.title ?? "").slice(0, 200),
          question: String(p.question ?? "").slice(0, 300),
          whenPartial: String(p.whenPartial ?? "").slice(0, MAX_WHEN_PARTIAL),
          askCount: Number.isFinite(p.askCount) ? Math.max(0, Math.min(MAX_ASKS, p.askCount)) : 0,
          createdAt: String(p.createdAt ?? ""),
        };
      } else {
        out.pending = { kind: "open", question: String(p.question ?? "").slice(0, 400), createdAt: String(p.createdAt ?? "") };
      }
    }
    // expired pending is dropped (short-term context must not persist)
  }

  if (typeof obj.topic === "string" && obj.topic) out.topic = obj.topic.slice(0, 80);

  const lp = obj.lastProactive as ProactiveRef | undefined;
  if (lp && typeof lp === "object" && typeof lp.trigger === "string") {
    const at = Date.parse(lp.at);
    if (Number.isFinite(at) && nowMs - at <= PROACTIVE_NOTE_TTL_MS) {
      out.lastProactive = { category: String(lp.category ?? "proactive"), trigger: lp.trigger.slice(0, 400), at: lp.at };
    }
  }

  const tools = obj.lastTools;
  if (Array.isArray(tools)) {
    out.lastTools = tools
      .filter((t): t is ToolOp => !!t && typeof t === "object" && typeof (t as ToolOp).name === "string")
      .slice(0, MAX_TOOL_OPS)
      .map((t) => ({ name: String(t.name).slice(0, 40), ok: !!t.ok, at: String(t.at ?? "") }));
  }
  return out;
}

export function isPendingLive(p: Pending, nowMs: number): boolean {
  const created = Date.parse(p.createdAt);
  if (!Number.isFinite(created)) return false;
  return nowMs - created <= PENDING_TTL_MS;
}

// ---------- Pure state transitions ----------

export function setPending(state: DialogueState, pending: Pending, topic: string, nowIso: string): DialogueState {
  // Replace, never stack — a new pending question supersedes the old one.
  return { ...state, pending, topic, updatedAt: nowIso };
}

export function clearPending(state: DialogueState, nowIso: string): DialogueState {
  const next: DialogueState = { ...state, updatedAt: nowIso };
  delete next.pending;
  delete next.topic;
  return next;
}

export function recordToolOp(state: DialogueState, name: string, ok: boolean, nowIso: string): DialogueState {
  const lastTools = [{ name, ok, at: nowIso }, ...(state.lastTools ?? [])].slice(0, MAX_TOOL_OPS);
  return { ...state, lastTools, updatedAt: nowIso };
}

export function setProactiveRef(state: DialogueState, ref: ProactiveRef, nowIso: string): DialogueState {
  return { ...state, lastProactive: ref, updatedAt: nowIso };
}

/** One-shot: consumed by the first user message after a proactive send. */
export function consumeProactiveRef(state: DialogueState, nowIso: string): DialogueState {
  const next: DialogueState = { ...state, updatedAt: nowIso };
  delete next.lastProactive;
  return next;
}

// ---------- Follow-up interpretation ----------

export type AnswerAction =
  | { action: "dismiss"; reply: string }
  | { action: "ask"; question: string; whenPartial: string; askCount: number }
  | { action: "resume"; title: string; when: string }
  | { action: "llm"; note: string; dropPending?: boolean };

/** Explicit abandonment only — bare "no" is ambiguous and falls to the model. */
const DISMISS_RE =
  /^(nope|cancel( that| it)?|never ?mind|nevermind|forget (it|that)|drop it|don'?t bother|leave it|scratch that|not anymore)[.!…]*$/i;

/** Complete-time answers to an am/pm question: word → 24h meridiem token. */
const MERIDIEM_WORDS: Record<string, string> = {
  am: "am",
  a: "am",
  "a.m.": "am",
  morning: "am",
  pm: "pm",
  p: "pm",
  "p.m.": "pm",
  afternoon: "pm",
  evening: "pm",
  night: "pm",
};

function normalizeMeridiem(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/[.!…]+$/, "");
  return MERIDIEM_WORDS[t] ?? null;
}

/**
 * Word hours → digits ("seven" → "7"). The time parser only reads digits,
 * but people answer questions with words. Applied to the whole answer so
 * partials merge consistently ("friday" + "seven" → "friday 7"). Only used
 * on this deterministic path; the raw text still reaches the model.
 */
const WORD_HOURS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
  seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
};

function normalizeHourWords(text: string): string {
  return text.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi, (m) =>
    WORD_HOURS[m.toLowerCase()] ?? m,
  );
}

/** A new explicit reminder request supersedes any pending one. */
const NEW_REMINDER_RE = /^(remind me to|remind me|remind |new reminder|another reminder|actually[,!]? (remind|set))/i;

/**
 * Decide what a non-command message means given the live dialogue state.
 *
 * Deterministic resolution happens only where the parser owns the
 * structure (dismissals, complete times, stored-partial completions,
 * clarify pass-through). Everything else returns `llm` with a grounding
 * note — the model reasons, this module never guesses.
 */
export function evaluateAnswer(state: DialogueState, text: string, now: Date): AnswerAction {
  const nowMs = now.getTime();
  const pending = state.pending;
  if (!pending || !isPendingLive(pending, nowMs)) return { action: "llm", note: "" };

  const trimmed = normalizeHourWords(text.trim());
  if (!trimmed) return { action: "llm", note: "" };

  if (NEW_REMINDER_RE.test(trimmed)) {
    // User pivoted to a fresh request — drop the old question silently.
    return { action: "llm", note: "", dropPending: true };
  }

  if (DISMISS_RE.test(trimmed)) {
    return { action: "dismiss", reply: "Okay — dropped it. Nothing was created." };
  }

  if (pending.kind === "open") {
    // Any answer to an open question needs the model — hand it the question.
    return { action: "llm", note: openNote(pending, nowMs) };
  }

  // --- reminder_time: the parser owns complete times and completions ---
  const partial = pending.whenPartial;
  const normAnswer = normalizeMeridiem(trimmed) ?? trimmed;

  // A parse that succeeds is a parse the create tool will repeat — resume
  // hands the SAME natural-language string back to create_reminder, so the
  // tool stays the single writer (recurring vs one-time decided there).
  const tryResume = (candidate: string): AnswerAction | null => {
    const rec = parseRecurrence(candidate, now);
    if (rec.kind === "recurring") return { action: "resume", title: pending.title, when: candidate };
    const w = parseWhen(candidate, now);
    return w.ok ? { action: "resume", title: pending.title, when: candidate } : null;
  };
  const tryAsk = (candidate: string, newWhenPartial: string): AnswerAction | null => {
    const rec = parseRecurrence(candidate, now);
    if (rec.kind === "clarify") return askAction(rec.question, newWhenPartial, pending);
    const w = parseWhen(candidate, now);
    if (!w.ok && "clarify" in w) return askAction(w.clarify, newWhenPartial, pending);
    return null;
  };

  // 1. Merge first when a partial date/time is stored: "friday" + "seven"
  //    must become "friday seven", not today's seven. A stored partial that
  //    is itself recurring ("every day") keeps its recurrence through the
  //    merge ("every day 9am" → daily, never one-time).
  if (partial) {
    const merged = `${partial} ${normAnswer}`.slice(0, MAX_WHEN_PARTIAL);
    const resumed = tryResume(merged);
    if (resumed) return resumed;
    const asked = tryAsk(merged, merged);
    if (asked) return asked;
  }

  // 2. The answer alone may be a complete time ("tomorrow at seven",
  //    "every day at 9am").
  const resumed = tryResume(trimmed);
  if (resumed) return resumed;

  // 3. The parser has a follow-up question (bare hour, missing time): pass
  //    it through deterministically and accumulate for the next round.
  const asked = tryAsk(trimmed, partial ? `${partial} ${trimmed}`.slice(0, MAX_WHEN_PARTIAL) : trimmed.slice(0, MAX_WHEN_PARTIAL));
  if (asked) return asked;

  // 4. Unreadable answer → the model decides (repair, rephrase, pivot).
  return { action: "llm", note: reminderNote(pending, nowMs) };
}

/** Build the deterministic clarify pass-through, honouring the ask cap. */
function askAction(question: string, newWhenPartial: string, pending: PendingReminder): AnswerAction | null {
  if (pending.askCount >= MAX_ASKS) return null;
  return { action: "ask", question, whenPartial: newWhenPartial.slice(0, MAX_WHEN_PARTIAL), askCount: pending.askCount + 1 };
}

function reminderNote(p: PendingReminder, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs - Date.parse(p.createdAt)) / 60_000));
  return (
    `Dialogue state: you asked "${p.question}" ${mins} min ago and the user is still answering it ` +
    `(pending reminder: "${p.title}"). Short answers like times or dates complete that question — resolve it first. ` +
    `If they have clearly moved on, drop it silently and answer their actual message.`
  );
}

function openNote(p: PendingOpen, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs - Date.parse(p.createdAt)) / 60_000));
  return (
    `Dialogue state: you asked "${p.question}" ${mins} min ago. The user's message is their answer to it — ` +
    `respond to that question, not as a brand-new request.`
  );
}

function proactiveNote(ref: ProactiveRef, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs - Date.parse(ref.at)) / 60_000));
  return (
    `Dialogue state: you sent a proactive message (${ref.category}, ${mins} min ago) with this trigger: ` +
    `"${ref.trigger}". If the user's message replies to it, continue that same topic using only that trigger data — ` +
    `do not treat it as a new conversation and do not claim you observed anything the trigger did not contain.`
  );
}

/**
 * The grounding note injected as a trailing system message before the model
 * runs: pending question (first priority), proactive reply continuity, and
 * recent tool operations. Returns null when there is nothing to ground.
 */
export function groundingNote(state: DialogueState, nowMs: number): string | null {
  const parts: string[] = [];

  if (state.pending && isPendingLive(state.pending, nowMs)) {
    parts.push(state.pending.kind === "reminder_time" ? reminderNote(state.pending, nowMs) : openNote(state.pending, nowMs));
  } else if (state.lastProactive) {
    const at = Date.parse(state.lastProactive.at);
    if (Number.isFinite(at) && nowMs - at <= PROACTIVE_NOTE_TTL_MS) parts.push(proactiveNote(state.lastProactive, nowMs));
  }

  const freshTools = (state.lastTools ?? []).filter((t) => {
    const at = Date.parse(t.at);
    return Number.isFinite(at) && nowMs - at <= TOOL_NOTE_TTL_MS;
  });
  if (freshTools.length) {
    const list = freshTools
      .map((t) => `${t.name} → ${t.ok ? "ok" : "failed"} (${Math.max(0, Math.round((nowMs - Date.parse(t.at)) / 60_000))}m ago)`)
      .join(", ");
    parts.push(`Recent tool activity in this chat: ${list}. Tool results are not otherwise in history — use them to answer accurately.`);
  }

  return parts.length ? parts.join("\n") : null;
}

// ---------- Capture helpers (post-turn) ----------

/**
 * A model reply that asks a question becomes the next pending state, so
 * the user's answer is grounded instead of floating. Trailing parenthetical
 * examples are ignored for the "?": "When? (e.g. \"tomorrow 9am\")" IS a
 * question even though it ends with ")". Replies over 400 chars are not
 * captured (long, multi-part answers should not pin a single pending).
 */
export function captureOpenQuestion(finalText: string, nowIso: string): PendingOpen | null {
  const raw = (finalText ?? "").trim();
  if (!raw || raw.length > 400) return null;
  const withoutTail = raw.replace(/(?:\s*\([^()]*\))+\s*$/g, "").trim();
  if (!withoutTail.endsWith("?")) return null;
  return { kind: "open", question: raw, createdAt: nowIso };
}

/**
 * Extract the askable question (and the reminder title, when the tool
 * attached one) from a create_reminder clarify output:
 *   `clarify: <question> — ask the user; do not guess the time. | title: <t>`
 * The title is what lets a later complete answer resume deterministically.
 */
export function parseClarifyQuestion(toolOutput: string): { question: string; title: string | null } | null {
  const raw = (toolOutput ?? "").trim();
  if (!raw.startsWith("clarify:")) return null;
  let body = raw.slice("clarify:".length).trim();
  let title: string | null = null;
  const ti = body.lastIndexOf(" | title: ");
  if (ti >= 0) {
    title = body.slice(ti + " | title: ".length).trim() || null;
    body = body.slice(0, ti);
  }
  const qi = body.indexOf(" — ask the user");
  const question = (qi >= 0 ? body.slice(0, qi) : body).trim();
  if (!question || question.length > 300) return null;
  return { question, title: title ? title.slice(0, 200) : null };
}
