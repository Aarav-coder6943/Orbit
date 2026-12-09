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

export interface TranscriptResult {
  text: string;
  language?: string;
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
 * documented input), transcript + detected language come out. Zero data
 * retention on Cloudflare's side; billed against the free neuron pool,
 * separate from the OpenRouter LLM budget.
 */
export function createWorkersAiWhisper(ai: AiRunner, model: string = WHISPER_MODEL): Transcriber {
  return {
    async transcribe(audio: ArrayBuffer): Promise<TranscriptResult> {
      const out = (await ai.run(model, {
        audio: arrayBufferToBase64(audio),
        task: "transcribe",
        // language intentionally omitted: whisper auto-detects, which is what
        // we want for English/Hindi/Hinglish code-mixing in one recording.
      })) as { text?: string; transcription_info?: { language?: string } };
      if (typeof out?.text !== "string") throw new Error("whisper: response missing text");
      return { text: out.text, language: out.transcription_info?.language };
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
 * dictation — the prompt's voice rules key off it.
 */
export function wrapTranscript(text: string, language?: string): string {
  const lang = language ? ` (${language})` : "";
  return `[voice message${lang} — automatic transcript, may contain errors]\n${text}`;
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
