// ORBIT 4.0 Phase 1 — Telegram voice-note pipeline (pure logic, unit-tested).
//
// Design rules (spec):
// - Swappable STT: everything downstream talks to the `Transcriber`
//   interface. The Workers AI whisper adapter is one implementation,
//   never the contract — Groq/OpenAI/local can replace it without
//   touching validation, outcome rules, or the webhook.
// - Audio bytes are transient: validate → download → transcribe → discard.
//   Nothing in this module persists raw audio (voice_notes stores metadata
//   and transcript only).
// - Never treat an uncertain transcript as an explicit fact: outcome rules
//   fail closed on empty/unintelligible audio, and the model's prompt
//   requires confirming heard dates before they become deadlines.

export const MAX_VOICE_BYTES = 10 * 1024 * 1024; // Telegram getFile cap is 20 MB; we stop at 10
export const MAX_VOICE_DURATION_SEC = 15 * 60; // 15 minutes
export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

// Telegram voice notes are ogg/opus; uploaded audio varies by client.
export const ALLOWED_MIME = new Set([
  "audio/ogg",
  "audio/opus",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/wav",
  "audio/x-wav",
  "audio/flac",
  "audio/webm",
]);

export interface VoiceFileRef {
  file_id: string;
  file_unique_id: string;
  duration?: number; // seconds — always present on voice notes
  mime_type?: string;
  file_size?: number;
}

export type VoiceRejectReason =
  | "sender_not_allowed"
  | "chat_not_private"
  | "unsupported_mime"
  | "too_large"
  | "too_long"
  | "missing_file_id";

export interface VoiceValidation {
  ok: boolean;
  reason?: VoiceRejectReason;
  detail?: string;
}

/** Strip RFC 2046 parameters ("audio/ogg; codecs=opus" → "audio/ogg"). */
export function normalizeMime(mime?: string): string | undefined {
  if (!mime) return undefined;
  const base = mime.split(";")[0].trim().toLowerCase();
  return base || undefined;
}

/**
 * Validate a Telegram voice/audio file before any network work.
 * Size and duration reported by Telegram are advisory — the real byte count
 * is re-checked after download (file_size can understate).
 */
export function validateVoiceFile(
  file: VoiceFileRef,
  opts: { senderAllowed: boolean; privateChat: boolean; maxBytes?: number; maxDurationSec?: number },
): VoiceValidation {
  if (!opts.senderAllowed) return { ok: false, reason: "sender_not_allowed" };
  if (!opts.privateChat) return { ok: false, reason: "chat_not_private" };
  if (!file.file_id || !file.file_unique_id) {
    return { ok: false, reason: "missing_file_id", detail: "file_id and file_unique_id are required" };
  }
  const mime = normalizeMime(file.mime_type);
  // Missing mime is tolerated (older clients omit it) — size/duration still guard.
  if (mime && !ALLOWED_MIME.has(mime)) return { ok: false, reason: "unsupported_mime", detail: mime };
  const maxBytes = opts.maxBytes ?? MAX_VOICE_BYTES;
  if (typeof file.file_size === "number" && file.file_size > maxBytes) {
    return { ok: false, reason: "too_large", detail: `${file.file_size} > ${maxBytes}` };
  }
  const maxDuration = opts.maxDurationSec ?? MAX_VOICE_DURATION_SEC;
  if (typeof file.duration === "number" && file.duration > maxDuration) {
    return { ok: false, reason: "too_long", detail: `${file.duration}s > ${maxDuration}s` };
  }
  return { ok: true };
}

/** User-facing rejection message, or null for silent rejections. */
export function rejectionReply(reason: VoiceRejectReason, detail?: string): string | null {
  switch (reason) {
    case "unsupported_mime":
      return `I can't transcribe that audio type (${detail ?? "unknown"}). Send a normal voice note, or type your message.`;
    case "too_large":
      return "That voice note is over the 10 MB limit. Send a shorter one, or type your message.";
    case "too_long":
      return "That recording is over 15 minutes. Send a shorter voice note, or type your message.";
    case "missing_file_id":
      return "I couldn't read that voice note's file info. Try sending it again.";
    case "sender_not_allowed":
    case "chat_not_private":
      return null; // never acknowledge strangers or group traffic
  }
}

