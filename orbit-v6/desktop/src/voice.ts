// ORBIT 4.0 Phase 6 — desktop voice subsystem.
//
// Hold-to-talk → upload → spoken reply, plus spoken verified results for
// tasks the user started by voice. Zero dependencies: Node built-ins and
// global fetch; the PowerShell helpers (voice/ptt.ps1, voice/tts.ps1) do
// audio I/O with zero installs (winmm capture, Windows SAPI speech).
//
// Design rules:
// - Voice is best-effort sugar: every failure is logged and persisted, never
//   thrown into the poll loop — a dead mic must not stop task execution.
// - Audio files are deleted right after an upload attempt (minimal retention;
//   the server discards bytes after transcription and stores text only).
// - One utterance id per recording; retries reuse it so the server can answer
//   idempotently instead of transcribing twice.
// - TTS is a FIFO queue; a new recording interrupts current speech, so what
//   the user hears is always about what they just said.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import crypto from "node:crypto";

// ---------- Options & state ----------

export interface VoiceOptions {
  server: string;
  token: string;
  pttPath: string; // …/voice/ptt.ps1
  ttsPath: string; // …/voice/tts.ps1
  outDir: string; // where the listener writes utterance WAVs
  mutePath: string; // presence = presses are ignored
  statePath: string; // persisted for `voice status` (separate process)
  hotkey: string; // e.g. "Ctrl+Alt+R"
  maxSeconds: number; // hard cap per recording
}

export interface VoiceState {
  listener: "stopped" | "ready" | "error";
  hotkey: string;
  estop: boolean;
  pending_voice_tasks: string[]; // voice-created tasks awaiting a spoken result
  /** taskId → summary: finished before the voice reply carrying its ids
   *  arrived; persisted so a restart inside that window loses nothing. */
  early_results: Record<string, string>;
  last_utterance: { id: string; transcript: string; reply: string; at: string } | null;
  last_error: string | null;
  updated_at: string;
}

// ---------- Pure helpers ----------

export type ListenerLine =
  | { kind: "ready"; hotkey: string; maxSeconds: number | null }
  | { kind: "audio"; path: string; secs: number | null }
  | { kind: "muted" }
  | { kind: "error"; message: string }
  | { kind: "unknown"; raw: string };

/** Parse one stdout line of ptt.ps1 (the READY/AUDIO/MUTED/ERROR protocol). */
export function parseListenerLine(raw: string): ListenerLine {
  const line = raw.trim();
  if (line === "READY" || line.startsWith("READY ")) {
    const hotkey = /hotkey=(\S+)/.exec(line)?.[1] ?? "";
    const max = /max=(\d+)s/.exec(line);
    return { kind: "ready", hotkey, maxSeconds: max ? Number(max[1]) : null };
  }
  if (line.startsWith("AUDIO ")) {
    // Real protocol: "AUDIO <path> OK rate=16000 bytes=100098 secs=3.13" —
    // ptt.ps1 appends the recorder's status after the path. The path may
    // contain spaces, so the trailing fields are matched, never split from
    // the front. The documented minimal form "AUDIO <path> secs=1.3" and a
    // bare "AUDIO <path>" are also accepted.
    const full = /^AUDIO\s+(.+?)\s+OK\s+rate=\d+\s+bytes=\d+(?:\s+secs=([\d.]+))?\s*$/.exec(line);
    if (full) {
      let secs: number | null = null;
      if (full[2] !== undefined) {
        const n = Number(full[2]);
        if (Number.isFinite(n)) secs = n;
      }
      return { kind: "audio", path: full[1], secs };
    }
    const secsIdx = line.indexOf(" secs=");
    const p = (secsIdx >= 0 ? line.slice(6, secsIdx) : line.slice(6)).trim();
    let secs: number | null = null;
    if (secsIdx >= 0) {
      const n = Number(line.slice(secsIdx + 6));
      if (Number.isFinite(n)) secs = n;
    }
    return { kind: "audio", path: p, secs };
  }
  if (line === "MUTED") return { kind: "muted" };
  if (line.startsWith("ERROR ")) return { kind: "error", message: line.slice(6) };
  return { kind: "unknown", raw: line };
}

/**
 * Cut a reply down to a speakable length on a sentence or word boundary.
 * Intentionally mirrors the server's shaping rule (bot/src/device_voice.ts):
 * TTS of a long /export dump would run for minutes; the full text is on
 * Telegram either way.
 */
