# ORBIT 5.0 — Implementation Report

Released 2026-12-13 from `orbit-v5/`, the working fork of the frozen
`orbit-v4/` snapshot. Same Worker (`orbit-bot`), same D1 (`orbit`), same
credentials — v5 changes code, schema (additive only) and the desktop agent
target; nothing about the hosting model changed.

## Release artifacts

| Phase | Tag | Commit | Date |
|---|---|---|---|
| 0 — fork | `v5-phase0` | `2ac1746` | 2026-12-09 |
| 1 — personality | `v5-phase1` | `8d4fae6` | 2026-12-09 |
| 2 — reminders | `v5-phase2` | `dc3ef6a` | 2026-12-12 |
| 3 — voice overhaul | `v5-phase3` | `5bb0cfb` | 2026-12-13 |
| 4 — cross-surface integration | `v5-phase4` | `6d0d31d` | 2026-12-13 |
| 5 — tests, security, docs | `v5.0` | (this release) | 2026-12-13 |

Schema: migration `0014_reminders.sql` (new `reminders` table) and
`0015_voice_confidence.sql` (adds `confidence` to `voice_notes`), both
applied to remote D1 — 25 application tables. Deploy:
`cd orbit-v5/bot && npx wrangler deploy`; migrations:
`npx wrangler d1 migrations apply orbit --remote`.

## Phase 1 — Personality system

Central tone config (humour, verbosity, formality, emoji, sarcasm) lives in
D1 `meta` and is editable without code changes: `/personality`
(show/patch/reset) or natural language through the `set_personality` tool.
Humour defaults to **high** with structural anti-repetition — a daily
register rotation varies style day to day, and the persona block forbids
reusing anything already present in the conversation history. Deterministic
keyword classification turns humour off for emergencies and caps it during
focused work. The persona block is injected into every LLM surface (chat
text + voice, desktop voice, briefing, discovery, weekly review) and is
tone-only: facts, tool results, dates and confirmations are never shaped by
it, and errors stay plain. Every config change is audited.

Docs: `docs/personality.md`. Tests: 40 (bot).

## Phase 2 — Reminders (alarm-style, exactly-once)

New `reminders` table (migration 0014) models delivery objects distinct from
`schedules` (day shape). State machine:
`pending → delivering → delivered → completed` (+ `cancelled`/`failed`).

- **Creation:** natural language and `/remind`, `/reminders`,
  `/cancelreminder`; ambiguous dates/times are clarified, never guessed;
  leading-zero hours are 24 h; parsed times must consume the whole string.
- **Exactly-once:** atomic SQL claim (SQLite serializes writers), status
  transitions guarded in one place, idempotency key `chat|title|due`.
  `delivered` is written only **after** Telegram accepts the send —
  `last_error` records the API failure otherwise.
- **Delivery:** alarm message with Done / Snooze 5·15·30 / Reschedule
  buttons (protocol tokens `rem:<id>:<action>`, handled without a model);
  recurring rows get an explicit Stop so Done never silently kills a series.
  Reschedule stores the follow-up prompt in `meta` with a 10-minute TTL.
- **Overdue honesty:** one-time reminders inside a 6 h grace fire late with
  a lateness note; beyond grace they fail (`missed…`) instead of flooding;
  recurring rows past grace advance silently (at most one late message).
- **Scheduling:** the sweep rides the existing `*/15` cron slot — no new
  trigger (free plan caps at 5). All state is in D1, so restarts, deploys
  and downtime never lose or double-send a reminder.

Live-verified 2026-12-12 across 10 scenarios including restart survival,
duplicate-sweep safety, missed-expiry and Telegram-failure paths.
Docs: `docs/reminders.md`. Tests: 97 (bot).

## Phase 3 — Voice recognition overhaul

Diagnosis-led (`docs/voice-diagnosis.md`): after evaluating Groq, OpenAI,
Deepgram, Google and local Whisper, **Workers AI whisper stays** — every
alternative needs a new paid key or an undocumented dependency.

- **Confidence tiers:** `base = clamp01((meanLogprob + 1.2) / 0.95)`
  weighted by segment span, with compression (≥2.4 → −0.20) and
  speech-ratio (<0.35 → −0.15) penalties; tiers ≥0.65 high, ≥0.35 medium,
  else low; missing metadata → undefined (treated medium, never blocks).
- **Layered enforcement:** low-confidence transcripts get a deterministic
  read-only tool gate (`voice_write_blocked` audit on any mutating call) —
  no model cooperation required; destructive-at-any-confidence is a prompt
  hard rule requiring explicit confirmation. Language labels only when
  `language_probability ≥ 0.65` and text ≥ 12 chars.
- **Preprocessing:** `vad_filter: true` +
  `condition_on_previous_text: false` — benchmarked live, silence now
  fails closed (empty transcript, 876 ms) instead of producing the phantom
  `"Thank you."` (2367 ms before).
- **Shared intent:** one transcript wrapper/marker format for text and
  voice; the transcript-correction loop covers the current interaction only
  — no training on private data.
- **TTS:** `toSpeakable()` at the single `VoiceSubsystem.speak()` choke
  point in the desktop agent — no markdown, URLs, code or flag emoji read
  aloud; Piper-first (optional local install) with SAPI fallback.

