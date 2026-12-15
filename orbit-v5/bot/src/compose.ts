// ORBIT 5.1 Phase 2 — response composition (pure, unit-tested).
//
// Two jobs:
// 1. polishReply(): the single post-processing layer between the model and
//    Telegram. v5.0 sent finalText raw, so the model's markdown (**bold**,
//    `code`, [links]) leaked and rendered literally (diagnosis §4). This is
//    deterministic — no model call — and conservative: it only removes
//    markup Telegram would otherwise show verbatim.
// 2. socialReply(): cheap, persona-aware replies for purely phatic messages
//    ("thanks", "good morning") so they never cost an LLM call (diagnosis §8).
//    Variety comes from day-keyed rotation over a bank, so the same line is
//    not repeated every time; the config picks witty vs plain registers.

import { hashString, registerForDay, type PersonalityConfig } from "./personality";

// ---------- Polish ----------

/**
 * Strip Telegram-hostile markup from model replies and normalise whitespace.
 * Conservative by design:
 *  - **bold** / __bold__ / `code` / ~~strike~~ are removed (markers only).
 *  - [text](url) becomes "text (url)" — Telegram shows the raw syntax.
 *  - single * or _ are left alone (too likely to be genuine content:
 *    multiplication, snake_case identifiers).
 *  - 3+ newlines collapse to one blank line; output is trimmed.
 */
