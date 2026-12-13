# Changelog

Notable changes to ORBIT. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/).

ORBIT 1.0-3.0 predate this file: their history lives in git and in the
frozen `orbit-v1/`-`orbit-v3/` snapshots (see the repository root README).
Each phase shipped with its own doc, tests, tag and rollback plan.

## [5.0.0] - 2026-12-13

ORBIT 5.0 develops in `orbit-v5/` (forked from the frozen `orbit-v4/`,
same Worker, same D1, additive migrations only).

### Phase 1 - Personality system - `v5-phase1`, 2026-12-09

- Central tone config (humour, verbosity, formality, emoji, sarcasm) stored
  in D1 `meta`, editable at runtime via `/personality` (show/patch/reset)
  or natural language through the `set_personality` tool — no code changes.
- Context-calibrated humour, deterministic keyword classification:
  emergency (estop or crisis wording) = humour off, focused work = capped
  low, casual = configured level (default **high** per Phase 1 decision).
- Anti-repetition is structural: a daily register rotation varies the
  style day to day, and the persona block forbids reusing anything already
  said in the conversation history (plus no forced references, performances,
  insults, emoji spam, or filler).
- Persona block injected into every LLM surface: chat (text + voice),
  desktop voice, briefing, discovery, weekly review. Cron surfaces run
  capped (`focused`); a config read failure never breaks a scheduled job.
- Personality is tone only: the block restates that facts, tool results,
  dates and confirmations are never shaped by it; errors stay plain.
- Every config change is audited (`personality_updated`/`personality_reset`).
- Docs: `docs/personality.md`. Tests: 40 new (435 bot total).

### Phase 2 - Reminders (alarm-style, exactly-once) - `v5-phase2`, 2026-12-12

- New `reminders` table (migration `0014`, additive): one-time and
  recurring reminders as delivery objects, distinct from `schedules`
  (which model the shape of the day). State machine:
  `pending → delivering → delivered → completed` (+ `cancelled`/`failed`);
  `pending → completed` is rejected.
- Exactly-once delivery: atomic SQL claim (`pending → delivering`) makes
  duplicate/overlapping sweeps safe; `delivered` is set only after Telegram
  accepts the message; crashed sends are recovered or failed after 3
  attempts; idempotency key (`chat|title|due`) absorbs webhook redeliveries
  and repeated voice transcripts.
- Natural-language creation and management: `/remind`, `/reminders`,
  `/cancelreminder` commands (deterministic, no model) plus the
  `create_reminder` / `list_reminders` / `update_reminder` tools for text
  *and* voice. Ambiguous times (`9 to call mom`) return a clarify question —
  the parser never guesses; multiple matching reminders are listed and the
  user picks.
- Alarm-style Telegram delivery with protocol buttons handled without a
  model: Done (one-time → completed; recurring acknowledges), Snooze
  5/15/30, Reschedule (10-minute prompt captures the next message as the
  new time; `/cancel` aborts), Stop (recurring). Works even when the LLM
  quota is spent.
- Honest overdue handling: one-time ≤6h late sends with a lateness note,
  >6h expires to `failed` (visible, never replayed); recurring ≤3h late
  sends once then advances, >3h advances silently (no backlog flood).
- Scheduling rides the existing `*/15` cron slot (watchtower + automation +
  reminders in one `Promise.all`) — no new trigger, briefings/follow-ups/
  monitoring untouched. Manual trigger + state dump:
  `GET /internal/reminders?key=…[&state=1]`.
- Live-verified on production: create → fire → Done; sequential and
  parallel sweeps send exactly once; snooze/reschedule/stop callbacks;
  missed-expiry, delivery-failure (3 attempts → failed), recurring advance;
  NL create (one-time + recurring), clarify path, redeploy-with-pending
  restart survival.
- Docs: `docs/reminders.md`. Tests: 93 new (528 bot total).

### Phase 3 - Voice recognition overhaul - `v5-phase3`, 2026-12-12

- Diagnosis-first: provider evaluation and design decisions written up in
  `docs/voice-diagnosis.md` (Workers AI whisper kept; no new keys, no new
  paid dependencies).
- Preprocessing: `vad_filter: true` + `condition_on_previous_text: false`
  on the whisper adapter. Live before/after benchmark (diagnosis §8):
  silence stopped producing the phantom `"Thank you."` transcript and now
  fails closed; correct transcripts unchanged; latency same class.
- Confidence tiers: whisper segment metadata (`avg_logprob`,
  `compression_ratio`, speech share) → `high`/`medium`/`low`
  (`classifyConfidence`). Tier stored on `voice_notes`/`device_voice`
  (migration `0015`, additive) and carried in the transcript marker.
