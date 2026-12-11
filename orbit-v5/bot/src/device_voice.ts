// ORBIT 4.0 Phase 6 — desktop voice pipeline (pure logic, unit-tested).
//
// Design rules (spec):
// - Reuses Phase 1's `Transcriber`/outcome rules — this module adds only what
//   the device transport needs: WAV duration parsing, utterance validation,
//   idempotent response shaping, and reply capture for speech.
// - Audio bytes are transient: validated → transcribed → discarded. The
//   device_voice row keeps metadata, transcript and the captured reply (so an
//   idempotent retry can re-speak it) — never the audio itself.
// - Reply capture uses AsyncLocalStorage (nodejs_compat is on by default for
//   compatibility dates ≥ 2026-08-04, ours is 2026-12-04): the voice endpoint
//   observes every sendText without threading a parameter through
//   handleMessage's 45 return sites, and stays correct when a Telegram
//   request interleaves with a voice request.

import { AsyncLocalStorage } from "node:async_hooks";
import { ALLOWED_MIME, normalizeMime } from "./voice";

export const MAX_DEVICE_VOICE_BYTES = 5 * 1024 * 1024; // 16 kHz mono 16-bit ≈ 32 KB/s → 60 s ≈ 1.9 MB
export const MAX_DEVICE_VOICE_SEC = 60;
export const MAX_STORED_REPLY_CHARS = 2000;
export const MAX_SPEECH_CHARS = 250; // spoken-reply budget (~25 s of speech)
// Signal-energy floor: whisper hallucinates on silence ("Thank you."), which
// would burn an LLM call and speak a phantom reply. Normal speech peaks well
// above 0.05; digital silence is exactly 0. Measurable only for PCM WAV —
// non-WAV payloads skip the gate (the desktop always sends WAV).
export const MIN_PCM_PEAK = 0.005;
export const DEVICE_UTTERANCE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

// ---------- WAV parsing ----------

interface WavInfo {
  byteRate: number;
  formatTag: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number; // clamped to the bytes actually present (truncated streams)
}

