# ORBIT 4.0 - Phase 6: Voice-first desktop (push-to-talk → Core → action → spoken result)

## What shipped

The desktop agent gained a full-duplex voice loop around the existing task
pipeline — speech goes in, a real ORBIT action comes out, and the **verified**
result is spoken back:

- **Hold-to-talk** — `Ctrl+Alt+R` (configurable) records while held via a
  PowerShell listener (`RegisterHotKey` + winmm `waveIn`), up to 20 s.
- **Upload** — raw WAV to the new Core endpoint `POST /device/voice` with an
  idempotency key (`x-orbit-utterance`) and a duration advisory.
- **Same brain as Telegram** — Core transcribes (Workers AI whisper), then
  routes the transcript through the *existing* `handleMessage` pipeline: tools,
  smart capture, approvals, smart-deadline rules all apply. Replies are
  captured (AsyncLocalStorage) and returned so the desktop can speak them.
- **Spoken results** — the reply is spoken immediately; tasks created by the
  utterance are tracked, and when they reach a *verified* terminal state the
  agent speaks the outcome once (`Done — open_app completed.`).
- **Mute / emergency stop** — `voice mute` (flag file checked by both the
  listener and the uploader) and `/estop` (propagated to voice state; dispatch
  still halts exactly as before).
- **Local speech** — Piper (neural TTS, one-time `voice/install-piper.ps1`)
  speaks first; Windows SAPI is the built-in fallback. $0 cost, fully offline
  TTS either way; PowerShell 5.1 for audio, Node built-ins for everything else.

## Architecture

```
hold Ctrl+Alt+R ──▶ ptt.ps1 (winmm capture, 16 kHz WAV)
      │                stdout: AUDIO <path> OK rate=… bytes=… secs=…
      ▼
VoiceSubsystem (in the agent process)
      │  delete WAV after upload attempt (minimal retention)
      ▼
POST /device/voice  (device bearer token, raw body)
      │  validate → dedup (device_voice) → whisper → handleMessage
      │  replies captured via AsyncLocalStorage; Telegram still receives them
      ▼
{ transcript, reply, task_ids } ──▶ speak reply (Piper→SAPI, ≤250 chars)
      │
      ▼
existing /device/poll → execute → /device/complete → server verifies
      │
      ▼
speak verified result once (pending-voice-task set)
```

### Core (`POST /device/voice`)

- Auth: existing device bearer token (`authDevice`). No new secrets.
- Headers: `x-orbit-utterance` (required, `8–64 of [A-Za-z0-9_-]`),
  `x-orbit-duration` (advisory), `content-type: audio/wav`.
- Validation (`bot/src/device_voice.ts`): ≤5 MB, ≤60 s (header-derived with
  advisory fallback — fail closed if neither is usable), allowed MIME, and an
  **energy gate**: PCM peak < 0.005 → 400 `too_quiet` before transcription.
- Dedup: `device_voice` unique on `utterance_id` (`ON CONFLICT DO NOTHING`);
  a retry returns the stored result (0.8 s vs ~17 s re-run) or `processing`.
- Transcription: `createWorkersAiWhisper` + `withRetry(2)`, then
  `transcriptionOutcome` fail-closed (empty/noise → stored reply, no LLM call).
- Routing context: `meta home_chat` (409 if unset — never chat 0), user =
  first `ALLOWED_USERS` id.
- Replies: captured with `AsyncLocalStorage` at `sendText` entry — one line,
  no-op outside a voice request, so all Telegram paths are untouched.
- Response: `{ ok, utterance_id, status, transcript, language, reply,
  task_ids }`; `task_ids` = tasks in the home chat created during the route.
- HTTP semantics: 200 `ok:false` for pipeline failures (desktop speaks the
  stored reply, no retry); 400/401/409/500 for client/config errors; the
  desktop retries only network errors/5xx — always with the **same** utterance
  id.
- Audit: `voice_utterance` / `voice_failed` / `voice_rejected` in
  `audit_log`; `/internal/status` reports `device_voice_today`.