- Deterministic write gate inside the shared tool loop: `low`-confidence
  voice transcripts may run read-only tools only; every write is blocked
  with instructions for the model to ask for confirmation (typed replies
  are ungated). Text messages are never gated. Blocked calls are audited
  (`voice_write_blocked`). Live E2E: forged low-confidence marker created
  no reminder until the user confirmed.
- Language label gating: marker shows the detected language only when
  `language_probability ≥ 0.65` and the text is ≥ 12 characters — no more
  flapping labels on one-word utterances.
- Correction loop: SYSTEM_PROMPT rules make the user's correction
  authoritative for the conversation; destructive voice actions confirm
  first at any confidence.
- TTS polish (desktop): `toSpeakable()` at the `speak()` choke point —
  markdown, fenced code, URLs (→ "link") and emoji are never spoken;
  display text unchanged.
- Tests: 22 new bot + 9 new desktop (**550 bot + 116 desktop** green).

### Phase 4 - Integration - `v5-phase4`, 2026-12-13

- Due-today reminders now ride every day-shaped surface: briefing, `/schedule`,
  `/status`, `/today` (incl. refresh buttons) embed a deterministic
  `Reminders:` block (`formatUpcomingReminders`); the briefing prompt marks it
  verbatim so the model only mentions conflicts.
- Proactive check (06:00 IST) escalates reminders that failed delivery in the
  last 24 h — delivery failures are otherwise silent in Telegram.
- Weekly review reports reminder throughput (created / completed / failed).
- Day views are chat-scoped; briefing/proactive/weekly use the home chat, so
  rows on other chats never leak (verified: bad-chat test row excluded).
- Desktop agent cutover: scheduled task `ORBIT-Desktop-Agent` re-registered
  against `orbit-v5/desktop` (was orbit-v4); agent rebuilt and running.
- Bug fix: weekly-review stats interpolated D1 row objects (`records added:
  [object Object]`); all counts now unwrap `.n` — the job had never run
  before v5 (weekly cron is Sunday), so the bug was latent until now.
- Verification endpoints: `/internal/proactive?dry=1` and
  `/internal/briefing?dry=1` return the composed message without claiming the
  day or sending.
- Tests: 5 new (**555 bot + 116 desktop** green).

### Phase 5 - Test matrix, security, docs - `v5.0`, 2026-12-13

- Full test matrix mapped to coverage: personality (40), reminders
  (duplicate-execution / restart / missed / delivery-failure / concurrency),
  voice (Hindi-Punjabi script handling, noise, low-volume/silence, long,
  corrupt, provider-failure, timeout), integration (cross-surface).
  Externally blocked items (live Hindi/Punjabi voice notes, Hindi TTS voice,
  n8n E2E, fine-grained GITHUB_TOKEN, OpenMausBot adapter) are reported as
  pending, never as passing.
- Security re-check: `createTask` is the only task-creation path (two
  channel-agnostic call sites — no voice-conditional branch exists); voice
  only adds layers (low-confidence read-only tool gate + destructive-confirm
  rule) on top of the hard SENSITIVE approval flow. gitleaks clean.
- Docs: `docs/v5-report.md` (implementation report), architecture evolution
  entry + personality/reminders component bullets, README status table
  complete, `docs/reminders.md` day-surface section.
- Tests: **555 bot + 116 desktop** green; typecheck clean both packages.

## [4.0.0] - 2026-12-09

All six roadmap phases (`docs/assessment.md` §8) are shipped, live-verified
and tagged `v4-phase1`-`v4-phase6`, plus release hardening below.

### Phase 1 - ORBIT Voice (Telegram) - `v4-phase1`, 2026-12-07

- Voice notes -> Workers AI whisper -> the existing message pipeline.
- Interchangeable `Transcriber` interface (swap STT provider without touching
  routing); English/Hindi/Hinglish handled by whisper language detection.
- Validation (type, size and duration limits), transcription dedup, failed-
  transcription replies, never treat uncertain transcription as a deadline.
- Audio retained only as long as needed to transcribe.

### Phase 2 - Desktop foundation - `v4-phase2`, 2026-12-07

- Windows agent daemon (`orbit-v4/desktop`) with device pairing and bearer
  auth; authenticated polling of a new task ledger.
- Task states: QUEUED / WAITING_FOR_DEVICE / WAITING_FOR_APPROVAL / RUNNING /
  VERIFYING / COMPLETED / FAILED / CANCELLED / EXPIRED; idempotent execution;
  no success claim without server-side verification.
- Four permission categories (READ / PREPARE / EXECUTE / SENSITIVE);
  SENSITIVE approvals name the exact action, target and parameters;
  short-lived grant tokens, expiry, audit log, cancellation, `/estop`
  emergency stop, revocation. No unrestricted remote shell, no blanket grants.
- Offline queueing proven; `audit_log` records every device action.

### Phase 3 - Computer execution - `v4-phase3`, 2026-12-07

