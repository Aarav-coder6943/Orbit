# ORBIT 4.0 - Full Report

**Status:** complete and live · **Dates:** 2026-12-07 -> 2026-12-09
**Repository:** private `github.com/Aarav-coder6943/Orbit` · **Tags:**
`v4-phase1`-`v4-phase6` + `v4.0` · **Live Worker:** `orbit-bot.aaravdevs.workers.dev`
(same Worker and D1 database as ORBIT 3.0 - v3 stays deployable as a rollback)

---

## 1. Executive summary

ORBIT 4.0 evolved the existing ORBIT 3.0 (a serverless Telegram bot that
tracks projects, deadlines and briefings) into a personal autonomy platform
across six phases, without rebuilding or breaking anything that worked:

1. **Telegram voice notes** are transcribed and routed through the same
   pipeline as text.
2. A **Windows desktop agent** pairs with the cloud, executes a verified
   task ledger under a four-category permission model, with approvals and an
   emergency stop.
3. **Coding-agent execution** through a pluggable `AgentAdapter` (OpenCode
   first) with mandatory verification lines - never claim success unverified.
4. **Watchtower**: external monitors with SSRF-guarded fetches and
   exactly-once change alerts.
5. **Automation coordination**: GitHub Actions and n8n driven by
   authenticated webhooks, completed only on verified callbacks.
6. **Voice-first desktop**: hold-to-talk speech in, a real desktop action
   executed, and the *verified* result spoken back - fully local, $0 cost.

Everything shipped with unit tests, live end-to-end verification, docs, a
git tag and a rollback plan, per the original brief.

**Quality gate:** 502 tests green (395 bot + 107 desktop), TypeScript
typecheck clean in both packages, gitleaks clean, no secrets committed.

---

## 2. Delivery table

| Phase | Scope | Tag | Shipped | Key verification (live) |
|---|---|---|---|---|
| 1 | ORBIT Voice (Telegram STT) | `v4-phase1` | 2026-12-07 | voice note captured into a record with correct basis; failed transcription handled; dedup proven |
| 2 | Desktop foundation | `v4-phase2` | 2026-12-07 | Telegram request executed on the laptop with approval; offline queueing proven; `/estop` stops dispatch; audit rows |
| 3 | Computer execution | `v4-phase3` | 2026-12-07 | "build X in dir Y" ran to verified completion (changed files + verification line in audit) |
| 4 | Watchtower | `v4-phase4` | 2026-12-07 | monitor created -> snapshot -> change -> exactly-once alert; SSRF targets blocked |
| 5 | Automation ecosystem | `v4-phase5` | 2026-12-08 | GitHub Actions dispatched (workflow + repository dispatch); n8n webhook round-trip against a public receiver; verified-only completion |
| 6 | Voice-first desktop | `v4-phase6` | 2026-12-09 | full loop x2: hold key -> mic -> "Open the notepad." -> task -> COMPLETED -> reply **and** verified result spoken; mute, estop, idempotency, silence-rejection all proven |

Post-release hardening (2026-12-09, tagged `v4.0`): Piper-first TTS with
SAPI fallback, restart-safe voice race handling, this report, `CHANGELOG.md`,
24-table backups.

---

## 3. What runs where

```
Telegram ──push──▶ Worker (orbit-bot, Cloudflare)
                     ├── LLM tool-loop (OpenRouter free models)
                     ├── D1 "orbit" (24 tables)
                     ├── /device/*     ← desktop agent (bearer auth)
                     ├── /device/voice ← raw WAV → whisper → same pipeline
                     ├── /internal/*   ← key-protected ops endpoints
                     └── cron → briefings / proactive checks ──▶ Telegram

Windows laptop ──poll──▶ desktop agent (orbit-v4/desktop, node daemon)
                     ├── task execution (approvals, VERIFYING, audit)
                     ├── AgentAdapter → OpenCode (verified runs)
                     ├── push-to-talk (ptt.ps1) → upload → spoken reply
                     └── TTS: Piper (local) → SAPI fallback
```

- **Cloud keeps working while the laptop is offline** (webhook + cron model
  unchanged from 3.0; the agent queues while disconnected).
- The laptop agent never holds Telegram or OpenRouter credentials; it holds
  only its own device token.
- Deployment is always `cd orbit-v4/bot && npx wrangler deploy`; migrations
  apply with `npx wrangler d1 migrations apply orbit --remote` (0001-0013,
  all applied).

---

## 4. Feature detail (by phase)

### Phase 1 - Telegram voice (`docs/voice.md`)
Whisper via Workers AI behind a `Transcriber` interface (provider-swappable),
English/Hindi/Hinglish via language detection, size, duration and type limits,
dedup, graceful failure replies, no deadline ever inferred from an uncertain
transcription, minimal audio retention.

