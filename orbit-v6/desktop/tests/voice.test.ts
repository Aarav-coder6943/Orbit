// Tests for the desktop voice subsystem (ORBIT 4.0 Phase 6) — pure logic
// against fakes: protocol parsing, response classification, retry rules,
// speech shaping and the subsystem's queue/pending/mute behaviour.
// No network, no PowerShell, no real audio.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseListenerLine,
  truncateForSpeech,
  toSpeakable,
  newUtteranceId,
  classifyVoiceResponse,
  uploadWithRetry,
  uploadUtterance,
  summarizeTaskResult,
  VoiceSubsystem,
  type VoiceDeps,
  type VoiceOptions,
  type UploadOutcome,
} from "../src/voice.js";

// ---------- parseListenerLine ----------

describe("parseListenerLine", () => {
  it("parses READY with hotkey and max", () => {
    expect(parseListenerLine("READY hotkey=Ctrl+Alt+R max=20s")).toEqual({
      kind: "ready",
      hotkey: "Ctrl+Alt+R",
      maxSeconds: 20,
    });
  });

  it("parses READY tolerantly when fields are missing", () => {
    expect(parseListenerLine("READY")).toEqual({ kind: "ready", hotkey: "", maxSeconds: null });
  });

  it("parses AUDIO with a path containing spaces and a duration", () => {
    const line = "AUDIO C:\\Users\\Aarav Arora\\.orbit\\voice\\utt-abc.wav secs=1.3";
    expect(parseListenerLine(line)).toEqual({
      kind: "audio",
      path: "C:\\Users\\Aarav Arora\\.orbit\\voice\\utt-abc.wav",
      secs: 1.3,
    });
  });

  it("parses the real recorder line with trailing status fields (regression)", () => {
    // ptt.ps1 prints "AUDIO <path> OK rate=… bytes=… secs=…" — an earlier
    // parser split at " secs=" and swallowed "OK rate=… bytes=…" into the
    // path, so the upload could never read the file.
    const line = "AUDIO C:\\Users\\Aarav Arora\\.orbit\\voice\\utt-b2d01585.wav OK rate=16000 bytes=100098 secs=3.13";
    expect(parseListenerLine(line)).toEqual({
      kind: "audio",
      path: "C:\\Users\\Aarav Arora\\.orbit\\voice\\utt-b2d01585.wav",
      secs: 3.13,
    });
  });

  it("parses the real recorder line without a secs field", () => {
    const line = "AUDIO D:\\rec.wav OK rate=44100 bytes=69698";
    expect(parseListenerLine(line)).toEqual({ kind: "audio", path: "D:\\rec.wav", secs: null });
  });

  it("parses AUDIO without a duration", () => {
    expect(parseListenerLine("AUDIO D:/tmp/x.wav")).toEqual({ kind: "audio", path: "D:/tmp/x.wav", secs: null });
  });

  it("parses MUTED and ERROR lines", () => {
    expect(parseListenerLine("MUTED")).toEqual({ kind: "muted" });
    expect(parseListenerLine("ERROR RegisterHotKey failed")).toEqual({
      kind: "error",
      message: "RegisterHotKey failed",
    });
  });

  it("passes unknown lines through verbatim", () => {
    expect(parseListenerLine("  something odd  ")).toEqual({ kind: "unknown", raw: "something odd" });
  });
});

// ---------- truncateForSpeech ----------

describe("truncateForSpeech", () => {
  it("leaves short text untouched", () => {
    expect(truncateForSpeech("Done — task completed.")).toBe("Done — task completed.");
  });

  it("collapses whitespace before measuring", () => {
    expect(truncateForSpeech("a\n\n  b   c")).toBe("a b c");
  });

  it("never exceeds the budget", () => {
    const long = "word ".repeat(200);
    const spoken = truncateForSpeech(long, 100);
    expect(spoken.length).toBeLessThanOrEqual(101);
    expect(spoken.endsWith("…")).toBe(true);
  });

  it("cuts on a sentence boundary past the halfway point", () => {
    const text = `${"a".repeat(60)}. ${"b".repeat(80)}`;
    expect(truncateForSpeech(text, 100)).toBe(`${"a".repeat(60)}.`);
  });

  it("falls back to a word boundary", () => {
    const text = `${"word ".repeat(30)}tail`;
    const spoken = truncateForSpeech(text, 80);
    expect(spoken.endsWith("…")).toBe(true);
    expect(spoken.includes("  ")).toBe(false);
  });
});