// ---------- STT provider interface (swappable) ----------

export interface TranscriptSegment {
  avg_logprob?: number; // per-segment confidence (log scale, closer to 0 = better)
  compression_ratio?: number; // >~2.4 signals repetition/hallucination
  no_speech_prob?: number;
  start?: number; // seconds — used to weight the mean
  end?: number;
}

export interface TranscriptResult {
  text: string;
  language?: string;
  /** Provider's confidence in `language` (0..1), when it reports one. */
  languageProbability?: number;
  durationSec?: number; // original audio duration
  durationAfterVadSec?: number; // after VAD — ratio vs duration = speech share
  wordCount?: number;
  segments?: TranscriptSegment[];
}

export interface Transcriber {
  transcribe(audio: ArrayBuffer, opts?: { mime?: string }): Promise<TranscriptResult>;
}

/** Structural subset of Cloudflare's Ai binding — lets tests inject a fake. */
export interface AiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const CHUNK = 0x8000; // 32K — avoids blowing the call stack on big buffers
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Workers AI whisper adapter. Audio goes in as base64 (the schema's
 * documented input), transcript + detected language + quality metadata come
 * out. Zero data retention on Cloudflare's side; billed against the free
 * neuron pool, separate from the OpenRouter LLM budget.
 *
 * Preprocessing (ORBIT 5.0 Phase 3, conservative — model-side only, no bytes
 * are rewritten or stored):
 * - `vad_filter: true` — drops silence the transcriber would otherwise fill
 *   with a hallucinated sentence ("Thank you."); also yields
 *   `duration_after_vad`, a confidence signal. Default is false server-side,
 *   so this is opt-in.
 * - `condition_on_previous_text: false` — one bad segment must not steer the
 *   rest of the transcript (default true is the hallucination-loop setting).
 * Everything else stays at model defaults until a benchmark says otherwise
 * (docs/voice-diagnosis.md §5).
 */
export function createWorkersAiWhisper(ai: AiRunner, model: string = WHISPER_MODEL): Transcriber {
  return {
    async transcribe(audio: ArrayBuffer): Promise<TranscriptResult> {
      const out = (await ai.run(model, {
        audio: arrayBufferToBase64(audio),
        task: "transcribe",
        vad_filter: true,
        condition_on_previous_text: false,
        // language intentionally omitted: whisper auto-detects, which is what
        // we want for English/Hindi/Hinglish code-mixing in one recording.
      })) as {
        text?: string;
        word_count?: number;
        transcription_info?: {
          language?: string;
          language_probability?: number;
          duration?: number;
          duration_after_vad?: number;
        };
        segments?: Array<{
          avg_logprob?: number;
          compression_ratio?: number;
          no_speech_prob?: number;
          start?: number;
          end?: number;
        }>;
      };
      if (typeof out?.text !== "string") throw new Error("whisper: response missing text");
      const info = out.transcription_info;
      return {
        text: out.text,
        language: info?.language,
        languageProbability: typeof info?.language_probability === "number" ? info.language_probability : undefined,
        durationSec: typeof info?.duration === "number" ? info.duration : undefined,
        durationAfterVadSec: typeof info?.duration_after_vad === "number" ? info.duration_after_vad : undefined,
        wordCount: typeof out.word_count === "number" ? out.word_count : undefined,
        segments: Array.isArray(out.segments)
          ? out.segments.map((s) => ({
              avg_logprob: typeof s.avg_logprob === "number" ? s.avg_logprob : undefined,
              compression_ratio: typeof s.compression_ratio === "number" ? s.compression_ratio : undefined,
              no_speech_prob: typeof s.no_speech_prob === "number" ? s.no_speech_prob : undefined,
              start: typeof s.start === "number" ? s.start : undefined,
              end: typeof s.end === "number" ? s.end : undefined,
            }))
          : undefined,
      };
    },
  };
}

