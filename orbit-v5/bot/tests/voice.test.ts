// Tests for the voice pipeline (ORBIT 4.0 Phase 1) — pure logic only.
// The Transcriber is faked; no network, no D1, no Workers AI.

import { describe, it, expect } from "vitest";
import {
  validateVoiceFile,
  rejectionReply,
  transcriptionOutcome,
  wrapTranscript,
  createWorkersAiWhisper,
  normalizeMime,
  arrayBufferToBase64,
  base64ToArrayBuffer,
  withRetry,
  classifyConfidence,
  displayLanguage,
  parseVoiceMarker,
  voiceToolGate,
  READ_ONLY_VOICE_TOOLS,
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_SEC,
  WHISPER_MODEL,
  LANG_MIN_PROBABILITY,
  LANG_MIN_CHARS,
  type AiRunner,
  type TranscriptResult,
  type VoiceFileRef,
} from "../src/voice";

const voice = (over: Partial<VoiceFileRef> = {}): VoiceFileRef => ({
  file_id: "tg-file-1",
  file_unique_id: "tg-unique-1",
  duration: 5,
  mime_type: "audio/ogg",
  file_size: 48_000,
  ...over,
});

const allow = { senderAllowed: true, privateChat: true };

describe("validateVoiceFile", () => {
  it("accepts a normal private voice note", () => {
    expect(validateVoiceFile(voice(), allow)).toEqual({ ok: true });
  });

  it("rejects senders outside the allowlist (silent)", () => {
    const v = validateVoiceFile(voice(), { ...allow, senderAllowed: false });
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("sender_not_allowed");
    expect(rejectionReply(v.reason!)).toBeNull();
  });

  it("rejects group/non-private chats (silent)", () => {
    const v = validateVoiceFile(voice(), { ...allow, privateChat: false });
    expect(v.reason).toBe("chat_not_private");
    expect(rejectionReply(v.reason!)).toBeNull();
  });

  it("rejects unsupported mime types with detail", () => {
    const v = validateVoiceFile(voice({ mime_type: "video/mp4" }), allow);
    expect(v.reason).toBe("unsupported_mime");
    expect(v.detail).toBe("video/mp4");
    expect(rejectionReply(v.reason!, v.detail)).toContain("video/mp4");
  });

  it("tolerates missing mime (older clients)", () => {
    expect(validateVoiceFile(voice({ mime_type: undefined }), allow).ok).toBe(true);
  });

  it("rejects files over the byte limit (reported size)", () => {
    const v = validateVoiceFile(voice({ file_size: MAX_VOICE_BYTES + 1 }), allow);
    expect(v.reason).toBe("too_large");
    expect(rejectionReply(v.reason!)).toContain("10 MB");
  });

  it("rejects recordings over the duration limit", () => {
    const v = validateVoiceFile(voice({ duration: MAX_VOICE_DURATION_SEC + 1 }), allow);
    expect(v.reason).toBe("too_long");
    expect(rejectionReply(v.reason!)).toContain("15 minutes");
  });

  it("tolerates missing size/duration (audio metadata can be absent)", () => {
    expect(validateVoiceFile(voice({ file_size: undefined, duration: undefined }), allow).ok).toBe(true);
  });

  it("rejects a missing file identity", () => {
    const v = validateVoiceFile(voice({ file_id: "" }), allow);
    expect(v.reason).toBe("missing_file_id");
  });

  it("respects custom limits (testability)", () => {
    expect(validateVoiceFile(voice({ file_size: 2000 }), { ...allow, maxBytes: 1000 }).reason).toBe("too_large");
    expect(validateVoiceFile(voice({ duration: 30 }), { ...allow, maxDurationSec: 20 }).reason).toBe("too_long");
    // Exactly at the limit is fine (only strictly-greater rejects).
    expect(validateVoiceFile(voice({ file_size: 1000, duration: 20 }), { ...allow, maxBytes: 1000, maxDurationSec: 20 }).ok).toBe(true);
  });
});

describe("normalizeMime", () => {
  it("strips codec parameters", () => {
    expect(normalizeMime("audio/ogg; codecs=opus")).toBe("audio/ogg");
  });
  it("lowercases and trims", () => {
    expect(normalizeMime("  AUDIO/MPEG ")).toBe("audio/mpeg");
  });
  it("passes through undefined and empty", () => {
    expect(normalizeMime(undefined)).toBeUndefined();
    expect(normalizeMime("   ")).toBeUndefined();
  });
});