// ---------- toSpeakable (ORBIT 5.0 Phase 3: never read markdown/URLs/code/emoji) ----------

describe("toSpeakable", () => {
  it("replaces URLs with the word link, keeping sentence punctuation", () => {
    expect(toSpeakable("See https://example.com/x for details")).toBe("See link for details");
    expect(toSpeakable("go to www.example.com.")).toBe("go to link.");
  });

  it("drops fenced code blocks entirely", () => {
    const text = "run this:\n```js\nconst x = 1;\nconsole.log(x);\n```\nthen continue";
    expect(toSpeakable(text)).toBe("run this: then continue");
  });

  it("keeps inline code content but loses the backticks", () => {
    expect(toSpeakable("send `/remind in 5 minutes` now")).toBe("send /remind in 5 minutes now");
  });

  it("strips markdown emphasis, headings, bullets and table pipes", () => {
    expect(toSpeakable("**bold** and *italic* and ~~gone~~")).toBe("bold and italic and gone");
    expect(toSpeakable("## Title\n- first\n- second")).toBe("Title first second");
    expect(toSpeakable("a | b")).toBe("a b");
  });

  it("removes emoji and variation selectors", () => {
    expect(toSpeakable("Done 🚀✅")).toBe("Done");
    expect(toSpeakable("ok \u{1F1EE}\u{1F1F3}")).toBe("ok");
  });

  it("collapses whitespace and trims", () => {
    expect(toSpeakable("  a\n\n  b   c  ")).toBe("a b c");
  });

  it("leaves ordinary speech untouched", () => {
    expect(toSpeakable("Done — task completed.")).toBe("Done — task completed.");
    expect(toSpeakable("Saved as orbit-rem-0001")).toBe("Saved as orbit-rem-0001");
  });
});

// ---------- newUtteranceId ----------

describe("newUtteranceId", () => {
  it("matches the server's accepted header pattern (8-64 of [A-Za-z0-9_-])", () => {
    for (let i = 0; i < 50; i++) {
      const id = newUtteranceId();
      expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/);
    }
  });

  it("is unique across calls", () => {
    const ids = new Set(Array.from({ length: 100 }, () => newUtteranceId()));
    expect(ids.size).toBe(100);
  });
});

// ---------- classifyVoiceResponse ----------

describe("classifyVoiceResponse", () => {
  it("retries on 5xx (server-side transient)", () => {
    expect(classifyVoiceResponse(503, null)).toEqual({ kind: "retry", reason: "server 503" });
  });

  it("fails on 401 with re-pair guidance", () => {
    const out = classifyVoiceResponse(401, null);
    expect(out.kind).toBe("failed");
    if (out.kind !== "failed") throw new Error("unreachable");
    expect(out.reply).toContain("re-pair");
  });

  it("speaks the server's reply for 4xx rejections (too_quiet, too_long…)", () => {
    const out = classifyVoiceResponse(400, {
      ok: false,
      error: "too_quiet: peak 0.0000 < 0.005",
      reply: "I didn't hear anything — hold the key, speak, then release.",
    });
    expect(out.kind).toBe("failed");
    if (out.kind !== "failed") throw new Error("unreachable");
    expect(out.reply).toContain("didn't hear anything");
  });

  it("falls back to a generic reply when a 4xx body has none", () => {
    const out = classifyVoiceResponse(409, { ok: false, error: "no home chat configured" });
    expect(out.kind).toBe("failed");
    if (out.kind !== "failed") throw new Error("unreachable");
    expect(out.reply).toBe("ORBIT couldn't accept that recording.");
  });

  it("stays silent for a duplicate still processing", () => {
    expect(classifyVoiceResponse(200, { ok: true, status: "processing", duplicate: true })).toEqual({
      kind: "silent",
      reason: "original request still processing",
    });
  });

  it("returns the reply and task ids for a completed utterance", () => {
    const out = classifyVoiceResponse(200, {
      ok: true,
      status: "done",
      transcript: "open notepad",
      reply: "Opening Notepad.",
      task_ids: ["orbit-task-0042"],
    });
    expect(out).toEqual({
      kind: "reply",
      reply: "Opening Notepad.",
      taskIds: ["orbit-task-0042"],
      transcript: "open notepad",
    });
  });

  it("speaks the failure reply when the pipeline failed (ok:false, 200)", () => {
    const out = classifyVoiceResponse(200, {
      ok: false,
      status: "failed",
      reply: "Couldn't transcribe that recording — speech recognition failed.",
      error: "ai error",
    });
    expect(out.kind).toBe("failed");
    if (out.kind !== "failed") throw new Error("unreachable");
    expect(out.reply).toContain("Couldn't transcribe");
  });

  it("treats an unreadable 200 body as retryable", () => {
    expect(classifyVoiceResponse(200, null)).toEqual({ kind: "retry", reason: "unreadable response" });
  });
});