- `AgentAdapter` interface with the OpenCode adapter as first implementation
  (headless `opencode run` + background service API); controlled terminal,
  workspace file editing, required verification line relayed to audit.
- External-tool audit: MARK-LVII (CC BY-NC - patterns only, no code reuse)
  and OpenMausBot (Apache-2.0 - integration target, see below).

### Phase 4 - Watchtower - `v4-phase4`, 2026-12-07

- Monitors (URL / content / GitHub / e-commerce adapters), snapshots,
  baselines, exactly-once change alerts to Telegram.
- SSRF-guarded fetches (no loopback/private/metadata targets, redirect
  re-validation) reused later by the n8n adapter.

### Phase 5 - Automation ecosystem - `v4-phase5`, 2026-12-08

- GitHub Actions dispatch (`workflow_dispatch` + `repository_dispatch`, fixed
  host, numeric run ids) and n8n integration as **coordinated** workflows:
  authenticated outbound webhook + callback webhook - n8n itself is not
  rebuilt.
- Runs tracked in `automation_runs`; completion only from a verified callback
  (success/failure/timeout), request bodies audited without tokens.

### Phase 6 - Voice-first desktop - `v4-phase6`, 2026-12-09

- Hold-to-talk `Ctrl+Alt+R` (PowerToys-safe, configurable) -> raw WAV upload
  to `POST /device/voice` -> whisper -> the *same* `handleMessage` pipeline as
  Telegram -> reply spoken back, tasks tracked, **verified** result spoken
  once the task reaches a terminal state.
- Idempotent utterance keys, size and duration limits, energy gate
  (`too_quiet` - rejects digital silence before any AI call, after live
  testing showed whisper hallucinating on it), `device_voice` table
  (migration 0013), voice audit events, minimal audio retention.
- Mute (flag file) and `/estop` wired into voice state; voice failures never
  affect the poll loop; `voice status|mute|unmute|test|say|submit` CLI.

### Release hardening - 2026-12-09

- **Piper-first TTS**: `voice/install-piper.ps1` installs local Piper
  (standalone binary + `en_US-lessac-medium`, ~90 MB, $0, offline) into
  `%LOCALAPPDATA%\Orbit\piper`; `tts.ps1` uses Piper for Latin text and falls
  back to Windows SAPI automatically (missing install, synthesis failure,
  Devanagari text). Engine used is logged (`voice: tts engine=…`).
- **Restart-safe race handling**: the early-completion stash (task finished
  before its voice reply arrived) now persists in `voice-state.json`, so a
  restart inside that window loses no announcement.
- This changelog and `docs/v4-report.md` (full ORBIT 4.0 report).
- Backup scripts extended to **24 tables** (`device_voice` added).
- **Backup pipeline repaired**: the scheduled 21:00 auto-backup commit was
  failing silently (gitleaks lives in the WinGet Links dir, which the
  task's registry PATH does not include). The scripts now prepend that dir
  and log the real exit code, the task no longer stops when unplugged and
  catches up missed runs, and the pre-commit hook falls back to the winget
  gitleaks location. A gitleaks `generic-api-key` false positive on the
  phrase "size/duration" was reworded.

### Security

- Private GitHub repository; gitleaks scan + pre-commit hook; no secrets,
  keys, backups or personal data committed; `.env.example` documents names
  only; credentials live in Worker secrets / local gitignored files.
- Device endpoints authenticated by per-device bearer tokens; internal
  endpoints key-protected; Telegram webhook secret-token verified.
- Permission model as in Phase 2: no unrestricted shell, no permanent blanket
  grants, SENSITIVE actions always explicit and audited.
- Watchtower/n8n outbound fetches SSRF-guarded; GitHub calls fixed-host.

### Known limitations (deliberate)

- **Wake word deferred** - optional in the spec; would add an always-on mic
  and an audio-model dependency. Push-to-talk is the interaction.
- **n8n live E2E** - the local n8n instance is not internet-reachable;
  `N8N_WEBHOOK_BASE` stays unset until a tunnel/VPS exists. The adapter is
  proven against a public receiver.
- **OpenMausBot adapter** - repo audit complete (Apache-2.0; stdio MCP +
  headless `--json` CLI; approvals intentionally not exposed via MCP).
  Adapter deferred: the tool is not installed here, and untested features
  are not shipped. The `AgentAdapter` interface is ready for it.
- **Hindi TTS** - no Hindi voice is installed (SAPI default speaks Latin
  text only; Piper voices are English). Hindi replies fall back to SAPI with
  the same pre-existing limitation.
- **`GITHUB_TOKEN` hardening** - currently the `gh` CLI OAuth token
  (repo scope); a fine-grained PAT scoped to Actions is recommended.

[4.0.0]: https://github.com/Aarav-coder6943/Orbit/releases/tag/v4.0