describe("transcriptionOutcome", () => {
  it("fails closed when transcription itself failed (no LLM call)", () => {
    const o = transcriptionOutcome(null);
    expect(o.proceed).toBe(false);
    if (!o.proceed) {
      expect(o.detail).toBe("transcription_failed");
      expect(o.reply).toContain("couldn't transcribe");
    }
  });

  it("rejects an empty transcript", () => {
    const o = transcriptionOutcome({ text: "   " });
    expect(o.proceed).toBe(false);
    if (!o.proceed) expect(o.detail).toBe("empty_transcript");
  });

  it("rejects punctuation-only noise (hallucination guard)", () => {
    const o = transcriptionOutcome({ text: " . . ... " });
    expect(o.proceed).toBe(false);
    if (!o.proceed) expect(o.detail).toBe("empty_transcript");
  });

  it("accepts a real word in any script (Hindi/English/Hinglish)", () => {
    const o = transcriptionOutcome({ text: "  project deadline submit karna hai  " });
    expect(o.proceed).toBe(true);
    if (o.proceed) expect(o.text).toBe("project deadline submit karna hai");
  });

  it("accepts Devanagari-only transcripts", () => {
    expect(transcriptionOutcome({ text: "कल जमा करना है" }).proceed).toBe(true);
  });

  it("carries the detected language through", () => {
    const o = transcriptionOutcome({ text: "hello world", language: "hi" });
    expect(o.proceed).toBe(true);
    if (o.proceed) expect(o.language).toBe("hi");
  });
});

describe("wrapTranscript", () => {
  it("marks the message as an uncertain voice transcript", () => {
    const w = wrapTranscript("submit the report");
    expect(w).toContain("[voice message");
    expect(w).toContain("may contain errors");
    expect(w).toContain("submit the report");
  });

  it("includes the detected language when known", () => {
    expect(wrapTranscript("namaste", "hi")).toContain("(hi)");
    expect(wrapTranscript("namaste")).not.toContain("(");
  });
});

describe("createWorkersAiWhisper", () => {
  const fakeAi = (impl: (model: string, input: Record<string, unknown>) => unknown): AiRunner => ({
    run: async (model, input) => impl(model, input),
  });

  it("calls the documented model with base64 audio and transcribe task", async () => {
    let seenModel = "";
    let seenInput: Record<string, unknown> = {};
    const t = createWorkersAiWhisper(
      fakeAi((m, i) => {
        seenModel = m;
        seenInput = i;
        return { text: "hello", transcription_info: { language: "en" } };
      }),
    );
    const audio = new Uint8Array([1, 2, 3, 4]).buffer;
    const out = await t.transcribe(audio);
    expect(seenModel).toBe(WHISPER_MODEL);
    expect(seenInput.audio).toBe(arrayBufferToBase64(audio));
    expect(seenInput.task).toBe("transcribe");
    expect(seenInput.language).toBeUndefined(); // auto-detect for code-mixing
    expect(out).toEqual({ text: "hello", language: "en" });
  });

  it("passes language through when the provider omits transcription_info", async () => {
    const t = createWorkersAiWhisper(fakeAi(() => ({ text: "plain" })));
    const out = await t.transcribe(new ArrayBuffer(1));
    expect(out.text).toBe("plain");
    expect(out.language).toBeUndefined();
  });

  it("throws when the provider response has no text (never a silent empty)", async () => {
    const t = createWorkersAiWhisper(fakeAi(() => ({})));
    await expect(t.transcribe(new ArrayBuffer(1))).rejects.toThrow("missing text");
  });

  it("propagates provider errors", async () => {
    const t = createWorkersAiWhisper(
      fakeAi(() => {
        throw new Error("model unavailable");
      }),
    );
    await expect(t.transcribe(new ArrayBuffer(1))).rejects.toThrow("model unavailable");
  });
});

