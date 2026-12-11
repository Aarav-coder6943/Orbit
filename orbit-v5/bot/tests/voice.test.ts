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
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_SEC,
  WHISPER_MODEL,
  type AiRunner,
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
