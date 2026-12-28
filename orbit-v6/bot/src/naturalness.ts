// ORBIT 6.0 Stage 7 — natural interaction (P5, plan §7).
//
// Three jobs, all deterministic and unit-tested:
//
// 1. CONVERSATION_RULES — the V6 additions to the prompt's §Conversation,
//    kept as data so the prompt contract is testable in one place:
//    context-awareness (no repeating known info), restrained headings, no
//    status-report phrasing, no fabricated activities/feelings, no
//    unnecessary follow-ups, internal-ID ban (D9), humour per config.
//
// 2. naturalizeReply() — the post-processor between polishReply() and
//    Telegram for CONVERSATIONAL replies only (management commands return
//    earlier and keep their IDs, D9): strips echoed record IDs, removes
//    banned openers/trailing offers the model sometimes emits despite the
//    prompt, flattens markdown headings, and drops known robotic context
//    lines. Conservative: it only removes shapes that can never be a
//    legitimate answer.
//
// 3. captureFollowUp() — follow-up suppression: a formulaic closing offer
//    ("Anything else you need?") must never become the pending question,
//    or the user's next unrelated message gets mis-grounded as an answer
//    to it. Genuine questions still capture.

import { stripInternalIds } from "./briefing";
import { polishReply } from "./compose";
import { captureOpenQuestion, type PendingOpen } from "./conversation";

// ---------------------------------------------------------------------------
// Prompt contract (§Conversation additions)
// ---------------------------------------------------------------------------

export const CONVERSATION_RULES: readonly string[] = [
  "- Do not repeat what this conversation or your tools already established — " +
    "never re-announce known facts (their schedule, profile, interests, saved records) " +
    "as news; build on them.",
  "- No headings or title lines in ordinary replies: no ALL-CAPS labels, no section " +
    "titles — plain sentences, and short lists only when the content is genuinely list-shaped.",
  "- No status-report or console phrasing: never render context labels like \"Mode:\", " +
    "\"Schedule:\", scores/bands, or briefing framing in chat — talk like a person, not a dashboard.",
  "- Everything dynamic comes from tool results or the user's messages: never invent " +
    "activities, observations, feelings, or things you supposedly did.",
  "- No unnecessary follow-ups: end when the question is answered; ask a follow-up only " +
    "when a real decision genuinely depends on it.",
  "- Never show internal record IDs (orbit-…) in a reply — refer to records by their body text.",
  "- Use occasional humour per the personality config; never when the user is upset, " +
    "in a hurry, or correcting you.",
];

/** The block embedded into SYSTEM_PROMPT (single source of truth). */
export const CONVERSATION_RULES_TEXT = CONVERSATION_RULES.join("\n");

// ---------------------------------------------------------------------------
// Post-processor
// ---------------------------------------------------------------------------

/** Banned politeness openers — removed only at the very start. */
const LEADING_OPENER =
  /^(?:certainly|absolutely|of course|happy to help|understood|sure thing|great question)[!,.\s—-]+/i;

/**
 * Trailing formulaic offers of more help — removed only as the final
 * sentence. A lookbehind requires a sentence boundary (start, newline,
 * end-of-sentence punctuation, or a dash separator) before the offer, so
 * an offer-shaped fragment mid-paragraph is never cut. Question offers
 * must end in "?"; statement offers must BE the trailing sentence.
 */
const BOUNDARY = "(?<=^|[\\n]|[.!?…]\\s+|[—–-]\\s+)";
const OFFER_QUESTION = new RegExp(
  `${BOUNDARY}(?:is\\s+there\\s+anything\\s+else|anything\\s+else(?:\\s+you\\s+[^?\\n]*)?|do\\s+you\\s+need\\s+(?:anything|help)(?:\\s+else)?)\\s*\\?\\s*$`,
  "i",
);
const OFFER_STATEMENT = new RegExp(
  `${BOUNDARY}(?:how\\s+may\\s+i\\s+assist\\s+you(?:\\s+further)?|let\\s+me\\s+know\\s+if\\s+(?:you\\s+need|there's|anything)[^.?\\n]*)[.?!…]\\s*$`,
  "i",
);

/** Markdown heading markers render literally on Telegram — flatten them. */
const MD_HEADING = /^#{1,6}\s+/gm;

/**
 * Robotic context echoes that can never be a useful answer (exact known
 * shapes only — a legitimate "Schedule:" list the user asked for is NOT
 * matched, because only these literal lines are).
 */
const ROBOTIC_LINES = [
  /^ORBIT (?:briefing|discovery) — \d{4}-\d{2}-\d{2}$/,
  /^Schedule: \(nothing scheduled\)$/,
  /^Mode: normal$/,
];

/**
 * Full conversational post-process: polish (markdown) → ID strip (D9) →
 * opener/offer removal → heading flatten → robotic-line drop → tidy.
 * Command outputs never pass through here (D9 exemption).
 */
export function naturalizeReply(text: string): string {
  let out = polishReply(text ?? "");
  out = stripInternalIds(out);
  const beforeOpener = out;
  out = out.replace(LEADING_OPENER, "");
  if (out !== beforeOpener && out) out = out.charAt(0).toUpperCase() + out.slice(1);
  out = out.replace(OFFER_QUESTION, "").replace(OFFER_STATEMENT, "");
  out = out.replace(MD_HEADING, "");
  const lines = out.split("\n").filter((l) => !ROBOTIC_LINES.some((re) => re.test(l.trim())));
  out = lines.join("\n");
  return out
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

// ---------------------------------------------------------------------------
// Follow-up suppression
// ---------------------------------------------------------------------------

/** The trailing question sentence of a reply (text up to the final "?"). */
function trailingQuestion(reply: string): string | null {
  const q = reply.lastIndexOf("?");
  if (q < 0) return null;
  const start = Math.max(
    reply.lastIndexOf("\n", q),
    reply.lastIndexOf(".", q),
    reply.lastIndexOf("!", q),
    reply.lastIndexOf("—", q),
    reply.lastIndexOf(":", q),
  );
  return reply.slice(start + 1, q + 1).trim();
}

/** The trailing sentence must BE (or start with) a known formulaic offer. */
const FORMULAIC_OFFER_Q =
  /^(?:is\s+there\s+)?anything\s+else(?:\s+you\s+[^?]*)?\s*\?$|^how\s+may\s+i\s+assist|^do\s+you\s+need\s+(?:anything|help)(?:\s+else)?\s*\?$|^(?:need|want)\s+anything\s+else|^let\s+me\s+know\s+if/i;

/**
 * Capture a reply's question as the next pending state UNLESS it is a
 * formulaic closing offer (suppression, P5 "no unnecessary follow-ups").
 * Delegates all real capture rules to conversation.captureOpenQuestion.
 */
export function captureFollowUp(reply: string, nowIso: string): PendingOpen | null {
  const q = trailingQuestion(reply);
  if (q && FORMULAIC_OFFER_Q.test(q)) return null;
  return captureOpenQuestion(reply, nowIso);
}