// ---------- Transcript outcome rules (fail closed) ----------

export type TranscriptOutcome =
  | { proceed: true; text: string; language?: string }
  | { proceed: false; reply: string; detail: string };

/**
 * Decide what happens after transcription. A transcript only reaches the
 * LLM pipeline if it contains actual words; silence, noise, and pure
 * punctuation get a friendly dead-end (no LLM call, no hallucinated capture).
 */
export function transcriptionOutcome(result: TranscriptResult | null): TranscriptOutcome {
  if (!result) {
    return {
      proceed: false,
      reply: "Sorry — I couldn't transcribe that voice note. Please try again, or type your message.",
      detail: "transcription_failed",
    };
  }
  const text = result.text.trim();
  if (!text || !/[\p{L}\p{N}]/u.test(text)) {
    return {
      proceed: false,
      reply: "I heard the voice note but couldn't make out any words. Try again, or type your message.",
      detail: "empty_transcript",
    };
  }
  return { proceed: true, text, language: result.language };
}

/**
 * Wrap a transcript for the shared message pipeline. The marker tells the
 * model (and future history reads) that this input is an uncertain
 * dictation — the prompt's voice rules key off it. The confidence segment
 * (ORBIT 5.0) is what the deterministic write gate reads back.
 */
export function wrapTranscript(text: string, language?: string, confidence?: ConfidenceTier): string {
  const lang = language ? ` (${language})` : "";
  const conf = confidence ? ` (confidence: ${confidence})` : "";
  return `[voice message${lang}${conf} — automatic transcript, may contain errors]\n${text}`;
}

// ---------- Confidence tiers (ORBIT 5.0 Phase 3) ----------
//
// Whisper reports per-segment quality metadata; v4 threw it away. The tier
// is computed from it and enforced deterministically: a `low` transcript may
// still chat (read-only tools run), but it cannot change any data until the
// user confirms the wording. Anchors from vendor guidance: avg_logprob
// ≈ -0.1 is "very high confidence", ≤ -0.5 may indicate issues; healthy
// compression_ratio sits near 1.7 and the model's hallucination filter
// defaults to 2.4.

export type ConfidenceTier = "high" | "medium" | "low";

export const CONF_LOGP_LOW = -1.2; // maps to score 0
export const CONF_LOGP_HIGH = -0.25; // maps to score 1
export const CONF_COMPRESSION_WARN = 2.4; // model's own hallucination threshold
export const CONF_COMPRESSION_PENALTY = 0.2;
export const CONF_SILENT_RATIO = 0.35; // VAD kept under this share of the audio
export const CONF_SILENT_PENALTY = 0.15;
export const CONF_HIGH_MIN = 0.65;
export const CONF_MEDIUM_MIN = 0.35;

/**
 * Classify a transcript's confidence from provider metadata.
 * Returns undefined when there is no segment metadata to judge (callers
 * treat that as medium — never block on information we do not have).
 */
export function classifyConfidence(result: TranscriptResult): ConfidenceTier | undefined {
  const segs = (result.segments ?? []).filter(
    (s) => typeof s.avg_logprob === "number" && Number.isFinite(s.avg_logprob),
  );
  if (segs.length === 0) return undefined;
  let num = 0;
  let den = 0;
  for (const s of segs) {
    const span = typeof s.start === "number" && typeof s.end === "number" && s.end > s.start ? s.end - s.start : 1;
    num += (s.avg_logprob as number) * span;
    den += span;
  }
  let base = (num / den - CONF_LOGP_LOW) / (CONF_LOGP_HIGH - CONF_LOGP_LOW);
  base = Math.min(1, Math.max(0, base));
  const worstCompression = segs.reduce(
    (m, s) => (typeof s.compression_ratio === "number" && s.compression_ratio > m ? s.compression_ratio : m),
    0,
  );
  if (worstCompression >= CONF_COMPRESSION_WARN) base -= CONF_COMPRESSION_PENALTY;
  const { durationSec, durationAfterVadSec } = result;
  if (typeof durationSec === "number" && durationSec > 0 && typeof durationAfterVadSec === "number") {
    if (durationAfterVadSec / durationSec < CONF_SILENT_RATIO) base -= CONF_SILENT_PENALTY;
  }
  if (base >= CONF_HIGH_MIN) return "high";
  if (base >= CONF_MEDIUM_MIN) return "medium";
  return "low";
}