- Retention: audio bytes are discarded after transcription — the table keeps
  metadata/transcript/reply text only.

### Desktop (`desktop/src/voice.ts`)

- `VoiceSubsystem` with injected deps (`spawnListener`, `startTts`, `upload`,
  `log`) — all logic tested against fakes; `createNodeVoiceDeps` is the real
  wiring (powershell.exe 5.1 children, global fetch).
- stdout line protocol from `ptt.ps1`: `READY hotkey=… max=Ns` /
  `AUDIO <path> OK rate=… bytes=… secs=…` / `MUTED` / `ERROR <msg>`.
- TTS: FIFO queue; a new recording interrupts current speech; a failed TTS
  entry is skipped, never wedging the queue.
- Voice is best-effort: every failure is logged + persisted, never thrown
  into the poll loop — a dead mic cannot stop task execution.
- State (`~/.orbit/voice-state.json`): listener status, estop, pending voice
  tasks, last utterance, last error — readable via `voice status`.
- Audio files are deleted right after each upload attempt.

### CLI

```
node dist/index.js voice status                 # state + mute flag
node dist/index.js voice mute | unmute
node dist/index.js voice test [seconds]         # mic capture smoke test
node dist/index.js voice say <text>             # speak (Piper, SAPI fallback)
node dist/index.js voice submit <wav>           # standalone upload; speaks the reply
```

One-time TTS setup (optional — SAPI works without it, but Piper is the
primary engine once installed):

```
powershell -NoProfile -ExecutionPolicy Bypass -File voice\install-piper.ps1
```

## Design decisions & deviations from the assessment

| Decision | Rationale |
|---|---|
| **TTS = Piper first, SAPI fallback** (`voice/tts.ps1`) | The assessment asked for Piper first (MeloTTS fallback); MeloTTS is not actually available on Workers AI, and SAPI is the zero-install, always-present fallback. `install-piper.ps1` fetches the standalone binary + `en_US-lessac-medium` (~90 MB, $0, offline) into `%LOCALAPPDATA%\Orbit\piper`; auto mode falls back to SAPI on missing install, synthesis failure, or Devanagari text, and logs `voice: tts engine=…`. |
| **Hotkey = `Ctrl+Alt+R`, not `Ctrl+Alt+Space`** | PowerToys on this machine holds Ctrl+Alt+Space (probe-verified); `Ctrl+Alt+R` ("record") verified free. `-Hotkey` param accepts any modifier+key combo. |
| **Wake word deferred** | Spec marks it optional; a wake-word model is a new dependency and a permanent mic-on surface. PTT is the interaction; revisit only with a concrete need. |
| **Energy gate added (`too_quiet`)** | Live E2E found whisper **hallucinating "Thank you." on digital silence**, which burned an LLM call and would have spoken a phantom reply. PCM peak < 0.005 now rejects before transcription (0.8 s, no AI calls). |
| **STT stays Workers AI whisper** | Local faster-whisper would add a model + inference stack; Workers AI is a separate free pool from OpenRouter and already proven in Phase 1. |
| **Voice reply ≤250 chars spoken** | TTS of a long `/export` dump would run for minutes; the full text is on Telegram either way. |

## Bugs found & fixed during E2E (unit tests couldn't catch these)

1. **AUDIO line parsing** — `ptt.ps1` prints `AUDIO <path> OK rate=… bytes=…
   secs=…`; splitting at ` secs=` swallowed `OK rate=… bytes=…` into the path,
   so uploads failed with "Couldn't read that recording". Parser now matches
   the trailing fields (regression test added).
2. **Completion race** — a fast task can be executed and completed *before*
   the voice reply carrying `task_ids` returns (whisper+LLM ≈ 15 s ≫
   execution ≈ 3 s); the verified result was dropped and the id stuck in
   `pending_voice_tasks`. `notifyTaskResult` now stashes early completions
   (bounded map) and announces them when the claim arrives.
3. **Silence hallucination** — see energy gate above.

## E2E results (live, 2026-12-09)