### Phase 2 - Desktop foundation (`docs/device.md`)
Device pairing, authenticated polling, the full task ledger with nine
states, idempotent execution, server-side verification before any COMPLETED
claim, four permission categories (READ/PREPARE/EXECUTE/SENSITIVE),
short-lived grant tokens with expiry + revocation, approvals naming exact
action/target/params, audit log, `/estop` emergency stop. **No unrestricted
remote shell; no blanket permanent grants.**

### Phase 3 - Computer execution (`docs/agent.md`)
`AgentAdapter` interface; OpenCode adapter (headless run + background
service); controlled terminal and workspace editing; every run appends a
verification requirement and relays the result to audit. External-tool
audit performed first: MARK-LVII (CC BY-NC -> patterns only, no code reuse),
OpenMausBot (Apache-2.0 -> integration target).

### Phase 4 - Watchtower (`docs/watchtower.md`)
Monitors table + URL/content/GitHub/e-commerce adapters, snapshots and
baselines, deduplicated exactly-once alerts, all outbound fetches
SSRF-guarded (loopback/private/metadata blocked, redirects re-validated).

### Phase 5 - Automation (`docs/automation.md`)
GitHub Actions dispatch through fixed-host API calls (numeric run ids,
pattern-checked refs) and n8n as a *coordinated* system: authenticated
outbound webhook to a workflow + callback webhook back - not a rebuild of
n8n. Runs tracked in `automation_runs`; success only from a verified
callback; payloads audited without tokens.

### Phase 6 - Voice-first desktop (`docs/voice-desktop.md`)
Full loop: hold `Ctrl+Alt+R` -> winmm capture (16 kHz WAV) -> `POST
/device/voice` (device bearer, idempotency key, size and duration limits,
energy gate) -> whisper -> **the existing `handleMessage` pipeline** (tools,
smart capture, approvals all apply) -> reply captured via
AsyncLocalStorage and spoken -> task executed by the agent -> **verified
result spoken once**. Mute flag file, `/estop` propagation, FIFO TTS with
interruption, audio deleted right after upload, voice failures can never
kill the poll loop. CLI: `voice status|mute|unmute|test|say|submit`.

---

## 5. Testing & live evidence

| Suite | Count | Command |
|---|---|---|
| Bot (unit/integration, vitest) | **395** | `cd orbit-v4/bot && npm test` |
| Desktop agent (vitest) | **107** | `cd orbit-v4/desktop && npm test` |
| Typecheck | clean | `npx tsc --noEmit` in each package |

Representative live E2E results (2026-12-09, Phase 6):

- Benign utterance: 200 in 17.3 s with transcript + captured LLM reply;
  duplicate POST replayed in 0.8 s; digital silence rejected `too_quiet` in
  0.8 s **with no whisper/LLM call**.
- Full loop x2 (synthetic key hold + speaker loopback): transcript "Open the
  notepad." -> `orbit-task-0012/0013 open_app` -> executed -> COMPLETED ->
  reply and verified result spoken; `pending_voice_tasks` drained to `[]`.
- Race fix verified live: a task completing before its voice reply arrived
  was announced anyway; the stash now also survives restarts (unit-tested).
- `/estop on|off` idles/resumes the agent; Telegram webhook regression
  clean under `wrangler tail`; audit rows (`voice_utterance`,
  `voice_rejected`) present; `/internal/status` reports `device_voice_today`.
- TTS engine matrix: auto -> `ENGINE piper`; forced SAPI; auto with Piper
  absent -> SAPI; Devanagari -> SAPI; empty text -> silent success.

Three bugs were found **only by live E2E** (unit tests could not catch them)
and fixed with regression tests: the AUDIO-line parser regression, the
task-completion/voice-reply race, and whisper's silence hallucination.

---

## 6. Security posture vs. the original brief

| Requirement | Status |
|---|---|
| Private GitHub repo, git history preserved | ✅ private; `orbit-v1..v3` frozen, v4 additive on top |
| Changelogs, tags | ✅ `CHANGELOG.md` + per-phase docs; tags `v4-phase1`-`v4-phase6`, `v4.0` |
| Comprehensive `.gitignore`, `.env.example` | ✅ (names only, no values) |
| Secret scanning + pre-commit | ✅ gitleaks + pre-commit hook, clean |
| Never commit keys/backups/personal data | ✅ secrets live in Worker secrets / gitignored local files |
| No unrestricted remote shell | ✅ fixed action set; shell only via approval-gated, audited execution |
| No blanket permanent grants | ✅ short-lived tokens, expiry, revocation, audit |
| SENSITIVE = explicit exact action/target/params | ✅ approvals carry all three; cannot be pre-granted |
| Emergency stop / cancellation | ✅ `/estop` halts dispatch and voice; per-task cancel |
| Task ledger states + idempotency | ✅ nine states; replays safe; COMPLETED only after server verification |
| Never claim success without verification | ✅ device completion is verified server-side; agent runs require a verification line; n8n/GitHub completion only from verified callbacks |
| Official APIs only; don't rebuild n8n | ✅ webhooks + official REST APIs; n8n coordinated, not replaced |
| Minimize OpenRouter calls (free tier) | ✅ deterministic paths for briefings/proactive; energy gate avoids phantom LLM calls; `LLM_DAILY_LIMIT=45` |
| Stable interfaces, few dependencies | ✅ `Transcriber`/`AgentAdapter`/voice deps injected; new deps: none at runtime (Node built-ins + PowerShell + optional local Piper) |
| Don't claim features until tested | ✅ every claimed feature has live evidence above; untested items are listed as gaps, not features |

