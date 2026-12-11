// Tests for the desktop voice pipeline (ORBIT 4.0 Phase 6) — pure logic only.
// No network, no D1, no Workers AI: WAV parsing, utterance validation,
// reply shaping, stored-id parsing and the AsyncLocalStorage capture.

import { describe, it, expect } from "vitest";
import {
  parseWavDurationSec,
  wavPeakAmplitude,
  validateDeviceUtterance,
  joinReplies,
  truncateForSpeech,
  parseStoredTaskIds,
  recordReply,
  withReplyCapture,
  MAX_DEVICE_VOICE_BYTES,
  MAX_DEVICE_VOICE_SEC,
  MAX_STORED_REPLY_CHARS,
  MAX_SPEECH_CHARS,
  MIN_PCM_PEAK,
  DEVICE_UTTERANCE_RE,
} from "../src/device_voice";

// ---------- fixtures ----------

function pushStr(a: number[], s: string): void {
  for (let i = 0; i < s.length; i++) a.push(s.charCodeAt(i));
}
function pushU16(a: number[], v: number): void {
  a.push(v & 0xff, (v >> 8) & 0xff);
}
function pushU32(a: number[], v: number): void {
  a.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
}

/** Minimal PCM WAV: 16-bit mono, `dataBytes` of payload at `rate`.
 *  Default payload is a steady speech-level tone (peak ≈ 0.305); pass
 *  `silent: true` for digital silence or `sample:` for an exact amplitude. */
function makeWav(
  dataBytes: number,
  opts: {
    rate?: number;
    declaredData?: number;
    extraChunk?: boolean;
    noData?: boolean;
    silent?: boolean;
    sample?: number;
    formatTag?: number;
    bits?: number;
  } = {},
): ArrayBuffer {
  const rate = opts.rate ?? 16000;
  const a: number[] = [];
  pushStr(a, "RIFF");
  pushU32(a, 36 + dataBytes);
  pushStr(a, "WAVE");
  if (opts.extraChunk) {
    // A LIST chunk before fmt — exercises the chunk walker.
    pushStr(a, "LIST");
    pushU32(a, 4);
    a.push(1, 0, 0, 0);
  }
  pushStr(a, "fmt ");
  pushU32(a, 16);
  pushU16(a, opts.formatTag ?? 1); // PCM (or overridden)
  pushU16(a, 1); // mono
  pushU32(a, rate);
  pushU32(a, rate * 2); // byte rate
  pushU16(a, 2); // block align
  pushU16(a, opts.bits ?? 16); // bits
  if (!opts.noData) {
    pushStr(a, "data");
    pushU32(a, opts.declaredData ?? dataBytes);
    const sample = opts.silent ? 0 : (opts.sample ?? 10_000);
    const lo = sample & 0xff;
    const hi = (sample >> 8) & 0xff;
    for (let i = 0; i + 1 < dataBytes; i += 2) a.push(lo, hi);
  }
  return new Uint8Array(a).buffer;
}

const utterance = (over: Partial<{ utteranceId: string; bytes: ArrayBuffer; contentType?: string | null; advisorySec?: number | null }> = {}) => ({
  utteranceId: "utt-1234abcd",
  bytes: makeWav(32_000), // 1.0 s at 16 kHz mono 16-bit
  contentType: "audio/wav",
  advisorySec: null as number | null,
  ...over,
});

// ---------- parseWavDurationSec ----------

describe("parseWavDurationSec", () => {
  it("measures a standard PCM WAV from its headers", () => {
    expect(parseWavDurationSec(makeWav(32_000))).toBeCloseTo(1.0, 5);
    expect(parseWavDurationSec(makeWav(48_000, { rate: 48_000 }))).toBeCloseTo(0.5, 5);
  });

  it("walks past unrelated chunks before fmt/data", () => {
    expect(parseWavDurationSec(makeWav(64_000, { extraChunk: true }))).toBeCloseTo(2.0, 5);
  });

  it("rejects non-RIFF data", () => {
    const notWav = new Uint8Array(64).buffer; // zeros: not RIFF/WAVE
    expect(parseWavDurationSec(notWav)).toBeNull();
  });

  it("rejects buffers too small to hold a WAV header", () => {
    expect(parseWavDurationSec(makeWav(0).slice(0, 30))).toBeNull();
  });

  it("rejects a WAV with no data chunk", () => {
    expect(parseWavDurationSec(makeWav(0, { noData: true }))).toBeNull();
  });

  it("rejects a zero byte rate (corrupt fmt)", () => {
    const a: number[] = [];
    pushStr(a, "RIFF");
    pushU32(a, 36);
    pushStr(a, "WAVE");
    pushStr(a, "fmt ");
    pushU32(a, 16);
    pushU16(a, 1);
    pushU16(a, 1);
    pushU32(a, 16_000);
    pushU32(a, 0); // byte rate 0
    pushU16(a, 2);
    pushU16(a, 16);
    pushStr(a, "data");
    pushU32(a, 32_000);
    for (let i = 0; i < 32_000; i++) a.push(0);
    expect(parseWavDurationSec(new Uint8Array(a).buffer)).toBeNull();
  });

  it("clamps a declared data size larger than the bytes that arrived", () => {
    // Truncated stream: header claims 10 s but only 1 s of payload is present.
    const wav = makeWav(32_000, { declaredData: 320_000 });
    expect(parseWavDurationSec(wav)).toBeCloseTo(1.0, 5);
  });
});

