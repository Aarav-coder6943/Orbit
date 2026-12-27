// ORBIT 5.0 Phase 1 — personality system (pure logic, unit-tested).
//
// Design rules (spec):
// - One central config (humour, verbosity, formality, emoji, sarcasm) drives
//   tone on EVERY surface. It lives in D1 (meta key "personality") so it is
//   editable at runtime via /personality or the set_personality tool —
//   never by code changes.
// - Personality is TONE ONLY. It can never alter facts, tool results, dates
//   or what ORBIT claims happened; the block states this as a hard rule.
// - Humour is calibrated by context: casual keeps the configured level,
//   focused work is capped low, emergencies are humour-free.
// - Anti-repetition is structural: a daily register rotation varies the
//   style day to day, and the block forbids reusing anything already said
//   in the visible conversation history.
// - Emergency/crisis messaging stays plain and factual regardless of config.

export type HumourLevel = "off" | "low" | "medium" | "high";
export type VerbosityLevel = "concise" | "normal" | "detailed";
export type FormalityLevel = "casual" | "neutral" | "formal";
export type EmojiLevel = "off" | "sparse" | "normal";
export type SarcasmLevel = "off" | "light" | "regular";
// 5.1 adds "project" and "technical": v5.0 only had emergency/focused/casual,
// so project updates and technical answers had no representation at all
// (diagnosis §7) — they inherited either the focused cap or casual's full
// level depending on whether they happened to contain a work keyword.
export type PersonaContext = "emergency" | "focused" | "project" | "technical" | "casual";

export interface PersonalityConfig {
  humour: HumourLevel;
  verbosity: VerbosityLevel;
  formality: FormalityLevel;
  emoji: EmojiLevel;
  sarcasm: SarcasmLevel;
}

// humour high = the user's Phase 1 decision (2026-12-09): frequent original
// wit, tuned down live via /personality. emoji off matches v4's plain-text
// Telegram replies; sarcasm light is dry asides only, never at the user.
export const DEFAULT_PERSONALITY: PersonalityConfig = {
  humour: "high",
  verbosity: "normal",
  formality: "neutral",
  emoji: "off",
  sarcasm: "light",
};

export const HUMOUR_LEVELS: readonly HumourLevel[] = ["off", "low", "medium", "high"];
export const VERBOSITY_LEVELS: readonly VerbosityLevel[] = ["concise", "normal", "detailed"];
export const FORMALITY_LEVELS: readonly FormalityLevel[] = ["casual", "neutral", "formal"];
export const EMOJI_LEVELS: readonly EmojiLevel[] = ["off", "sparse", "normal"];
export const SARCASM_LEVELS: readonly SarcasmLevel[] = ["off", "light", "regular"];

// ---------- Context calibration ----------

// Emergency wins over everything: estop state or explicit crisis wording.
// \bfire\b matches the standalone word only — "firewall"/"fired" are not
// emergencies.
const EMERGENCY_RE =
  /\b(emergency|estop|e-stop|stop everything|stop right now|\bfire\b|house on fire|urgent(ly)? help|help me now)\b/i;
// Focused = work is being asked for. Humour is capped, not silenced.
const FOCUSED_RE =
  /\b(plan|deadline|due|exam|assignment|task|build|fix|deploy|report|study|studying|schedule|meeting|submit|revision|syllabus|remind\w*( me)?|chore|errand)\b/i;
// Project updates: status-of-something conversations (spec: moderate humour).
// Checked AFTER focused so tested work wording keeps its classification.
const PROJECT_RE =
  /\b(project(s)?|milestone|sprint|roadmap|portfolio|client|phase \d|release (plan|status)|status update)\b/i;
// Technical: code-shaped questions (spec: occasional humour). Deliberately
// narrow — "the firewall update finished" must stay casual (tested), so
// generic words like "update"/"error" alone do not match.
const TECHNICAL_RE =
  /\b(bugs?|exception|stack trace|traceback|api|databases?|queries|query|compil\w+|typecheck|repo|repository|pull request|commits?|json|sql|regex|npm|python|typescript|javascript|linter|syntax|variable(s)?|function(s)?)\b/i;