---

## 7. Cost

$0 recurring. Cloudflare Workers/D1 free tiers, OpenRouter free models,
Workers AI whisper (separate free pool from OpenRouter), Windows SAPI and
local Piper TTS, local PowerShell audio capture. No paid service was added
in 4.0.

---

## 8. Decisions and deviations (with rationale)

| Decision | Rationale |
|---|---|
| TTS: **Piper first, SAPI fallback** (spec said Piper first, MeloTTS fallback) | Piper installed as planned; MeloTTS is not actually available on Workers AI (the assessment conflated it), and SAPI is a zero-install, always-present fallback. Deviation resolved at release: Piper is now the primary engine. |
| Wake word deferred | Marked optional in the spec; an always-on mic + audio-model dependency for no core gain. PTT is the interaction; revisit only with a concrete need. |
| STT stays Workers AI (not local faster-whisper) | Spec allowed either; Workers AI avoids a model + inference stack on the laptop and is already proven. |
| Hotkey `Ctrl+Alt+R` instead of `Ctrl+Alt+Space` | PowerToys owns Ctrl+Alt+Space on this machine (probe-verified); hotkey is configurable. |
| Energy gate (`too_quiet`) | Live finding: whisper hallucinated "Thank you." on digital silence, burning an LLM call. Silence is now rejected before any AI call. |
| Same Worker/D1 as 3.0 | No rebuild, no data migration, instant rollback to v3 deploy. |
| OpenMausBot adapter deferred | Tool not installed on this machine; shipping an adapter that cannot be E2E-tested would violate "don't claim features until tested". Audit completed; interface ready. |

---

## 9. Known gaps and follow-ups

1. **n8n live E2E** - blocked on an internet-reachable n8n (tunnel or VPS);
   `N8N_WEBHOOK_BASE` unset, `/auto n8n` reports "not configured".
   The adapter itself is proven against a public receiver.
2. **`GITHUB_TOKEN` hardening** - currently the `gh` CLI OAuth token
   (repo scope); replace with a fine-grained PAT scoped to Actions only.
3. **OpenMausBot adapter** - audit complete (Apache-2.0; stdio MCP +
   headless `--json` CLI; approvals intentionally not exposed via MCP);
   build it once the tool is installed, behind the existing `AgentAdapter`.
4. **Hindi TTS voice** - neither SAPI (default) nor the installed Piper
   voice speaks Hindi; add a hi_IN voice or accept Latin-only speech.
5. **Voice early-result stash** is now persisted (fixed at release), but
   still bounded to 50 entries - older unclaimed ids are dropped by design.
6. **Backup task pre-emption** - `scripts/backup.ps1` commits with an
   "auto-backup" message whenever it runs (daily 21:00); release commits
   must land before it, or be re-based with `git reset --soft`.

---

## 10. Operations

- **Deploy:** `cd orbit-v4/bot && npx wrangler deploy`
- **Migrations:** `npx wrangler d1 migrations apply orbit --remote` (0001-0013 applied)
- **Desktop:** `cd orbit-v4/desktop && npm run build && .\start-agent.ps1`
  (task `ORBIT-Desktop-Agent` auto-starts it at logon)
- **TTS setup (once):** `powershell -File desktop\voice\install-piper.ps1`
  (optional - SAPI works without it)
- **Backups:** `scripts/backup.ps1` daily 21:00 (git + OneDrive + D1 JSON,
  **24 tables**)
- **Rollback:** redeploy tag `v4-phase5` (or earlier); desktop voice can be
  disabled with `voice.enabled: false` in `~/.orbit/device.json`; tables are
  additive. See each phase doc's rollback section.
- **Health:** `/internal/status` (key-protected) - counters incl.
  `device_voice_today`; `voice status` on the laptop for agent state.

## 11. Artifact index

| Artifact | Location |
|---|---|
| Phase docs | `docs/voice.md`, `device.md`, `agent.md`, `watchtower.md`, `automation.md`, `voice-desktop.md` |
| Roadmap / audit | `docs/assessment.md` §8 |
| Changelog | `CHANGELOG.md` |
| Core voice module | `bot/src/device_voice.ts` (+ migration `0013_device_voice.sql`) |
| Desktop voice subsystem | `desktop/src/voice.ts`, helpers `desktop/voice/*.ps1` |
| Tests | `bot/tests/` (395), `desktop/tests/` (107) |
| Tags | `v4-phase1` … `v4-phase6`, `v4.0` |