| Check | Result |
|---|---|
| `voice test 2` | `AUDIO … rate=16000 bytes=69698 secs=2.18` — mic capture works |
| `voice say` / `voice submit` | speech spoken (SAPI at Phase 6 time; Piper after release hardening) |
| `voice mute` / `unmute` / `status` | flag file honored; PS listener emits `MUTED`, subsystem drops recordings (unit-tested) |
| `voice submit` benign WAV | real whisper → transcript → LLM reply returned + spoken (15 s) |
| `voice submit` silence WAV | `failed: too_quiet` spoken guidance, exit 1 — fail closed |
| `POST /device/voice` direct | 200 `done`, transcript + captured reply + `task_ids` (17 s) |
| Duplicate utterance id | 200 `duplicate` in **0.8 s** with stored result — no second transcription |
| Digital silence (Core) | **400 `too_quiet` in 0.8 s** — no whisper, no LLM |
| Full loop (hold key → speakers → mic) | capture → upload → "Open the notepad." → `orbit-task-0012/13 open_app` → agent executed → **COMPLETED** → reply *and* verified result spoken, `pending_voice_tasks` drained to `[]` |
| Completion race (live) | task completed before reply arrived → stashed → announced on claim (state shows empty pending; pre-fix run left it stuck) |
| Estop | `/estop on` → voice state `estop: true` + agent idled; `/estop off` → `false` |
| Idempotency / retry | unit: retry-once same id, definitive failures never retried |
| `/internal/status` | `device_voice_today` counts rows (3 → grows) |
| Telegram regression | webhook `outcome: ok` under `wrangler tail` with `recordReply` hook active |
| Audit | `voice_utterance` ×N, `voice_rejected` in `audit_log` |
| TTS engine matrix (release) | auto → `ENGINE piper`; `-Engine sapi` → sapi; Piper dir hidden → auto-fallback sapi; Devanagari → sapi; whitespace → silent exit 0 |
| Restart persistence (unit) | early result stashed → process restart → claim from `voice-state.json` → announced once; stash cleared on disk |

Tests: **395 bot + 107 desktop = 502** green; typecheck clean in both packages.

## Release plan

1. `npx wrangler d1 migrations apply orbit --remote` → `0013_device_voice.sql`
   (additive; backups now cover **24 tables**).
2. `npx wrangler deploy` from `orbit-v5/bot`.
3. Desktop: `cd desktop && npm run build`, then `.\start-agent.ps1`
   (restarts the agent; voice starts automatically inside `run`).
4. TTS: `powershell -File voice\install-piper.ps1` (one-time, optional —
   SAPI is the fallback), then `voice say <text>` → expect `ENGINE piper`.
5. Verify: `voice test` → `voice submit <wav>` → hold-key full loop →
   mute/unmute → `/estop on|off` → `/internal/status` → Telegram `/tasks`.
6. Tag `v4-phase6` (release hardening later tagged `v4.0`).

## Rollback plan

1. Revert the Phase 6 commit (or redeploy `v4-phase5`) — Telegram and the
   device task pipeline never depend on `device_voice` or `device_voice.ts`.
2. Desktop: `voice.enabled: false` in `~/.orbit/device.json` (or re-run
   `start-agent.ps1` from the previous build) — voice is opt-out per device
   and cannot break polling even when broken.
3. Tables are additive — leave `device_voice` or `DROP TABLE device_voice;`.
4. Hotkey is freed the moment the listener process stops; no global state.

## Known limitations / later work

- Wake word (optional per spec) — deferred, see decisions table.
- Mic loopback E2E (speakers → mic) is inherently lossy: one run transcribed
  as Urdu; the pipeline itself handled it gracefully (reply noted the
  language, no task claimed). Deterministic tests use `voice submit`.
- Hindi TTS: no Hindi voice is installed (SAPI default and the Piper English
  voice are Latin-script); Devanagari replies fall back to SAPI with the
  same pre-existing limitation.
- The early-results stash is persisted (fixed at `v4.0`) but bounded to 50
  entries; older unclaimed ids are dropped by design.