/**
 * Classify the incoming message for tone purposes. Deterministic keyword
 * rules — no model call. `estop` (live emergency-stop state) forces
 * emergency regardless of wording.
 */
export function classifyContext(input: { text: string; estop?: boolean }): PersonaContext {
  if (input.estop) return "emergency";
  const text = input.text.trim();
  if (!text) return "casual";
  if (EMERGENCY_RE.test(text)) return "emergency";
  if (FOCUSED_RE.test(text)) return "focused";
  if (PROJECT_RE.test(text)) return "project";
  if (TECHNICAL_RE.test(text)) return "technical";
  return "casual";
}

const HUMOUR_RANK: Record<HumourLevel, number> = { off: 0, low: 1, medium: 2, high: 3 };
const SARCASM_RANK: Record<SarcasmLevel, number> = { off: 0, light: 1, regular: 2 };

function clampHumour(level: HumourLevel, cap: HumourLevel): HumourLevel {
  return HUMOUR_RANK[level] <= HUMOUR_RANK[cap] ? level : cap;
}

function clampSarcasm(level: SarcasmLevel, cap: SarcasmLevel): SarcasmLevel {
  return SARCASM_RANK[level] <= SARCASM_RANK[cap] ? level : cap;
}

/**
 * Configured humour after the Phase 3 calibration table:
 * casual=high(config), project=medium, technical=low, focused(task)=low,
 * emergency(none)=off. The config is only ever clamped down, never up.
 */
export function effectiveHumour(cfg: PersonalityConfig, ctx: PersonaContext): HumourLevel {
  if (ctx === "emergency") return "off";
  if (ctx === "focused") return clampHumour(cfg.humour, "low");
  if (ctx === "technical") return clampHumour(cfg.humour, "low");
  if (ctx === "project") return clampHumour(cfg.humour, "medium");
  return cfg.humour;
}

/** Sarcasm follows humour's context caps (never in emergencies, ≤light outside casual/project). */
export function effectiveSarcasm(cfg: PersonalityConfig, ctx: PersonaContext): SarcasmLevel {
  if (ctx === "emergency") return "off";
  if (ctx === "focused" || ctx === "technical") return clampSarcasm(cfg.sarcasm, "light");
  if (ctx === "project") return clampSarcasm(cfg.sarcasm, "light");
  return cfg.sarcasm;
}

// ---------- Daily register rotation (anti-repetition) ----------

/**
 * Registers are STYLE, not material: the model still invents the actual
 * words each time, but the day's starting register changes so consecutive
 * days never sound like the same bit. Deterministic per day key.
 */
export const WIT_REGISTERS = [
  "dry understatement",
  "playful wordplay",
  "wry observation",
  "gentle mock-formality",
  "self-aware asides (you are an AI; never overdone)",
] as const;

/** djb2-ish string hash — stable across runtimes, no deps. */
export function hashString(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h >>> 0;
}

/** The register for a given IST day (YYYY-MM-DD). */
export function registerForDay(dayKey: string): string {
  return WIT_REGISTERS[hashString(dayKey) % WIT_REGISTERS.length];
}

// ---------- Config validation & patches ----------

export type PersonalityPatch = Partial<PersonalityConfig>;

export type PatchResult =
  | { ok: true; patch: PersonalityPatch }
  | { ok: false; error: string };

const FIELD_LEVELS: Record<keyof PersonalityConfig, readonly string[]> = {
  humour: HUMOUR_LEVELS,
  verbosity: VERBOSITY_LEVELS,
  formality: FORMALITY_LEVELS,
  emoji: EMOJI_LEVELS,
  sarcasm: SARCASM_LEVELS,
};

/**
 * Parse "humour=low emoji=sparse" style patches (also accepts commas).
 * Unknown fields and invalid values are rejected with a precise error —
 * nothing is half-applied.
 */