describe("base64 helpers", () => {
  it("round-trips small buffers", () => {
    const bytes = new Uint8Array([0, 1, 127, 128, 255]);
    const rt = new Uint8Array(base64ToArrayBuffer(arrayBufferToBase64(bytes.buffer)));
    expect(Array.from(rt)).toEqual(Array.from(bytes));
  });

  it("round-trips buffers larger than one 32K chunk (chunked encoding)", () => {
    const bytes = new Uint8Array(70_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    const rt = new Uint8Array(base64ToArrayBuffer(arrayBufferToBase64(bytes.buffer)));
    expect(rt.length).toBe(bytes.length);
    expect(rt[69_999]).toBe(69_999 % 256);
    expect(rt[32_768]).toBe(32_768 % 256); // chunk boundary
  });
});

describe("withRetry", () => {
  it("returns immediately when the first attempt succeeds", async () => {
    let calls = 0;
    const out = await withRetry(async () => {
      calls++;
      return "ok";
    }, 3, 0);
    expect(out).toBe("ok");
    expect(calls).toBe(1);
  });

  it("retries after a failure and succeeds", async () => {
    let calls = 0;
    const out = await withRetry(async () => {
      calls++;
      if (calls < 2) throw new Error("flake");
      return "recovered";
    }, 2, 0);
    expect(out).toBe("recovered");
    expect(calls).toBe(2);
  });

  it("throws the last error after exhausting attempts", async () => {
    let calls = 0;
    await expect(
      withRetry(async () => {
        calls++;
        throw new Error(`fail ${calls}`);
      }, 3, 0),
    ).rejects.toThrow("fail 3");
    expect(calls).toBe(3);
  });
});

// ---------- ORBIT 5.0 Phase 3: confidence tiers, markers, write gate ----------

const seg = (over: Partial<import("../src/voice").TranscriptSegment> = {}) => ({
  avg_logprob: -0.3,
  compression_ratio: 1.5,
  no_speech_prob: 0.05,
  ...over,
});

describe("classifyConfidence", () => {
  it("rates clean speech high", () => {
    const r: TranscriptResult = { text: "remind me to drink water", segments: [seg(), seg({ start: 2, end: 4 })] };
    expect(classifyConfidence(r)).toBe("high");
  });

  it("rates noisy, repetitive speech low (compression penalty)", () => {
    const r: TranscriptResult = {
      text: "the the the ...",
      segments: [seg({ avg_logprob: -0.8, compression_ratio: 2.9 })],
    };
    expect(classifyConfidence(r)).toBe("low");
  });

  it("penalises audio that is mostly silence", () => {
    const base: TranscriptResult = { text: "ok", segments: [seg({ avg_logprob: -0.85 })] };
    expect(classifyConfidence(base)).toBe("medium"); // -0.85 alone sits just above the line
    const mostlySilence: TranscriptResult = {
      ...base,
      durationSec: 10,
      durationAfterVadSec: 2, // VAD kept 20% of the audio, below the 0.35 share
    };
    expect(classifyConfidence(mostlySilence)).toBe("low"); // penalty tips it over
  });

  it("uses clear boundaries between tiers", () => {
    expect(classifyConfidence({ text: "a", segments: [seg({ avg_logprob: -0.55 })] })).toBe("high");
    expect(classifyConfidence({ text: "a", segments: [seg({ avg_logprob: -0.85 })] })).toBe("medium");
    expect(classifyConfidence({ text: "a", segments: [seg({ avg_logprob: -0.95 })] })).toBe("low");
  });

  it("weights long segments more than short ones", () => {
    const r: TranscriptResult = {
      text: "mostly one bad stretch",
      // the long bad segment dominates the weighted mean, so this is low;
      // equal weighting would have said medium — pins the weighting behaviour.
      segments: [seg({ avg_logprob: -1.0, start: 0, end: 8 }), seg({ avg_logprob: -0.2, start: 8, end: 9 })],
    };
    expect(classifyConfidence(r)).toBe("low");
  });

  it("returns undefined when there is no metadata to judge (never blocks)", () => {
    expect(classifyConfidence({ text: "hello" })).toBeUndefined();
    expect(classifyConfidence({ text: "hello", segments: [{}] })).toBeUndefined();
    expect(classifyConfidence({ text: "hello", segments: [] })).toBeUndefined();
  });
});

describe("displayLanguage", () => {
  it("keeps the label when the provider reports no probability (v4 behaviour)", () => {
    expect(displayLanguage({ text: "hello", language: "en" })).toBe("en");
  });

  it("keeps a probable label on a real utterance", () => {
    expect(
      displayLanguage({ text: "please remind me to call mom", language: "hi", languageProbability: 0.92 }),
    ).toBe("hi");
  });

  it("drops a low-probability guess even on long text", () => {
    expect(
      displayLanguage({
        text: "this is definitely a long English sentence about nothing in particular",
        language: "tr",
        languageProbability: 0.4,
      }),
    ).toBeUndefined();
  });

  it("drops the label on short utterances (the flapping guard)", () => {
    expect(displayLanguage({ text: "ok", language: "en", languageProbability: 0.99 })).toBeUndefined();
    expect(LANG_MIN_PROBABILITY).toBe(0.65);
    expect(LANG_MIN_CHARS).toBe(12);
  });

  it("returns undefined when no language was detected", () => {
    expect(displayLanguage({ text: "hello" })).toBeUndefined();
  });
});

describe("wrapTranscript / parseVoiceMarker round-trip", () => {
  it("recovers language and confidence from a wrapped transcript", () => {
    const wrapped = wrapTranscript("submit homework", "hi", "low");
    expect(parseVoiceMarker(wrapped)).toEqual({ language: "hi", confidence: "low" });
    expect(wrapped.endsWith("\nsubmit homework")).toBe(true);
  });

  it("parses a v4-format marker (no confidence segment) as no confidence", () => {
    const v4 = "[voice message (en) \u2014 automatic transcript, may contain errors]\nhello there";
    expect(parseVoiceMarker(v4)).toEqual({ language: "en", confidence: undefined });
  });

  it("parses a marker without a language", () => {
    expect(parseVoiceMarker(wrapTranscript("hi"))).toEqual({ language: undefined, confidence: undefined });
  });

  it("returns null for typed messages (text is never gated)", () => {
    expect(parseVoiceMarker("capture this: milk is expired")).toBeNull();
    expect(parseVoiceMarker("")).toBeNull();
  });
});

describe("voiceToolGate", () => {
  it("allows everything except low confidence", () => {
    expect(voiceToolGate(undefined, "save_record").allowed).toBe(true);
    expect(voiceToolGate("high", "save_record").allowed).toBe(true);
    expect(voiceToolGate("medium", "update_reminder").allowed).toBe(true);
  });

  it("blocks writes on low confidence and tells the model to confirm, not retry", () => {
    const g = voiceToolGate("low", "save_record");
    expect(g.allowed).toBe(false);
    expect(g.blockedOutput).toContain("save_record");
    expect(g.blockedOutput).toContain("Do NOT retry");
    expect(g.blockedOutput).toContain("confirm");
  });

  it("still allows every read-only tool on low confidence", () => {
    for (const tool of READ_ONLY_VOICE_TOOLS) {
      expect(voiceToolGate("low", tool).allowed).toBe(true);
    }
    expect(READ_ONLY_VOICE_TOOLS.size).toBe(11);
  });

  it("blocks mutating tools even when they are not writes (log_interest)", () => {
    expect(voiceToolGate("low", "log_interest").allowed).toBe(false);
    expect(READ_ONLY_VOICE_TOOLS.has("log_interest")).toBe(false);
  });
});

describe("createWorkersAiWhisper (Phase 3 params + metadata)", () => {
  const fakeAi = (impl: (model: string, input: Record<string, unknown>) => unknown): AiRunner => ({
    run: async (model, input) => impl(model, input),
  });

  it("enables VAD and disables previous-text conditioning", async () => {
    let seenInput: Record<string, unknown> = {};
    const t = createWorkersAiWhisper(
      fakeAi((_m, i) => {
        seenInput = i;
        return { text: "hello" };
      }),
    );
    await t.transcribe(new ArrayBuffer(1));
    expect(seenInput.vad_filter).toBe(true);
    expect(seenInput.condition_on_previous_text).toBe(false);
    expect(seenInput.language).toBeUndefined(); // still auto-detect
  });

  it("captures quality metadata for the confidence tier", async () => {
    const t = createWorkersAiWhisper(
      fakeAi(() => ({
        text: "hello world",
        word_count: 2,
        transcription_info: { language: "en", language_probability: 0.87, duration: 4.2, duration_after_vad: 3.9 },
        segments: [{ avg_logprob: -0.31, compression_ratio: 1.4, no_speech_prob: 0.02, start: 0, end: 3.9 }],
      })),
    );
    const out = await t.transcribe(new ArrayBuffer(1));
    expect(out.languageProbability).toBe(0.87);
    expect(out.durationSec).toBe(4.2);
    expect(out.durationAfterVadSec).toBe(3.9);
    expect(out.wordCount).toBe(2);
    expect(out.segments).toHaveLength(1);
    expect(out.segments![0].avg_logprob).toBe(-0.31);
    expect(classifyConfidence(out)).toBe("high");
  });

  it("leaves metadata undefined when the provider omits it", async () => {
    const t = createWorkersAiWhisper(fakeAi(() => ({ text: "plain" })));
    const out = await t.transcribe(new ArrayBuffer(1));
    expect(out.languageProbability).toBeUndefined();
    expect(out.segments).toBeUndefined();
    expect(classifyConfidence(out)).toBeUndefined();
  });
});