// ---------- uploadWithRetry ----------

describe("uploadWithRetry", () => {
  const retry: UploadOutcome = { kind: "retry", reason: "network" };
  const reply: UploadOutcome = { kind: "reply", reply: "hi", taskIds: [], transcript: "hey" };

  it("returns a first-attempt success unchanged", async () => {
    let calls = 0;
    const out = await uploadWithRetry(async () => {
      calls++;
      return reply;
    });
    expect(out).toBe(reply);
    expect(calls).toBe(1);
  });

  it("retries a transient failure exactly once", async () => {
    let calls = 0;
    const out = await uploadWithRetry(async () => {
      calls++;
      return calls === 1 ? retry : reply;
    });
    expect(out).toBe(reply);
    expect(calls).toBe(2);
  });

  it("gives up with spoken guidance after a second transient failure", async () => {
    let calls = 0;
    const out = await uploadWithRetry(async () => {
      calls++;
      return retry;
    });
    expect(calls).toBe(2);
    expect(out.kind).toBe("failed");
    if (out.kind !== "failed") throw new Error("unreachable");
    expect(out.reply).toContain("Couldn't reach ORBIT");
  });

  it("never retries a definitive failure", async () => {
    let calls = 0;
    const out = await uploadWithRetry(async () => {
      calls++;
      return { kind: "failed", reply: "too_quiet" };
    });
    expect(calls).toBe(1);
    expect(out.kind).toBe("failed");
  });
});

// ---------- uploadUtterance ----------

describe("uploadUtterance", () => {
  let tmp: string;
  let wav: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-voice-test-"));
    wav = path.join(tmp, "utt.wav");
    fs.writeFileSync(wav, Buffer.from("RIFFfake"));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const base = () => ({ server: "https://x.example", token: "tok", wavPath: wav, utteranceId: "utt-1234abcd", secs: 1.5 });

  it("POSTs the bytes with the idempotency and duration headers", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      seen = { url: String(url), init: init ?? {} };
      return new Response(JSON.stringify({ ok: true, status: "done", reply: "r", task_ids: [] }), { status: 200 });
    }) as typeof fetch;
    const out = await uploadUtterance({ ...base(), fetchImpl });
    expect(out.kind).toBe("reply");
    expect(seen!.url).toBe("https://x.example/device/voice");
    const headers = seen!.init.headers as Record<string, string>;
    expect(headers["x-orbit-utterance"]).toBe("utt-1234abcd");
    expect(headers["x-orbit-duration"]).toBe("1.5");
    expect(headers["content-type"]).toBe("audio/wav");
    expect(headers.authorization).toBe("Bearer tok");
    expect(seen!.init.body).toBeInstanceOf(Uint8Array);
  });

  it("omits the duration header when unknown", async () => {
    let headers: Record<string, string> = {};
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      headers = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ ok: true, status: "done", reply: "", task_ids: [] }), { status: 200 });
    }) as typeof fetch;
    await uploadUtterance({ ...base(), secs: null, fetchImpl });
    expect(headers["x-orbit-duration"]).toBeUndefined();
  });

  it("classifies a thrown fetch as retryable (never throws)", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const out = await uploadUtterance({ ...base(), fetchImpl });
    expect(out).toEqual({ kind: "retry", reason: "network down" });
  });

  it("fails when the recording cannot be read", async () => {
    const out = await uploadUtterance({ ...base(), wavPath: path.join(tmp, "missing.wav") });
    expect(out.kind).toBe("failed");
    if (out.kind !== "failed") throw new Error("unreachable");
    expect(out.reply).toContain("Couldn't read");
  });
});