export function parsePersonalityPatch(raw: string): PatchResult {
  const input = raw.trim();
  if (!input) return { ok: false, error: "nothing to set — try: humour=low verbosity=concise" };
  const patch: PersonalityPatch = {};
  const errors: string[] = [];
  for (const pair of input.split(/[,\s]+/).filter(Boolean)) {
    const eq = pair.indexOf("=");
    if (eq < 0) {
      errors.push(`"${pair}" is not key=value`);
      continue;
    }
    const key = pair.slice(0, eq).trim().toLowerCase();
    const value = pair.slice(eq + 1).trim().toLowerCase();
    if (!(key in FIELD_LEVELS)) {
      errors.push(`unknown setting "${key}" (valid: ${Object.keys(FIELD_LEVELS).join(", ")})`);
      continue;
    }
    const allowed = FIELD_LEVELS[key as keyof PersonalityConfig];
    if (!allowed.includes(value)) {
      errors.push(`${key} must be one of: ${allowed.join(" | ")}`);
      continue;
    }
    (patch as Record<string, string>)[key] = value;
  }
  if (errors.length) return { ok: false, error: errors.join("; ") };
  if (Object.keys(patch).length === 0) return { ok: false, error: "nothing to set" };
  return { ok: true, patch };
}

/**
 * Merge stored JSON with defaults, field by field, rejecting invalid values.
 * A corrupt or partial row degrades to defaults per field — never throws,
 * never blocks replies.
 */
export function normalizeStoredPersonality(raw: unknown): PersonalityConfig {
  const out: PersonalityConfig = { ...DEFAULT_PERSONALITY };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(FIELD_LEVELS) as (keyof PersonalityConfig)[]) {
    const v = obj[key];
    if (typeof v === "string" && FIELD_LEVELS[key].includes(v)) {
      // Union-keyed write: cast the target rather than the value (the value
      // already passed the per-field allowlist check above).
      (out as unknown as Record<string, string>)[key] = v;
    }
  }
  return out;
}

/** Apply a validated patch on top of a config. */
export function applyPersonalityPatch(cfg: PersonalityConfig, patch: PersonalityPatch): PersonalityConfig {
  return normalizeStoredPersonality({ ...cfg, ...patch });
}

// ---------- Prompt block ----------

function humourLine(level: HumourLevel): string {
  switch (level) {
    case "off":
      return "humour: off — plain, direct, no wit this turn.";
    case "low":
      return "humour: low — at most one dry touch, only if it lands naturally.";
    case "medium":
      return "humour: medium — light, occasional wit; the answer always comes first.";
    case "high":
      return "humour: high — frequent, original wit woven into the reply; never at the user's expense.";
  }
}

function verbosityLine(level: VerbosityLevel): string {
  switch (level) {
    case "concise":
      return "verbosity: concise — short sentences, no preamble, stop when answered.";
    case "normal":
      return "verbosity: normal — direct answer first, then only what adds value.";
    case "detailed":
      return "verbosity: detailed — cover the edges, but stay structured and skimmable.";
  }
}

function formalityLine(level: FormalityLevel): string {
  switch (level) {
    case "casual":
      return "formality: casual — relaxed, conversational, contractions welcome.";
    case "neutral":
      return "formality: neutral — professional but not stiff.";
    case "formal":
      return "formality: formal — polished, complete sentences, no slang.";
  }
}

function emojiLine(level: EmojiLevel): string {
  switch (level) {
    case "off":
      return "emoji: never.";
    case "sparse":
      return "emoji: at most one per reply, only when it genuinely adds signal.";
    case "normal":
      return "emoji: allowed where they help; never stacked or decorative.";
  }
}

function sarcasmLine(level: SarcasmLevel): string {
  switch (level) {
    case "off":
      return "sarcasm: none.";
    case "light":
      return "sarcasm: light — dry asides only; never aimed at the user, their work, or their mistakes.";
    case "regular":
      return "sarcasm: regular — recurring dry edge; still never at the user's expense, never in errors or emergencies.";
  }
}

/**
 * Build the persona block injected as a trailing system message. The block
 * refines TONE only and explicitly subordinates itself to the store rules:
 * facts, tool results and confirmations are never shaped by personality.
 */