export function polishReply(text: string): string {
  let out = text ?? "";
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "$1"); // **bold**
  out = out.replace(/__([^_\n]+)__/g, "$1"); // __bold__
  out = out.replace(/`([^`\n]+)`/g, "$1"); // `code`
  out = out.replace(/~~([^~\n]+)~~/g, "$1"); // ~~strike~~
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)"); // [t](u)
  out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

/** True when the model answered with markup-only noise (fallback applies). */
export function isEmptyReply(text: string): boolean {
  return polishReply(text).length === 0;
}

// ---------- Social fast-path ----------

export type SocialKind = "thanks" | "greeting" | "bye" | "ack" | "reaction" | "presence";

/**
 * Whole-message phatic classifier. Strict on purpose: the pattern must be
 * the ENTIRE message (punctuation allowed) so "thanks, and remind me…",
 * "ok so what about friday" or "nice, now fix the build" never get hijacked
 * by a canned reply — anything with real content falls through to the model.
 * Returns null when the message is not purely phatic.
 */
const SOCIAL_PATTERNS: Array<{ kind: SocialKind; re: RegExp }> = [
  { kind: "thanks", re: /^(thanks|thank you|thankyou|thx|ty|cheers|ta|shukriya)[.!…]*$/i },
  {
    kind: "greeting",
    re: /^(hi|hey|hello|yo|hola|sup|good (morning|afternoon|evening)|gm|gn|morning|evening|night)[.!…]*$/i,
  },
  { kind: "bye", re: /^(bye|goodbye|good night|goodnight|gn|see (ya|you)|later|cya|talk later|gtg)[.!…]*$/i },
  { kind: "ack", re: /^(ok|okay|k|cool|nice|great|perfect|awesome|got it|noted|makes sense|fair)[.!…]*$/i },
  { kind: "reaction", re: /^(lol|lmao|haha|ha|hehe|😂|🤣|wow|omg|no way|bruh)[.!…]*$/i },
  // Presence checks ("hey orbit you there?") are pure phatic — answering
  // them costs nothing but a canned line, and the bot name prefix is
  // allowed so "Hey orbit you there?" matches while any real content
  // ("are you there in the morning?") falls through to the model.
  {
    kind: "presence",
    re: /^(?:(?:hey|hi|yo|hello|orbit)[,!?\s]+)*(?:you there|are you there|you around|you online|you awake|still there|you back|you live)[.?…]*$/i,
  },
];

export function classifySocial(text: string): SocialKind | null {
  const t = (text ?? "").trim();
  if (!t || t.length > 60) return null;
  for (const p of SOCIAL_PATTERNS) if (p.re.test(t)) return p.kind;
  return null;
}

// Bank entries are indexed by hashString(dayKey + kind) so the day's
// register also varies WHICH line is picked — consecutive days do not
// repeat the same bit (anti-repetition, spec Phase 3).
const WITTY_BANK: Record<SocialKind, readonly string[]> = {
  thanks: [
    "That's the job. Ask me for something harder next time.",
    "Always. I'll be here, keeping your deadlines in line and judging nothing.",
    "Anytime — I live for this. Literally; I have nowhere else to be.",
    "Don't mention it. Well, you did, but still.",
  ],
  // Greetings are part-of-day aware (IST hour passed by the caller): the
  // bank holds only the follow-on sentence, the prefix supplies the time
  // of day, so an evening "hello" never gets answered with "Morning."
  greeting: [
    "Everything's where we left it; what are we doing first?",
    "The calendar is fed, the reminders are armed, and I'm ready when you are.",
    "Nothing's on fire — I checked, that's literally my job.",
    "What's first?",
  ],
  bye: [
    "Go well. I'll keep the lights on.",
    "Catch you later. Your deadlines will still be here — unfortunately for both of us.",
    "Bye. I'll be the one quietly holding the schedule together.",
  ],
  ack: [
    "Good. Continuing.",
    "Noted and filed.",
    "Solid. Onwards.",
  ],
  reaction: [
    "I'll take that as approval.",
    "My work, mostly. But thank you.",
    "A strong reaction. I'll assume it's favourable.",
  ],
  presence: [
    "Always was. What do you need?",
    "Never left — where would I go?",
    "Here. Waiting on you, actually.",
  ],
};

const PLAIN_BANK: Record<SocialKind, readonly string[]> = {
  thanks: ["You're welcome."],
  greeting: ["What's first?"], // part-of-day prefix is prepended for greetings
  bye: ["Bye."],
  ack: ["Noted."],
  reaction: ["Glad you liked it."],
  presence: ["Still here."],
};

/** Part of day from an IST hour (0-23) — used for time-appropriate greetings. */
export function partOfDay(istHour: number): "night" | "morning" | "afternoon" | "evening" {
  if (istHour >= 5 && istHour < 12) return "morning";
  if (istHour >= 12 && istHour < 17) return "afternoon";
  if (istHour >= 17 && istHour < 21) return "evening";
  return "night";
}

const GREETING_PREFIX: Record<ReturnType<typeof partOfDay>, readonly string[]> = {
  morning: ["Morning.", "Morning —", "Hey, morning."],
  afternoon: ["Afternoon.", "Hey —", "Afternoon —"],
  evening: ["Evening.", "Hey —", "Evening —"],
  night: ["Up late.", "Hey —", "Still awake —"],
};

/**
 * Deterministic reply for a phatic message. Picks the bank by humour level
 * (off/low → plain, medium/high → witty), rotates the line by a day+kind
 * hash, and prefixes greetings with the actual part of day. Never contains
 * facts, dates or claims — tone only.
 */
export function socialReply(
  kind: SocialKind,
  cfg: PersonalityConfig,
  dayKey: string,
  istHour = 12,
): string {
  const witty = cfg.humour !== "off" && cfg.humour !== "low";
  const bank = witty ? WITTY_BANK : PLAIN_BANK;
  const lines = bank[kind];
  const idx = hashString(`${dayKey}:${kind}`) % lines.length;
  const line = lines[idx];
  if (kind !== "greeting") return line;
  const part = partOfDay(istHour);
  const prefixes = GREETING_PREFIX[part];
  const pIdx = hashString(`${dayKey}:greet:${part}`) % prefixes.length;
  return `${prefixes[pIdx]} ${line}`;
}

/** The day's register, exported for tests that assert rotation. */
export function socialRegister(dayKey: string): string {
  return registerForDay(dayKey);
}