// ---------- summarizeTaskResult ----------

describe("summarizeTaskResult", () => {
  it("announces verified completion", () => {
    expect(summarizeTaskResult("app_open", { ok: true })).toBe("Done — app_open completed.");
  });

  it("includes the failure reason", () => {
    expect(summarizeTaskResult("file_delete", { ok: false, error: "directory not empty" })).toBe(
      "file_delete failed: directory not empty",
    );
    expect(summarizeTaskResult("script", { ok: false })).toContain("unknown error");
  });
});

// ---------- VoiceSubsystem ----------

interface FakeTts {
  text: string;
  kill(): void;
  done(): void; // simulate natural completion
}

interface Harness {
  sub: VoiceSubsystem;
  spoken: string[];
  uploads: Array<{ wavPath: string; utteranceId: string; secs: number | null }>;
  tts: FakeTts[];
  killedTts: number;
  logs: string[];
  statePath: string;
  mutePath: string;
  wavPath: string;
  /** Make the next upload return this outcome. */
  nextOutcome: UploadOutcome;
}

function makeHarness(over: Partial<VoiceOptions> & { failTtsFirst?: boolean } = {}): Harness {
  const { failTtsFirst, ...voiceOver } = over;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-sub-"));
  const opts: VoiceOptions = {
    server: "https://x.example",
    token: "tok",
    pttPath: path.join(tmp, "ptt.ps1"),
    ttsPath: path.join(tmp, "tts.ps1"),
    outDir: path.join(tmp, "out"),
    mutePath: path.join(tmp, "voice.muted"),
    statePath: path.join(tmp, "state.json"),
    hotkey: "Ctrl+Alt+R",
    maxSeconds: 20,
    ...voiceOver,
  };
  fs.mkdirSync(opts.outDir, { recursive: true });

  const h: Harness = {
    spoken: [],
    uploads: [],
    tts: [],
    killedTts: 0,
    logs: [],
    statePath: opts.statePath,
    mutePath: opts.mutePath,
    wavPath: path.join(opts.outDir, "utt-fake.wav"),
    nextOutcome: { kind: "reply", reply: "hello", taskIds: [], transcript: "hi" },
    sub: null as unknown as VoiceSubsystem,
  };

  let ttsAttempts = 0;
  const deps: VoiceDeps = {
    spawnListener(onLine) {
      // The test drives lines manually through sub.handleLine.
      onLine("READY hotkey=Ctrl+Alt+R max=20s");
      return { kill() {} };
    },
    startTts(text, onDone) {
      ttsAttempts++;
      if (failTtsFirst && ttsAttempts === 1) throw new Error("no voice device");
      const entry: FakeTts = {
        text,
        kill() {
          h.killedTts++;
        },
        done: onDone,
      };
      h.spoken.push(text);
      h.tts.push(entry);
      return { kill: entry.kill };
    },
    upload: async (wavPath, utteranceId, secs) => {
      h.uploads.push({ wavPath, utteranceId, secs });
      return h.nextOutcome;
    },
    log: (m) => h.logs.push(m),
  };

  h.sub = new VoiceSubsystem(opts, deps);
  return h;
}