/** Walk RIFF chunks for `fmt ` and `data`; null for anything unmeasurable. */
function walkWav(bytes: ArrayBuffer): WavInfo | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes);
  if (view.getUint32(0, false) !== 0x52494646) return null; // "RIFF"
  if (view.getUint32(8, false) !== 0x57415645) return null; // "WAVE"
  let offset = 12;
  let byteRate = 0;
  let formatTag = 0;
  let bitsPerSample = 0;
  let dataSize: number | null = null;
  let dataOffset = -1;
  while (offset + 8 <= bytes.byteLength) {
    const id = view.getUint32(offset, false);
    const size = view.getUint32(offset + 4, true);
    if (id === 0x666d7420) {
      // "fmt ": tag@+8 ch@+10 rate@+12 byteRate@+16 align@+20 bits@+22
      if (offset + 24 > bytes.byteLength) return null;
      formatTag = view.getUint16(offset + 8, true);
      byteRate = view.getUint32(offset + 16, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (id === 0x64617461) {
      // "data"
      dataSize = size;
      dataOffset = offset + 8;
      break;
    }
    if (size > bytes.byteLength) return null; // corrupt chunk size
    const advance = 8 + size + (size % 2); // chunks are word-aligned
    if (advance < 8) return null; // guard against a zero-size infinite loop
    offset += advance;
  }
  if (!byteRate || byteRate <= 0 || dataOffset < 0 || dataSize === null) return null;
  const remaining = bytes.byteLength - dataOffset;
  return {
    byteRate,
    formatTag,
    bitsPerSample,
    dataOffset,
    dataSize: dataSize > remaining ? remaining : dataSize,
  };
}

/**
 * Duration of a PCM WAV from its RIFF headers. Returns null for anything we
 * can't measure — callers must then fall back to the advisory header or
 * reject (fail closed; never guess a duration we cannot verify).
 */
export function parseWavDurationSec(bytes: ArrayBuffer): number | null {
  const info = walkWav(bytes);
  if (!info) return null;
  const sec = info.dataSize / info.byteRate;
  if (!Number.isFinite(sec) || sec <= 0) return null;
  return sec;
}

/** Peak absolute sample of a 16-bit PCM WAV, normalised to 0..1. Null when
 * the payload isn't measurable PCM16 (other formats skip the energy gate). */
export function wavPeakAmplitude(bytes: ArrayBuffer): number | null {
  const info = walkWav(bytes);
  if (!info || info.formatTag !== 1 || info.bitsPerSample !== 16) return null;
  if (info.dataSize < 2) return null;
  const view = new DataView(bytes);
  const end = info.dataOffset + info.dataSize;
  let peak = 0;
  for (let o = info.dataOffset; o + 1 < end; o += 2) {
    const s = Math.abs(view.getInt16(o, true));
    if (s > peak) peak = s;
    if (peak >= 32767) break;
  }
  return peak / 32768;
}

// ---------- Utterance validation (fail closed) ----------

export interface DeviceUtteranceInput {
  utteranceId: string;
  bytes: ArrayBuffer;
  contentType?: string | null;
  advisorySec?: number | null;
}

export type DeviceUtteranceValidation =
  | { ok: true; durationSec: number }
  | { ok: false; status: number; detail: string; reply: string };

export function validateDeviceUtterance(input: DeviceUtteranceInput): DeviceUtteranceValidation {
  if (!DEVICE_UTTERANCE_RE.test(input.utteranceId)) {
    return {
      ok: false,
      status: 400,
      detail: "bad utterance id",
      reply: "That recording had an invalid id — try again.",
    };
  }
  const mime = normalizeMime(input.contentType ?? undefined);
  if (!mime || !ALLOWED_MIME.has(mime)) {
    return {
      ok: false,
      status: 400,
      detail: `unsupported mime: ${mime ?? "missing"}`,
      reply: "I can't read that audio type — record a standard WAV and try again.",
    };
  }
  if (input.bytes.byteLength === 0) {
    return { ok: false, status: 400, detail: "empty recording", reply: "That recording was empty — try again." };
  }
  if (input.bytes.byteLength > MAX_DEVICE_VOICE_BYTES) {
    return {
      ok: false,
      status: 400,
      detail: `too_large: ${input.bytes.byteLength} > ${MAX_DEVICE_VOICE_BYTES}`,
      reply: "That recording was over the size limit — keep it under a minute.",
    };
  }
  // Prefer the server-measured WAV duration; fall back to the client's
  // advisory header (still bounded by the byte cap above).
  let durationSec = parseWavDurationSec(input.bytes);
  if (durationSec === null) {
    const advisory = input.advisorySec;
    if (typeof advisory === "number" && Number.isFinite(advisory) && advisory > 0) {
      durationSec = advisory;
    } else {
      return {
        ok: false,
        status: 400,
        detail: "unreadable duration",
        reply: "I couldn't read that recording's duration — try recording again.",
      };
    }
  }
  if (durationSec > MAX_DEVICE_VOICE_SEC) {
    return {
      ok: false,
      status: 400,
      detail: `too_long: ${durationSec.toFixed(1)}s > ${MAX_DEVICE_VOICE_SEC}s`,
      reply: `That recording was ${Math.round(durationSec)} seconds — keep it under ${MAX_DEVICE_VOICE_SEC}.`,
    };
  }
  // Energy gate: an empty/inaudible press must fail here, before whisper can
  // hallucinate a transcript and before any LLM call happens.
  const peak = wavPeakAmplitude(input.bytes);
  if (peak !== null && peak < MIN_PCM_PEAK) {
    return {
      ok: false,
      status: 400,
      detail: `too_quiet: peak ${peak.toFixed(4)} < ${MIN_PCM_PEAK}`,
      reply: "I didn't hear anything — hold the key, speak, then release.",
    };
  }
  return { ok: true, durationSec };
}

// ---------- Reply shaping ----------

/** Join captured sendText calls into one stored reply, bounded for D1. */
export function joinReplies(replies: string[]): string {
  const joined = replies
    .map((r) => r.trim())
    .filter(Boolean)
    .join("\n\n");
  if (joined.length <= MAX_STORED_REPLY_CHARS) return joined;
  return `${joined.slice(0, MAX_STORED_REPLY_CHARS)}…`;
}

/**
 * Cut a reply down to a speakable length on a sentence or word boundary —
 * TTS of a long /export dump would run for minutes; the full text is already
 * on Telegram.
 */
export function truncateForSpeech(text: string, max = MAX_SPEECH_CHARS): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastSentence > max * 0.5) return cut.slice(0, lastSentence + 1);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > max * 0.5) return `${cut.slice(0, lastSpace)}…`;
  return `${cut}…`;
}

/** Parse a device_voice.task_ids cell (JSON array) defensively. */
export function parseStoredTaskIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
  } catch {
    return [];
  }
}

// ---------- Reply capture (AsyncLocalStorage) ----------

const replyStore = new AsyncLocalStorage<string[]>();

/**
 * Called by sendText for every outbound reply. No-op outside a capture run,
 * so the Telegram path is unchanged and concurrent requests cannot cross-talk.
 */
export function recordReply(text: string): void {
  const store = replyStore.getStore();
  if (store) store.push(text);
}

/** Run `fn` with reply capture; returns its value plus every reply produced. */
export async function withReplyCapture<T>(fn: () => Promise<T>): Promise<{ value: T; replies: string[] }> {
  const replies: string[] = [];
  const value = await replyStore.run(replies, fn);
  return { value, replies };
}