Live E2E: a forged low-confidence marker was blocked from writes and the
follow-up confirmation created a real reminder; a real voice note
(`orbit-voice-0005`) transcribed with `conf=high` and its marker persisted
in history. Migration 0015 applied. Docs: `docs/voice.md` pointer +
`docs/voice-diagnosis.md` §8–§10. Tests: 22 new bot + 9 new desktop.

## Phase 4 — Cross-surface integration

- Due-today reminders embed a deterministic `Reminders:` block in the
  briefing (marked verbatim for the model), `/schedule`, `/status` and
  `/today` including refresh buttons — `formatUpcomingReminders` +
  `upcomingReminderRows`, chat-scoped for day views, home-chat-scoped for
  scheduled jobs (verified: a failed row on another chat never leaks).
- The 06:00 proactive check escalates reminders that failed delivery in the
  last 24 h — otherwise delivery failures are silent in Telegram.
- Weekly review reports reminder throughput (created / completed / failed).
- **Bug fix:** weekly stats interpolated D1 row objects
  (`records added: [object Object]`) — all counts now unwrap `.n`. The job
  had never run before v5 (Sunday cron), so the bug was latent; fixed and
  verified by expression repro + a forced live run.
- Desktop agent cutover: scheduled task `ORBIT-Desktop-Agent` re-registered
  against `orbit-v5/desktop`; agent rebuilt and running (`orbit-dev-0002`).
- Verification endpoints: `/internal/proactive?dry=1` and
  `/internal/briefing?dry=1` return the composed message without claiming
  the day or sending — both confirmed to contain the reminders block live.

Docs: `docs/reminders.md` day-surface section. Tests: 5 new.

## Phase 5 — Test matrix, security, docs

### Test matrix (671 tests: 555 bot + 116 desktop, all green)

| Area | Matrix item | Coverage |
|---|---|---|
| Personality | humour calibration, anti-repetition, config edit, no invented facts, cross-surface | 40 unit tests; persona injected on every surface (code-reviewed, briefing live) |
| Reminders | duplicate execution | unit: in-flight claim skip + idempotency keys; live: duplicate sweep no-op |
| Reminders | restart survival | unit: stuck-claim recovery; live: restart during pending → fired once |
| Reminders | missed (overdue) | unit: 6 h grace + honest expiry; live: expired row verified |
| Reminders | delivery failure | unit: state-machine guards; live: bad-chat row → `failed` + `last_error`; Phase 4 escalation live |
| Reminders | concurrency | unit: atomic claim semantics (D1 serializes writers); `delivering` recovery guarded |
| Voice | Hindi / Punjabi | unit: Devanagari/any-script transcripts + language-label logic; **live STT pending user-recorded notes** (see blocked) |
| Voice | noise | unit: compression penalty; live: VAD benchmark (diagnosis §8) |
| Voice | low volume / silence | unit: speech-ratio penalty + hallucination guard; live: silence fails closed in 876 ms |
| Voice | long recordings | unit: duration limit + >32K chunked round-trip |
| Voice | corrupt audio | unit: empty/punctuation-only transcript guards fail closed |
| Voice | provider failure / timeout | unit: error propagation, retry then throw after exhaustion |
| Integration | cross-surface reminders | 5 unit tests (format + status/today wiring) + live dry-run of briefing/proactive |

Externally blocked (reported, **not claimed as passed**): live Hindi/Punjabi
voice-note STT (needs user recordings), Hindi TTS voice (no installed
voice), n8n live E2E, fine-grained `GITHUB_TOKEN`, OpenMausBot adapter.

### Security re-check

- **Voice never bypasses approvals:** `createTask` is the only path to task
  creation (two call sites, both channel-agnostic); no voice-conditional
  branch exists anywhere in `bot/src`. SENSITIVE tasks queue for explicit
  `/approve`, bound byte-for-byte to action+params with a 30-minute TTL.
  Voice adds two extra layers on top: the low-confidence read-only tool
  gate (deterministic, audited) and the destructive-confirm prompt rule.
- All v4 security intact: allowlisted senders, private chats only, webhook
  secret token, internal endpoints keyed by `BRIEFING_KEY`, audit log on
  personality/approval/gate events, no hardcoded secrets.
- `gitleaks detect` clean on the whole tree (the known `generic-api-key`
  false-positive on the phrase `size/duration` is avoided by wording).

### Documentation

README (status table, test counts, deploy/migrate commands), CHANGELOG
(phase entries), `docs/personality.md`, `docs/reminders.md` (incl.
day-surface integration), `docs/voice-diagnosis.md` (§8 benchmark,
§9/§10), architecture evolution note, this report.

## Rollback

`orbit-v4/` is frozen and untouched; the Worker and D1 are shared, so a
code rollback is `git checkout v5-phaseN -- orbit-v5 && cd orbit-v5/bot &&
npx wrangler deploy`. Migrations are additive (new table, new column) —
rolling back code never breaks the schema. Per-phase tags make any phase
the rollback point; `orbit-v4/` remains the pre-5.0 baseline.

## Verification honesty

Live claims in this report were executed against the deployed Worker
(dry-run endpoints, forced cron runs, real Telegram deliveries, D1 state
checks). Unit claims map to the 671-test suite. Items that could not be
executed in this environment are listed under "Externally blocked" and are
not marked as passing anywhere.