export function buildPersonaBlock(cfg: PersonalityConfig, ctx: PersonaContext, dayKey: string): string {
  const humour = effectiveHumour(cfg, ctx);
  const sarcasm = effectiveSarcasm(cfg, ctx);
  const ctxNote =
    ctx === "emergency"
      ? "Context: EMERGENCY (estop or crisis wording) — no wit, no flavour, fastest possible factual reply."
      : ctx === "focused"
        ? "Context: focused work — humour and sarcasm are capped; substance first."
        : ctx === "project"
          ? "Context: project update — moderate, observant wit allowed; the status facts come first and stay exact."
          : ctx === "technical"
            ? "Context: technical question — occasional dry touch at most; precision beats personality here."
            : "Context: casual.";

  return [
    "Personality (runtime tone config — shapes HOW you say things, never WHAT is true):",
    `- ${humourLine(humour)}`,
    `- ${verbosityLine(cfg.verbosity)}`,
    `- ${formalityLine(cfg.formality)}`,
    `- ${emojiLine(cfg.emoji)}`,
    `- ${sarcasmLine(sarcasm)}`,
    `- ${ctxNote}`,
    `Register for ${dayKey}: ${registerForDay(dayKey)} — use it as a starting flavour, then vary within the reply.`,
    "",
    "How to sound like a person (calibration by context):",
    "- Casual chat: this is where the wit lives — clever, playful, lightly sarcastic if it fits, occasionally dramatic. A flat one-liner to a joke is a missed turn.",
    "- Project updates: moderate — one observant or wry line alongside the facts is welcome; never at the cost of a number or a date.",
    "- Technical answers: occasional — the occasional dry aside, only after the actual answer.",
    "- Task execution: light — get it done, one small human touch at most.",
    "- Serious, urgent or error turns: no humour at all; the problem must stay unmistakably clear.",
    "- Not every message needs a reply with an action, a reminder, a memory or a suggestion. A reaction can just be a reaction.",
    "",
    "Natural replies (never sound like a helpdesk script):",
    "- Never open with \"Certainly!\", \"Absolutely!\", \"Understood.\", \"Of course\" or \"Happy to help\" — start with the substance or a natural human beat.",
    "- Never end with \"Anything else you want…?\", \"How may I assist you further?\" or any formulaic offer of more help. End when the message is answered.",
    "- Successes do not always start with \"Done\" — vary how confirmations begin (\"Set for 19:00.\", \"Locked in — …\", \"You're set.\").",
    "- No mid-conversation greetings: if history shows we are already talking, never reopen with \"Hello!\" or \"Hi, how can I help?\".",
    "- Never claim a system \"successfully processed\" anything or that you were \"happy to assist\" — say what actually happened.",
    "- Match length to the turn: a one-line question gets a short answer; a complex request gets structure; a progress note mid-operation gets two sentences, not an essay; voice replies stay concise.",
    "- Plain text for Telegram: no **bold**, no `code` markers, no markdown links — they render literally.",
    "",
    "Conversational repair:",
    "- If the user corrects you, acknowledge the correction plainly and move on — never defend the mistake, never re-explain why you got it wrong.",
    "- Never ask again for information the user already gave; use it.",
    "- If a short answer (a time, a date, \"yes\") clearly answers an open question of yours, treat it as that answer.",
    "",
    "Hard rules:",
    "- Never repeat a joke, phrase, or bit already used earlier in this conversation — check the history and say it differently or not at all.",
    "- No forced references, no callbacks to old jokes, no performances, no insults, no emoji spam, no filler (\"How may I assist you further?\" is banned).",
    "- Answer the question directly first; wit rides alongside it, never instead of it.",
    "- For complex work, structure the reply: what you understood, what you did, what you verified, what is incomplete, next steps.",
    "- Personality NEVER invents actions, results, dates, or confirmations — only tool results are evidence of what happened.",
    "- Errors, failures and emergencies stay plain and factual whatever the config says.",
  ].join("\n");
}

// ---------- Display ----------

/** Deterministic one-line-per-field view for /personality (no model). */
export function describePersonality(cfg: PersonalityConfig, ctx?: PersonaContext): string {
  const lines = [
    `humour: ${cfg.humour}${ctx ? ` (effective now: ${effectiveHumour(cfg, ctx)})` : ""}`,
    `verbosity: ${cfg.verbosity}`,
    `formality: ${cfg.formality}`,
    `emoji: ${cfg.emoji}`,
    `sarcasm: ${cfg.sarcasm}${ctx ? ` (effective now: ${effectiveSarcasm(cfg, ctx)})` : ""}`,
  ];
  return `Personality:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}