// ---------- Language display gating (ORBIT 5.0 Phase 3) ----------
//
// Whisper labels EVERY utterance confidently, including "ok" and "hmm"
// (Mark-LVIII documents the resulting flapping). We stay stateless — the
// label is display-only — but we only show a guess we can justify: real
// probability AND enough words to mean something. The raw language is still
// stored on the row for audit; only the marker label is gated.

export const LANG_MIN_PROBABILITY = 0.65;
export const LANG_MIN_CHARS = 12;

export function displayLanguage(result: TranscriptResult): string | undefined {
  const lang = result.language?.trim();
  if (!lang) return undefined;
  const prob = result.languageProbability;
  // No probability reported (older fakes/providers): keep v4 behaviour and
  // show the label. Present but weak, or a one-word utterance: omit.
  if (typeof prob === "number" && (prob < LANG_MIN_PROBABILITY || result.text.trim().length < LANG_MIN_CHARS)) {
    return undefined;
  }
  return lang;
}

// ---------- Voice marker round-trip ----------

const VOICE_MARKER_RE =
  /^\[voice message(?: \(([A-Za-z-]{2,8})\))?(?: \(confidence: (high|medium|low)\))? — automatic transcript, may contain errors\]\n?/;

export interface VoiceMarker {
  language?: string;
  confidence?: ConfidenceTier;
}

/** Read back what `wrapTranscript` wrote. Null for non-voice messages. */
export function parseVoiceMarker(text: string): VoiceMarker | null {
  const m = VOICE_MARKER_RE.exec(text);
  if (!m) return null;
  return { language: m[1] || undefined, confidence: (m[2] as ConfidenceTier | undefined) || undefined };
}

// ---------- Deterministic write gate (ORBIT 5.0 Phase 3) ----------
//
// Lives inside the SHARED tool loop: text carries no marker and is never
// gated; a low-confidence voice transcript may run read-only tools so casual
// chat still works, but every write is blocked with instructions for the
// model to ask for confirmation. The confirmation arrives as a normal
// message (no marker → gate open) and only then does the action execute.

export const READ_ONLY_VOICE_TOOLS: ReadonlySet<string> = new Set([
  "search_records",
  "list_records",
  "get_task",
  "list_reminders",
  "search_schedules",
  "get_plan",
  "project_detail",
  "list_memory",
  "fetch_url",
  "fetch_rss",
  "github_lookup",
]);

export function voiceToolGate(
  confidence: ConfidenceTier | undefined,
  toolName: string,
): { allowed: boolean; blockedOutput?: string } {
  if (confidence !== "low") return { allowed: true };
  if (READ_ONLY_VOICE_TOOLS.has(toolName)) return { allowed: true };
  return {
    allowed: false,
    blockedOutput:
      `blocked: ${toolName} was not run — this message is a low-confidence voice transcript and ` +
      "cannot change data. Do NOT retry this tool or work around the block. Tell the user you " +
      "misheard (quote what you understood), and ask them to confirm the exact wording with a " +
      "typed reply or to re-record. Only run the tool after they confirm.",
  };
}

// ---------- Small async helper ----------

/** Retry a flaky operation (Telegram download, STT call) a bounded number of times. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 2, delayMs = 250): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1 && delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr;
}