// ---------- wavPeakAmplitude ----------

describe("wavPeakAmplitude", () => {
  it("measures a speech-level PCM payload", () => {
    const peak = wavPeakAmplitude(makeWav(32_000));
    expect(peak).not.toBeNull();
    expect(peak!).toBeCloseTo(10_000 / 32_768, 3);
  });

  it("returns 0 for digital silence", () => {
    expect(wavPeakAmplitude(makeWav(32_000, { silent: true }))).toBe(0);
  });

  it("returns null for payloads it cannot measure", () => {
    expect(wavPeakAmplitude(new Uint8Array(4_000).fill(7).buffer)).toBeNull(); // not RIFF
    expect(wavPeakAmplitude(makeWav(32_000, { formatTag: 3 }))).toBeNull(); // IEEE float
    expect(wavPeakAmplitude(makeWav(32_000, { bits: 8 }))).toBeNull(); // 8-bit PCM
    expect(wavPeakAmplitude(makeWav(0))).toBeNull(); // no payload
  });
});

// ---------- validateDeviceUtterance ----------

describe("validateDeviceUtterance", () => {
  it("accepts a normal WAV within both limits", () => {
    const v = validateDeviceUtterance(utterance());
    expect(v).toEqual({ ok: true, durationSec: 1.0 });
  });

  it("accepts audio/wav with codec parameters in the content type", () => {
    const v = validateDeviceUtterance(utterance({ contentType: "audio/wav; codecs=pcm" }));
    expect(v.ok).toBe(true);
  });

  it("rejects a malformed utterance id", () => {
    for (const bad of ["", "short", "has space here!", "x".repeat(65), "-leading-dash"]) {
      const v = validateDeviceUtterance(utterance({ utteranceId: bad }));
      expect(v.ok).toBe(false);
      if (v.ok) throw new Error("unreachable");
      expect(v.status).toBe(400);
      expect(v.detail).toBe("bad utterance id");
    }
  });

  it("accepts the id shapes the desktop generates", () => {
    expect(DEVICE_UTTERANCE_RE.test("utt-1234abcd")).toBe(true);
    expect(DEVICE_UTTERANCE_RE.test("a".repeat(8))).toBe(true);
    expect(DEVICE_UTTERANCE_RE.test("A1_b2-C3_d4")).toBe(true);
  });

  it("rejects a missing or unsupported content type", () => {
    const missing = validateDeviceUtterance(utterance({ contentType: null }));
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("unreachable");
    expect(missing.status).toBe(400);
    expect(missing.reply).toContain("audio type");

    const wrong = validateDeviceUtterance(utterance({ contentType: "video/mp4" }));
    expect(wrong.ok).toBe(false);
    if (wrong.ok) throw new Error("unreachable");
    expect(wrong.detail).toContain("video/mp4");
  });

  it("rejects an empty recording", () => {
    const v = validateDeviceUtterance(utterance({ bytes: new ArrayBuffer(0) }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("unreachable");
    expect(v.detail).toBe("empty recording");
  });

  it("rejects a recording over the byte cap", () => {
    const big = new ArrayBuffer(MAX_DEVICE_VOICE_BYTES + 1);
    const v = validateDeviceUtterance(utterance({ bytes: big }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("unreachable");
    expect(v.detail).toContain("too_large");
    expect(v.reply).toContain("minute");
  });

  it("rejects a recording over the duration cap", () => {
    // 61 s at 16 kHz mono 16-bit ≈ 1.95 MB — under the byte cap, over time.
    const long = makeWav((MAX_DEVICE_VOICE_SEC + 1) * 32_000);
    const v = validateDeviceUtterance(utterance({ bytes: long }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("unreachable");
    expect(v.detail).toContain("too_long");
    expect(v.reply).toContain(String(MAX_DEVICE_VOICE_SEC));
  });

  it("falls back to the advisory duration when headers are unreadable", () => {
    const junk = new Uint8Array(4_000).fill(7).buffer; // not RIFF
    const v = validateDeviceUtterance(utterance({ bytes: junk, advisorySec: 3.5 }));
    expect(v).toEqual({ ok: true, durationSec: 3.5 });
  });

  it("fails closed when neither headers nor an advisory duration are usable", () => {
    const junk = new Uint8Array(4_000).fill(7).buffer;
    const noAdvisory = validateDeviceUtterance(utterance({ bytes: junk, advisorySec: null }));
    expect(noAdvisory.ok).toBe(false);
    if (noAdvisory.ok) throw new Error("unreachable");
    expect(noAdvisory.detail).toBe("unreadable duration");

    const badAdvisory = validateDeviceUtterance(utterance({ bytes: junk, advisorySec: Number.NaN }));
    expect(badAdvisory.ok).toBe(false);
  });

  it("still enforces the byte cap when the duration is advisory", () => {
    const junk = new Uint8Array(MAX_DEVICE_VOICE_BYTES + 1).fill(7).buffer;
    const v = validateDeviceUtterance(utterance({ bytes: junk, advisorySec: 1 }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("unreachable");
    expect(v.detail).toContain("too_large");
  });

  it("rejects digital silence before transcription (whisper hallucination guard)", () => {
    const v = validateDeviceUtterance(utterance({ bytes: makeWav(32_000, { silent: true }) }));
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error("unreachable");
    expect(v.status).toBe(400);
    expect(v.detail).toContain("too_quiet");
    expect(v.reply).toContain("didn't hear anything");
  });

  it("rejects audio below the energy floor but accepts just above it", () => {
    const tooQuiet = validateDeviceUtterance(
      utterance({ bytes: makeWav(32_000, { sample: Math.floor(MIN_PCM_PEAK * 32_768) - 1 }) }),
    );
    expect(tooQuiet.ok).toBe(false);

    const justAudible = validateDeviceUtterance(
      utterance({ bytes: makeWav(32_000, { sample: Math.ceil(MIN_PCM_PEAK * 32_768) }) }),
    );
    expect(justAudible.ok).toBe(true);
  });

  it("skips the energy gate for payloads it cannot measure", () => {
    // Non-WAV bytes can't be measured — duration falls back to the advisory
    // header and the quiet gate does not block (the desktop always sends WAV,
    // where the gate is active).
    const junk = new Uint8Array(4_000).fill(7).buffer;
    const v = validateDeviceUtterance(utterance({ bytes: junk, advisorySec: 2 }));
    expect(v).toEqual({ ok: true, durationSec: 2 });
  });
});

// ---------- joinReplies ----------

describe("joinReplies", () => {
  it("returns an empty string for no replies", () => {
    expect(joinReplies([])).toBe("");
    expect(joinReplies(["", "   "])).toBe("");
  });

  it("joins replies with a blank line and trims each", () => {
    expect(joinReplies(["  first  ", "second", "\nthird\n"])).toBe("first\n\nsecond\n\nthird");
  });

  it("keeps a single reply intact", () => {
    expect(joinReplies(["just one"])).toBe("just one");
  });

  it("bounds the stored reply for D1", () => {
    const joined = joinReplies(["x".repeat(1_500), "y".repeat(1_500)]);
    expect(joined.length).toBeLessThanOrEqual(MAX_STORED_REPLY_CHARS + 1); // + ellipsis
    expect(joined.endsWith("…")).toBe(true);
  });
});

// ---------- truncateForSpeech ----------

describe("truncateForSpeech", () => {
  it("leaves short replies untouched", () => {
    expect(truncateForSpeech("Done — task orbit-task-0007 completed.")).toBe(
      "Done — task orbit-task-0007 completed.",
    );
  });

  it("collapses whitespace before measuring", () => {
    expect(truncateForSpeech("a\n\n  b   c")).toBe("a b c");
  });

  it("never exceeds the speech budget", () => {
    const long = "word ".repeat(400); // 2000 chars
    const spoken = truncateForSpeech(long);
    expect(spoken.length).toBeLessThanOrEqual(MAX_SPEECH_CHARS);
    expect(spoken.endsWith("…") || /[.!?]$/.test(spoken)).toBe(true);
  });

  it("prefers cutting at a sentence boundary when one exists late enough", () => {
    // ". " lands at index 200 — past the 50%-of-budget floor (125) — so the
    // cut should end the first sentence rather than mid-second-sentence.
    const text = `${"a".repeat(200)}. ${"b".repeat(100)}`;
    const spoken = truncateForSpeech(text);
    expect(spoken.endsWith(".")).toBe(true);
    expect(spoken.length).toBeLessThan(text.length);
  });

  it("ignores an early sentence boundary (keeps more of the message)", () => {
    // ". " at index 100 is too early to cut at — the result should extend
    // past it rather than truncating the message to 101 chars.
    const text = `${"a".repeat(100)}. ${"b".repeat(200)}`;
    const spoken = truncateForSpeech(text);
    expect(spoken.length).toBeGreaterThan(101);
    expect(spoken.length).toBeLessThanOrEqual(MAX_SPEECH_CHARS + 1);
  });

  it("falls back to a word boundary", () => {
    const text = `${"word ".repeat(60)}tail that never ends`;
    const spoken = truncateForSpeech(text);
    expect(spoken.endsWith("…")).toBe(true);
    expect(spoken.includes("  ")).toBe(false);
  });
});

// ---------- parseStoredTaskIds ----------

describe("parseStoredTaskIds", () => {
  it("returns [] for null/undefined/empty", () => {
    expect(parseStoredTaskIds(null)).toEqual([]);
    expect(parseStoredTaskIds(undefined)).toEqual([]);
    expect(parseStoredTaskIds("")).toEqual([]);
  });

  it("parses a JSON array of ids", () => {
    expect(parseStoredTaskIds('["orbit-task-0001","orbit-task-0002"]')).toEqual([
      "orbit-task-0001",
      "orbit-task-0002",
    ]);
  });

  it("ignores non-string members", () => {
    expect(parseStoredTaskIds('["ok", 7, null, {"a":1}]')).toEqual(["ok"]);
  });

  it("returns [] for corrupt or non-array JSON", () => {
    expect(parseStoredTaskIds("{not json")).toEqual([]);
    expect(parseStoredTaskIds('{"id":"orbit-task-0001"}')).toEqual([]);
    expect(parseStoredTaskIds('"orbit-task-0001"')).toEqual([]);
  });
});

// ---------- reply capture ----------

describe("recordReply / withReplyCapture", () => {
  it("collects replies in order and returns the wrapped value", async () => {
    const { value, replies } = await withReplyCapture(async () => {
      recordReply("one");
      recordReply("two");
      return 42;
    });
    expect(value).toBe(42);
    expect(replies).toEqual(["one", "two"]);
  });

  it("is a no-op outside a capture run (Telegram path unchanged)", () => {
    expect(() => recordReply("unrelated")).not.toThrow();
  });

  it("does not leak replies between sequential runs", async () => {
    await withReplyCapture(async () => recordReply("first run"));
    const { replies } = await withReplyCapture(async () => recordReply("second run"));
    expect(replies).toEqual(["second run"]);
  });

  it("keeps concurrent runs isolated (Telegram interleaving with voice)", async () => {
    const slow = withReplyCapture(async () => {
      recordReply("voice-start");
      await new Promise((r) => setTimeout(r, 20));
      recordReply("voice-end");
      return "voice";
    });
    const fast = withReplyCapture(async () => {
      recordReply("telegram");
      return "telegram";
    });
    const [a, b] = await Promise.all([slow, fast]);
    expect(a.replies).toEqual(["voice-start", "voice-end"]);
    expect(a.value).toBe("voice");
    expect(b.replies).toEqual(["telegram"]);
    expect(b.value).toBe("telegram");
  });

  it("returns replies even when the wrapped function throws", async () => {
    // The caller catches inside the capture, so this documents the mechanism
    // the endpoint relies on: replies survive a pipeline failure.
    let caught = "";
    const { replies } = await withReplyCapture(async () => {
      recordReply("partial answer");
      try {
        throw new Error("boom");
      } catch (e) {
        caught = e instanceof Error ? e.message : String(e);
      }
    });
    expect(caught).toBe("boom");
    expect(replies).toEqual(["partial answer"]);
  });
});