export function truncateForSpeech(text: string, max = 250): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastSentence > max * 0.5) return cut.slice(0, lastSentence + 1);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > max * 0.5) return `${cut.slice(0, lastSpace)}…`;
  return `${cut}…`;
}

/**
 * Make text speakable — never read markdown, URLs, code or emoji aloud
 * (ORBIT 5.0 Phase 3). Display text is untouched; this runs only on the way
 * to TTS, at the single choke point `VoiceSubsystem.speak()`.
 *
 * - fenced code blocks are dropped (dumps are never worth speaking);
 * - inline code keeps its content but loses the backticks (`/remind` should
 *   be spoken as the command, not as "backtick slash remind backtick");
 * - URLs become the word "link";
 * - markdown syntax characters are stripped, emoji removed;
 * - whitespace collapses (truncateForSpeech measures the result after).
 */
export function toSpeakable(text: string): string {
  return (
    text
      // fenced code blocks (```lang … ```) — drop entirely
      .replace(/```[\s\S]*?```/g, " ")
      // URLs → "link" (keep trailing sentence punctuation)
      .replace(/\b(?:https?:\/\/|www\.)\S+/g, (m) => (/[[\].,;:!?)\]}]$/.test(m) ? `link${m.slice(-1)}` : "link"))
      // inline code: drop the backticks, keep the content
      .replace(/`([^`\n]*)`/g, "$1")
      // headings, list bullets, blockquote markers (line starts)
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/^\s*>\s+/gm, "")
      // emphasis/strong/strikethrough markers and stray asterisks
      .replace(/\*\*|__|~~|`/g, "")
      .replace(/\*/g, " ")
      // table pipes read as pauses, not bars
      .replace(/\|/g, " ")
      // emoji + flags (regional indicators) + variation selectors + ZWJ glue
      .replace(/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/gu, "")
      .replace(/[\uFE0F\u200D]/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** Client idempotency key accepted by POST /device/voice (8-64 of [A-Za-z0-9_-]). */
export function newUtteranceId(): string {
  return `utt-${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * Spoken summary for a task this voice turn created. Only the verified
 * result is announced (the server only reports completion after its own
 * verification step), and only for tasks the pending set tracks — a task
 * that arrived from Telegram already has its chat notice.
 */
export function summarizeTaskResult(action: string, result: { ok: boolean; error?: string }): string {
  if (result.ok) return `Done — ${action} completed.`;
  return `${action} failed: ${result.error ?? "unknown error"}`;
}

// ---------- Upload ----------

export interface VoiceApiResponse {
  ok: boolean;
  utterance_id?: string;
  status?: string;
  duplicate?: boolean;
  transcript?: string;
  language?: string | null;
  reply?: string;
  error?: string;
  task_ids?: string[];
}

export type UploadOutcome =
  | { kind: "reply"; reply: string; taskIds: string[]; transcript: string } // speak reply, track tasks
  | { kind: "silent"; reason: string } // duplicate still processing — say nothing
  | { kind: "retry"; reason: string } // transient — retry once with the same id
  | { kind: "failed"; reply: string }; // final — speak the guidance

/** Map an HTTP status + body (or null) to what the desktop should do. */
export function classifyVoiceResponse(status: number, body: VoiceApiResponse | null): UploadOutcome {
  if (status >= 500) return { kind: "retry", reason: `server ${status}` };
  if (status === 401) {
    return { kind: "failed", reply: "ORBIT didn't accept this device's token — re-pair the agent." };
  }
  if (status >= 400) {
    return { kind: "failed", reply: body?.reply || "ORBIT couldn't accept that recording." };
  }
  if (!body) return { kind: "retry", reason: "unreadable response" };
  if (body.ok && body.status === "processing") return { kind: "silent", reason: "original request still processing" };
  if (body.ok) {
    return {
      kind: "reply",
      reply: body.reply ?? "",
      taskIds: Array.isArray(body.task_ids) ? body.task_ids : [],
      transcript: body.transcript ?? "",
    };
  }
  return { kind: "failed", reply: body.reply || body.error || "ORBIT couldn't process that recording." };
}

export interface UploadOpts {
  server: string;
  token: string;
  wavPath: string;
  utteranceId: string;
  secs: number | null;
  fetchImpl?: typeof fetch;
}

/** POST one recording to /device/voice. Never throws — failures classify. */
export async function uploadUtterance(opts: UploadOpts): Promise<UploadOutcome> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(fs.readFileSync(opts.wavPath));
  } catch {
    return { kind: "failed", reply: "Couldn't read that recording — try again." };
  }
  try {
    const res = await fetchImpl(`${opts.server.replace(/\/$/, "")}/device/voice`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.token}`,
        "content-type": "audio/wav",
        "x-orbit-utterance": opts.utteranceId,
        ...(opts.secs !== null ? { "x-orbit-duration": String(opts.secs) } : {}),
      },
      body: bytes,
      signal: AbortSignal.timeout(60_000),
    });
    let body: VoiceApiResponse | null = null;
    try {
      body = (await res.json()) as VoiceApiResponse;
    } catch {
      body = null;
    }
    return classifyVoiceResponse(res.status, body);
  } catch (e) {
    return { kind: "retry", reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Retry transient failures exactly once — always with the SAME utterance id. */
export async function uploadWithRetry(upload: () => Promise<UploadOutcome>): Promise<UploadOutcome> {
  const first = await upload();
  if (first.kind !== "retry") return first;
  const second = await upload();
  if (second.kind === "retry") {
    return { kind: "failed", reply: "Couldn't reach ORBIT — check the connection and try again." };
  }
  return second;
}

// ---------- Subsystem ----------

/** Side-effectful surface — the subsystem's logic is tested against fakes. */
export interface VoiceDeps {
  spawnListener(onLine: (line: string) => void): { kill(): void };
  startTts(text: string, onDone: () => void): { kill(): void };
  upload(wavPath: string, utteranceId: string, secs: number | null): Promise<UploadOutcome>;
  log(msg: string): void;
}

function loadState(statePath: string, hotkey: string): VoiceState {
  const fresh: VoiceState = {
    listener: "stopped",
    hotkey,
    estop: false,
    pending_voice_tasks: [],
    early_results: {},
    last_utterance: null,
    last_error: null,
    updated_at: new Date().toISOString(),
  };
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<VoiceState>;
    const early =
      parsed.early_results && typeof parsed.early_results === "object" && !Array.isArray(parsed.early_results)
        ? Object.fromEntries(
            Object.entries(parsed.early_results).filter((e): e is [string, string] => typeof e[1] === "string"),
          )
        : {};
    return {
      ...fresh,
      ...parsed,
      hotkey: parsed.hotkey ?? hotkey,
      pending_voice_tasks: Array.isArray(parsed.pending_voice_tasks)
        ? parsed.pending_voice_tasks.filter((x): x is string => typeof x === "string")
        : [],
      early_results: early,
      last_utterance: parsed.last_utterance ?? null,
      last_error: parsed.last_error ?? null,
    };
  } catch {
    return fresh; // missing or corrupt file — start clean, never throw
  }
}

export class VoiceSubsystem {
  private listener: { kill(): void } | null = null;
  private currentTts: { kill(): void } | null = null;
  private ttsQueue: string[] = [];
  private pending: Set<string>;
  /** taskId → summary, for tasks that finished before their voice claim arrived. */
  private earlyResults = new Map<string, string>();
  private state: VoiceState;

  constructor(
    private opts: VoiceOptions,
    private deps: VoiceDeps,
  ) {
    this.state = loadState(opts.statePath, opts.hotkey);
    this.pending = new Set(this.state.pending_voice_tasks);
    // Newest 50 survive a restart (matches the in-memory cap).
    this.earlyResults = new Map(Object.entries(this.state.early_results).slice(-50));
  }

  start(): void {
    try {
      this.listener = this.deps.spawnListener((line) => this.handleLine(line));
      this.deps.log(`voice: listening for ${this.opts.hotkey} (max ${this.opts.maxSeconds}s)`);
    } catch (e) {
      this.fail("listener start failed", e);
    }
  }

  stop(): void {
    try {
      this.listener?.kill();
    } catch { /* already gone */ }
    this.listener = null;
    try {
      this.currentTts?.kill();
    } catch { /* already gone */ }
    this.currentTts = null;
    this.ttsQueue = [];
    this.state.listener = "stopped";
    this.persist();
  }

  /** Ingest one ptt.ps1 protocol line. Never throws. */
  handleLine(raw: string): void {
    try {
      const line = parseListenerLine(raw);
      switch (line.kind) {
        case "ready":
          this.state.listener = "ready";
          this.state.hotkey = line.hotkey || this.state.hotkey;
          this.state.last_error = null;
          this.persist();
          this.deps.log(`voice: ready (${line.hotkey})`);
          break;
        case "muted":
          this.deps.log("voice: press ignored (muted)");
          break;
        case "error":
          this.state.listener = "error";
          this.state.last_error = line.message;
          this.persist();
          this.deps.log(`voice: listener error — ${line.message}`);
          break;
        case "audio":
          void this.onAudio(line.path, line.secs);
          break;
        default:
          this.deps.log(`voice: listener said "${line.raw}"`);
      }
    } catch (e) {
      this.fail("line handling failed", e);
    }
  }

  private async onAudio(wavPath: string, secs: number | null): Promise<void> {
    try {
      // A new turn outranks whatever is still being spoken.
      this.interruptSpeech();
      if (fs.existsSync(this.opts.mutePath)) {
        this.deps.log("voice: muted — dropping recording");
        this.deleteQuietly(wavPath);
        return;
      }
      const utteranceId = newUtteranceId();
      this.deps.log(`voice: captured ${wavPath} (${secs ?? "?"}s) → ${utteranceId}`);
      let outcome: UploadOutcome;
      try {
        outcome = await uploadWithRetry(() => this.deps.upload(wavPath, utteranceId, secs));
      } finally {
        this.deleteQuietly(wavPath); // audio never outlives its upload attempt
      }
      this.applyOutcome(outcome, utteranceId);
    } catch (e) {
      this.fail("audio handling failed", e);
      this.deleteQuietly(wavPath);
    }
  }

  private applyOutcome(outcome: UploadOutcome, utteranceId: string): void {
    switch (outcome.kind) {
      case "reply": {
        this.state.last_utterance = {
          id: utteranceId,
          transcript: outcome.transcript,
          reply: outcome.reply,
          at: new Date().toISOString(),
        };
        this.state.last_error = null;
        const spoken = truncateForSpeech(outcome.reply);
        if (spoken) this.speak(spoken);
        for (const id of outcome.taskIds) {
          const early = this.earlyResults.get(id);
          if (early !== undefined) {
            // Finished before its ids arrived — announce now, after the reply.
            this.earlyResults.delete(id);
            this.speak(truncateForSpeech(early));
          } else {
            this.pending.add(id);
          }
        }
        this.persist();
        break;
      }
      case "silent":
        this.deps.log(`voice: ${outcome.reason}`);
        break;
      case "failed":
        this.state.last_error = outcome.reply;
        this.persist();
        // The user pressed a key and got silence — tell them why.
        this.speak(outcome.reply);
        break;
      case "retry":
        // uploadWithRetry normalises this away; kept exhaustive.
        this.state.last_error = outcome.reason;
        this.persist();
        this.speak("Couldn't reach ORBIT — check the connection and try again.");
        break;
    }
  }

  /** Speak a queued TTS line (FIFO; each line runs to completion).
   *  The single choke point for speech shaping: every spoken line —
   *  replies, task results, errors — is sanitized (toSpeakable: no
   *  markdown/URLs/code/emoji) and bounded (truncateForSpeech) here. */
  speak(text: string): void {
    const shaped = truncateForSpeech(toSpeakable(text));
    if (!shaped) return; // nothing audible survives sanitizing — stay quiet
    this.ttsQueue.push(shaped);
    this.pumpTts();
  }

  private pumpTts(): void {
    if (this.currentTts || this.ttsQueue.length === 0) return;
    const text = this.ttsQueue.shift()!;
    try {
      const handle = this.deps.startTts(text, () => {
        // Contract: onDone fires asynchronously (never inside startTts).
        if (this.currentTts === handle) {
          this.currentTts = null;
          this.pumpTts();
        }
      });
      this.currentTts = handle;
    } catch (e) {
      this.fail("tts failed", e);
      this.pumpTts(); // skip the unspeakable entry; queue shrinks → terminates
    }
  }

  private interruptSpeech(): void {
    if (this.currentTts) {
      try {
        this.currentTts.kill();
      } catch { /* already gone */ }
      this.currentTts = null;
    }
    this.ttsQueue = [];
  }

  /**
   * Speak a verified result for a task this voice turn created. Tasks from
   * Telegram/other sources are ignored (they already have their chat notice).
   *
   * Race: a fast task can finish before the voice reply carrying its ids
   * reaches this process (whisper+LLM ≫ execution time). In that case the
   * announcement is stashed and spoken when applyOutcome claims the id —
   * voice ids are fresh and unique, so only a genuine voice task can match.
   */
  notifyTaskResult(taskId: string, summary: string): void {
    try {
      if (this.pending.has(taskId)) {
        this.pending.delete(taskId);
        this.persist();
        this.speak(truncateForSpeech(summary));
        return;
      }
      // Bound memory: ordinary (Telegram) completions also land here and
      // can never be claimed later; 50 is far beyond any realistic burst.
      if (this.earlyResults.size >= 50) {
        const oldest = this.earlyResults.keys().next().value;
        if (oldest !== undefined) this.earlyResults.delete(oldest);
      }
      this.earlyResults.set(taskId, summary);
      this.persist(); // survive a restart inside the reply-arrival window
    } catch (e) {
      this.fail("task notification failed", e);
    }
  }

  setEstop(active: boolean): void {
    try {
      if (this.state.estop !== active) {
        this.state.estop = active;
        this.persist();
      }
    } catch (e) {
      this.fail("estop state failed", e);
    }
  }

  getState(): VoiceState {
    return {
      ...this.state,
      pending_voice_tasks: [...this.pending],
      early_results: Object.fromEntries(this.earlyResults),
    };
  }

  private persist(): void {
    try {
      this.state.pending_voice_tasks = [...this.pending];
      this.state.early_results = Object.fromEntries(this.earlyResults);
      this.state.updated_at = new Date().toISOString();
      fs.mkdirSync(path.dirname(this.opts.statePath), { recursive: true });
      fs.writeFileSync(this.opts.statePath, JSON.stringify(this.state, null, 2));
    } catch (e) {
      this.deps.log(`voice: state persist failed — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private fail(what: string, e: unknown): void {
    const msg = e instanceof Error ? e.message : String(e);
    this.state.last_error = `${what}: ${msg}`;
    this.state.listener = this.listener ? this.state.listener : "error";
    this.persist();
    this.deps.log(`voice: ${what} — ${msg}`);
  }

  private deleteQuietly(p: string): void {
    try {
      fs.rmSync(p, { force: true });
    } catch { /* best effort */ }
  }
}

// ---------- Node implementation ----------

/** Real side effects: powershell.exe children, global fetch, fs state. */
export function createNodeVoiceDeps(opts: VoiceOptions, log: (m: string) => void): VoiceDeps {
  return {
    spawnListener(onLine) {
      // Always Windows PowerShell 5.1: System.Speech and Add-Type live in the
      // GAC there, and pwsh is not guaranteed on every machine.
      const child = spawn(
        process.env.SystemRoot ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          opts.pttPath,
          "-Mode",
          "listen",
          "-MaxSeconds",
          String(opts.maxSeconds),
          "-Hotkey",
          opts.hotkey,
          "-OutDir",
          opts.outDir,
          "-MuteFile",
          opts.mutePath,
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      const rl = readline.createInterface({ input: child.stdout! });
      rl.on("line", (line) => onLine(line));
      child.stderr?.on("data", (d: Buffer) => {
        const msg = d.toString().trim();
        if (msg) log(`voice: ps stderr — ${msg.slice(0, 200)}`);
      });
      child.on("error", (e) => onLine(`ERROR ${e.message}`));
      child.on("exit", (code) => {
        if (code !== null && code !== 0) onLine(`ERROR listener exited with code ${code}`);
      });
      return {
        kill: () => {
          try {
            rl.close();
            child.kill();
          } catch { /* already gone */ }
        },
      };
    },

    startTts(text, onDone) {
      const child = spawn(
        process.env.SystemRoot ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          opts.ttsPath,
          "-TextBase64",
          Buffer.from(text, "utf8").toString("base64"),
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      // tts.ps1 reports which engine it picked: "ENGINE piper" / "ENGINE sapi".
      const rl = readline.createInterface({ input: child.stdout! });
      rl.on("line", (line) => {
        const m = /^ENGINE (\w+)$/.exec(line.trim());
        if (m) log(`voice: tts engine=${m[1]}`);
      });
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        try {
          rl.close();
        } catch { /* stream already ended */ }
        onDone();
      };
      child.on("exit", finish);
      child.on("error", (e) => {
        log(`voice: tts spawn failed — ${e.message}`);
        finish();
      });
      child.stderr?.on("data", (d: Buffer) => {
        const msg = d.toString().trim();
        if (msg) log(`voice: tts stderr — ${msg.slice(0, 200)}`);
      });
      return {
        kill: () => {
          try {
            child.kill();
          } catch { /* already gone */ }
        },
      };
    },

    upload: (wavPath, utteranceId, secs) =>
      uploadUtterance({ server: opts.server, token: opts.token, wavPath, utteranceId, secs }),

    log,
  };
}