describe("VoiceSubsystem", () => {
  let h: Harness;

  beforeEach(() => {
    h = makeHarness();
    h.sub.start();
  });

  afterEach(() => {
    h.sub.stop();
    fs.rmSync(path.dirname(h.statePath), { recursive: true, force: true });
  });

  it("records READY as listener state and persists it", () => {
    expect(h.sub.getState().listener).toBe("ready");
    expect(h.sub.getState().hotkey).toBe("Ctrl+Alt+R");
    const onDisk = JSON.parse(fs.readFileSync(h.statePath, "utf8"));
    expect(onDisk.listener).toBe("ready");
  });

  it("uploads a captured recording, speaks the reply and deletes the audio", async () => {
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=1.4`);
    await new Promise((r) => setTimeout(r, 10));

    expect(h.uploads).toHaveLength(1);
    expect(h.uploads[0].secs).toBe(1.4);
    expect(h.uploads[0].utteranceId).toMatch(/^utt-[0-9a-f]{32}$/);
    expect(h.spoken).toEqual(["hello"]);
    expect(fs.existsSync(h.wavPath)).toBe(false); // minimal retention
    expect(h.sub.getState().last_utterance?.reply).toBe("hello");
    expect(h.sub.getState().pending_voice_tasks).toEqual([]);
  });

  it("drops the recording and stays silent while muted", async () => {
    fs.writeFileSync(h.mutePath, "on");
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=1.0`);
    await new Promise((r) => setTimeout(r, 10));

    expect(h.uploads).toHaveLength(0);
    expect(h.spoken).toHaveLength(0);
    expect(fs.existsSync(h.wavPath)).toBe(false);
    expect(h.logs.some((l) => l.includes("muted"))).toBe(true);
  });

  it("tracks voice-created tasks and speaks their verified result once", async () => {
    h.nextOutcome = { kind: "reply", reply: "Running it.", taskIds: ["orbit-task-0042"], transcript: "do it" };
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=2`);
    await new Promise((r) => setTimeout(r, 10));

    expect(h.sub.getState().pending_voice_tasks).toEqual(["orbit-task-0042"]);
    expect(h.spoken).toContain("Running it.");

    h.sub.notifyTaskResult("orbit-task-0042", summarizeTaskResult("agent_task", { ok: true }));
    expect(h.sub.getState().pending_voice_tasks).toEqual([]);
    // The announcement queues behind the still-playing first reply…
    expect(h.spoken).toEqual(["Running it."]);
    h.tts[0].done(); // …and is spoken when that finishes
    expect(h.spoken).toEqual(["Running it.", "Done — agent_task completed."]);

    // Second notification for the same task must not repeat the announcement.
    h.sub.notifyTaskResult("orbit-task-0042", "again");
    expect(h.spoken).toHaveLength(2);
  });

  it("ignores tasks it did not create (Telegram ones already have their chat notice)", () => {
    h.sub.notifyTaskResult("orbit-task-9999", "should not speak");
    expect(h.spoken).toHaveLength(0);
  });

  it("announces a task that finished before its voice claim arrived (race)", async () => {
    // The poll loop can complete a fast task while whisper+LLM are still
    // transcribing: notifyTaskResult fires before applyOutcome sees the ids.
    h.sub.notifyTaskResult("orbit-task-0077", "Done — open_app completed.");
    expect(h.spoken).toHaveLength(0); // nothing to say yet — not claimable

    h.nextOutcome = { kind: "reply", reply: "Queued.", taskIds: ["orbit-task-0077"], transcript: "open" };
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=1.0`);
    await new Promise((r) => setTimeout(r, 10));

    // Reply first — the verified result queues behind it (FIFO)…
    expect(h.spoken).toEqual(["Queued."]);
    h.tts[0].done();
    expect(h.spoken).toEqual(["Queued.", "Done — open_app completed."]);
    expect(h.sub.getState().pending_voice_tasks).toEqual([]);

    // A second completion for the same task must not repeat the announcement.
    h.sub.notifyTaskResult("orbit-task-0077", "again");
    expect(h.spoken).toHaveLength(2);
  });

  it("keeps an early result across a restart (stash persisted to the state file)", async () => {
    // Task completes while the agent process is restarting (inside the
    // ~15 s whisper+LLM window): the stash must survive on disk, or the
    // verified result is never spoken.
    h.sub.notifyTaskResult("orbit-task-0088", "Done — open_app completed.");
    expect(h.spoken).toHaveLength(0); // not claimable yet
    h.sub.stop();

    const restarted = makeHarness({ statePath: h.statePath });
    try {
      restarted.nextOutcome = { kind: "reply", reply: "Queued.", taskIds: ["orbit-task-0088"], transcript: "open" };
      fs.writeFileSync(restarted.wavPath, Buffer.from("RIFF"));
      restarted.sub.handleLine(`AUDIO ${restarted.wavPath} secs=1.0`);
      await new Promise((r) => setTimeout(r, 10));

      expect(restarted.spoken).toEqual(["Queued."]);
      restarted.tts[0].done();
      expect(restarted.spoken).toEqual(["Queued.", "Done — open_app completed."]);
      expect(restarted.sub.getState().pending_voice_tasks).toEqual([]);

      // Cleared on disk too — a later restart must not re-announce.
      const onDisk = JSON.parse(fs.readFileSync(h.statePath, "utf8"));
      expect(onDisk.early_results).toEqual({});
    } finally {
      restarted.sub.stop();
    }
  });

  it("speaks guidance when the upload definitively fails", async () => {
    h.nextOutcome = { kind: "failed", reply: "I didn't hear anything — hold the key, speak, then release." };
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=1.0`);
    await new Promise((r) => setTimeout(r, 10));

    expect(h.spoken).toEqual(["I didn't hear anything — hold the key, speak, then release."]);
    expect(h.sub.getState().last_error).toContain("didn't hear anything");
    expect(fs.existsSync(h.wavPath)).toBe(false);
  });

  it("stays silent for a duplicate still processing", async () => {
    h.nextOutcome = { kind: "silent", reason: "original request still processing" };
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=1.0`);
    await new Promise((r) => setTimeout(r, 10));

    expect(h.spoken).toHaveLength(0);
    expect(h.sub.getState().last_error).toBeNull();
  });

  it("interrupts current speech when a new recording arrives", async () => {
    h.sub.speak("first answer");
    expect(h.spoken).toEqual(["first answer"]);

    h.sub.speak("second answer, queued");
    expect(h.spoken).toEqual(["first answer"]); // queued — first is still talking
    expect(h.tts).toHaveLength(1);
    expect(h.killedTts).toBe(0); // FIFO: the queue waits its turn

    // A new turn outranks speech still in progress.
    fs.writeFileSync(h.wavPath, Buffer.from("RIFF"));
    h.sub.handleLine(`AUDIO ${h.wavPath} secs=1.0`);
    expect(h.killedTts).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    // Speech resumed with the new answer; the stale queue entry is gone.
    expect(h.spoken).toEqual(["first answer", "hello"]);
  });

  it("pumps the next queued line when one finishes", () => {
    h.sub.speak("one");
    h.sub.speak("two");
    expect(h.tts).toHaveLength(1);
    h.tts[0].done();
    expect(h.tts).toHaveLength(2);
    expect(h.tts[1].text).toBe("two");
  });

  it("sanitizes every spoken line (no markdown, URLs or emoji reach TTS)", () => {
    h.sub.speak("See **https://example.com** for the plan 🚀");
    expect(h.spoken).toEqual(["See link for the plan"]);

    h.tts[0].done(); // finish the first line so the FIFO pumps the next
    h.sub.speak("```js\nsecret();\n```\nAll done.");
    expect(h.spoken[1]).toBe("All done.");
  });

  it("stays quiet when nothing survives sanitizing", () => {
    h.sub.speak("🚀✅🎉");
    h.sub.speak("   ");
    expect(h.spoken).toEqual([]);
    expect(h.tts).toHaveLength(0);
  });

  it("skips an unspeakable queue entry instead of wedging", () => {
    const bad = makeHarness({ failTtsFirst: true });
    try {
      bad.sub.start();
      bad.sub.speak("doomed");
      bad.sub.speak("survivor");
      expect(bad.spoken).toEqual(["survivor"]);
      expect(bad.logs.some((l) => l.includes("tts failed"))).toBe(true);
    } finally {
      bad.sub.stop();
      fs.rmSync(path.dirname(bad.statePath), { recursive: true, force: true });
    }
  });

  it("records listener errors as state, not exceptions", () => {
    h.sub.handleLine("ERROR RegisterHotKey failed");
    expect(h.sub.getState().listener).toBe("error");
    expect(h.sub.getState().last_error).toBe("RegisterHotKey failed");
  });

  it("tracks emergency-stop state for `voice status`", () => {
    h.sub.setEstop(true);
    expect(h.sub.getState().estop).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(h.statePath, "utf8"));
    expect(onDisk.estop).toBe(true);
    h.sub.setEstop(false);
    expect(h.sub.getState().estop).toBe(false);
  });

  it("survives a corrupt state file (starts clean, never throws)", () => {
    fs.writeFileSync(h.statePath, "{corrupt json");
    const fresh = makeHarness({ statePath: h.statePath });
    expect(fresh.sub.getState().listener).toBe("stopped");
    fresh.sub.stop();
  });

  it("does not throw on unknown listener chatter", () => {
    expect(() => h.sub.handleLine("weird noise")).not.toThrow();
    expect(h.logs.some((l) => l.includes("weird noise"))).toBe(true);
  });
});
