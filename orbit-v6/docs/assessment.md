# ORBIT 4.0 — Architecture Audit & Assessment

**Date:** 2026-12-06 · **Status:** assessment complete, no irreversible changes made
**Scope:** repository audit, external system evaluation, threat model, cost, roadmap, Phase 1 plan

---

## 1. Current architecture (ORBIT 3.0, live)

```
                         ┌─────────────────────────────────────────────┐
                         │         CLOUDFLARE (free plan)              │
 Telegram ───push───────▶│  Worker  orbit-bot.aaravdevs.workers.dev    │
   ▲                     │  ├── webhook → allowlist → tool-loop (LLM)  │
   │                     │  ├── views/planner/mission/followups (pure) │
   │                     │  ├── 4 crons: briefing+followups,           │
   │                     │  │            discovery, proactive, weekly  │
   │                     │  └── /internal/* key-protected test API     │
   │                     │  D1 "orbit" (15 tables, migrations 0001-0008)│
   │                     │  Workers AI (unused so far)                 │
   └────replies──────────└─────────────────────────────────────────────┘
                                     │
              OpenRouter (free tier, 50 req/day) — LLM tool-loop
                                     │
   ┌─────────────────────────────────┴──────────────────────────────┐
   │ LOCAL (laptop, only when a human acts)                         │
   │  git auto-backup task → local repo (12 commits, NO remote)     │
   │  scripts/backup.ps1 daily 21:00 → OneDrive (15-table JSON dump)│
   └────────────────────────────────────────────────────────────────┘
```

**Facts (audited 2026-12-06):**

| Item | Finding |
|---|---|
| Git | 12 commits, single `main`, **no remote**, no tags, no `.github/` |
| Tracked files | 115 (orbit-v1: 19, orbit-v2: 31, orbit-v3: 46, root bot: 7, legacy orbit/: 5, docs: 4, scripts: 1) |
| **Secret scan (history + working tree)** | **CLEAN** — no OpenRouter key, Telegram token, `ghp_`, or `AKIA` patterns anywhere in history |
| Historical `scripts/backup.log` (committed once) | content is export-status lines only, no secrets |
| .gitignore | minimal (OS noise + backup.log); nested per-version ignores keep `node_modules`/`.wrangler` out — none tracked. **Gaps:** no explicit `.env*` or D1-dump patterns (see T6) |
| wrangler.jsonc (tracked) | contains only non-secret vars (ALLOWED_USERS, model names); real credentials in Worker secrets. Note: `ALLOWED_USERS` holds your Telegram numeric ID — personal data in plaintext, low sensitivity; consider whether to keep it before the repo goes public/private-on-GitHub |
| Auto-backup task | `backup.ps1` commits via `git add -A` daily → 7 of 12 commits are auto-backups; harmless today (tree clean), but it will commit anything that lands in the folder |
| Tests | 130 passing (orbit-v3, vitest) + typecheck clean |
| Deploy | `orbit-bot` Worker, 4/5 free cron slots used (5th held by unrelated legacy `cronwatch` worker with a `* * * * *` trigger) |
| Backups | OneDrive JSON dumps verified (15 tables) + local git history |

---

## 2. Proposed architecture (ORBIT 4.0)

```
                                ┌───────────────────────────────────────────────────┐
                                │  ORBIT CORE — Cloudflare Workers (evolves in place)│
                                │  (orbit-v3/bot — no folder rename, no rebuild)     │
  Telegram ──push──────────────▶│  ├── conversation + tool-loop (existing)           │
   ▲                            │  ├── PHASE 1: voice pipeline                      │
   │                            │  │     audio → validate → whisper → transcript    │
   │                            │  │     → existing handleMessage (same smart capture)│
   │                            │  ├── PHASE 2: task ledger + approvals + devices   │
   │                            │  │     D1: tasks, approvals, devices, audit       │
   │                            │  │     HTTPS long-poll gateway ◀─────────────┐    │
   │                            │  ├── PHASE 4: watchtower engine (monitors,   │    │
   │                            │  │     snapshots, diff, dedup, retry)        │    │
   │                            │  └── PHASE 5: orchestration adapters ────┐   │    │
   │                            │      n8n webhook · GitHub Actions dispatch│  │    │
   │                            └───────────────────┬───────────────────────┼──┼────┘
   │                                                │                       │  │
   │              OpenRouter LLM (existing)         │                       │  │
   │                                                │                       │  │
   │                            ┌───────────────────▼───────────────────────▼──▼────┐
   │                            │  ORBIT DESKTOP — Windows laptop (Phase 2+)        │
   │                            │  Node/TS agent daemon (runs when laptop is on)     │
   │                            │  ├── polls Core for tasks (device bearer token)    │
   │                            │  ├── local permission enforcement + emergency stop │
   │                            │  ├── action executors: launch app, files, process │
   │                            │  │     allowlisted commands (READ/PREPARE/EXECUTE) │
   │                            │  ├── PHASE 3: coding-agent adapters               │
   │                            │  │     OpenCode (CLI/HTTP) · OpenMausBot (MCP)     │
   │                            │  │     · others behind one AgentAdapter interface  │
   │                            │  └── PHASE 6: voice interface (PTT → STT → Core)  │
   │                            └────────────────────────────────────────────────────┘
   │
   └──── Telegram approval buttons / notifications (user always in control)

  Offline rule: laptop off ⇒ tasks stay WAITING_FOR_DEVICE in D1; Core keeps
  functioning (voice, briefings, watchtower are cloud-side and independent).
```

**Core principles carried over from v3:** deterministic logic tested via key-protected `/internal/*` endpoints; LLM only where it adds value; append-only/versioned where mutation matters; never report success without verification; single-user allowlist; credentials only in secrets.

---

## 3. Component reuse assessment

### Reuse as-is (from ORBIT 3.0)
| Component | Why it fits |
|---|---|
| `handleMessage` tool-loop + tool registry | Voice transcripts enter the **same** intent pipeline — zero new NLU |
| Smart Capture (`validateCapture` basis gate) | Voice inherits the "inferred ≠ deadline" guarantee |
| `sendText` + inline buttons | Approval UI (Phase 2) is the same mechanism as mission buttons |
| `claimRun`/`finishRun` + `cron_runs` | Idempotency pattern → watchtower dedup, task dedup |
| `/internal/*` endpoint convention | All new deterministic surfaces are testable for free |
| priority/planner/mission/projects/analytics modules | Untouched; watchtower/analytics read their output |
| `backup.ps1` + OneDrive pipeline | Extend table list as tables are added |
| vitest suite (130 tests) | Safety net for the `index.ts` modularization |

### Reuse from external projects (patterns vs code)
| Project | License | Verdict |
|---|---|---|
| **MARK-LVII/LVIII** (FatihMakes, 2.5k★, Python/PyQt, Gemini Live) | **CC BY-NC 4.0** | **Patterns only — no code reuse.** CC is not a software license and NC constrains reuse even in a personal repo. Adopt (re-implement): `done/unverified/failed` tool-result contract, untrusted-content boundary (web data marked as data), SSRF blocks on fetch (loopback/private), push-to-talk + wake-word state model, whisper-language-follows-voice idea. |
| **OpenMausBot** (milind-soni, 30.9k★, TS/Electron) | **Apache-2.0** | **Integration target + design reference.** Driver-per-agent adapter pattern (unknown driver degrades to "unavailable", never crashes), permission broker (allow/deny cards). Interfaces we can call: **stdio MCP server** and **headless CLI** (`openmausbot run … --json`). |
| **OpenCode** (current harness) | — | **First Phase 3 adapter.** Headless `opencode run` + shared background service HTTP API (`localhost:4096`, `/build/api`). |
| v1/v2 code | own | Frozen history — never modified, not reused. |

### Rebuild ourselves (nothing existing covers it)
Voice-note pipeline (Worker-side), task ledger + approval tokens, device gateway, watchtower engine, desktop agent daemon.

---

## 4. Technology recommendations

| Decision | Choice | Rationale |
|---|---|---|
| **STT (Phase 1)** | `@cf/openai/whisper-large-v3-turbo` via Workers AI binding, behind a `Transcriber` interface | Runs inside our existing Worker: no new infra/secrets/keys. 46.63 neurons/min ⇒ ~214 min/day free. Multilingual (en/hi; Hinglish code-mix acceptable). Interface allows swapping (Groq/OpenAI/local) later. |
| **Audio intake** | Telegram `getFile` (≤20 MB) → `ctx.waitUntil` async processing → webhook answers 200 immediately | Keeps webhook fast; matches existing async patterns |
| **Audio retention** | Default: never persisted (transient `ArrayBuffer` only); metadata + transcript in D1 | Spec: minimal retention of sensitive recordings |
| **Desktop agent runtime** | **TypeScript on Node 24** | Shares task-protocol types with the Worker; repo is TS-first; `opencode` is Node; one language across Core/Desktop |
| **Core↔Desktop transport** | HTTPS polling with device bearer token (long-poll ≤20 s, fallback 3–5 s interval) | Works behind NAT, no new Cloudflare surface (no Durable Objects/Queues needed), trivially testable; D1 reads are free-tier abundant |
| **Desktop OS integration** | Official CLIs/PowerShell/COM first (wt, code, git, npm); UIA/pywinauto only where CLI insufficient | Spec priority; avoids fragile GUI automation |
| **Coding-agent adapters** | One `AgentAdapter` interface; adapters: OpenCode (CLI/HTTP), OpenMausBot (MCP/CLI), others after audit | OpenMausBot's own adapter philosophy, under our control |
| **Phase 6 STT/TTS** | STT: local faster-whisper (MIT) or Workers AI; TTS: **Piper (MIT, local, 52 langs)** first, MeloTTS (Workers AI) fallback | Local = private + free; no ElevenLabs dependency |
| **n8n (Phase 5)** | Self-hosted, triggered by authenticated webhook (header/JWT auth), results returned via callback webhook | Documented stable interface; ORBIT coordinates, does not reimplement |
| **GitHub Actions (Phase 5)** | `workflow_dispatch` with repository_dispatch + secret token | Official API, no extra infra |
| **Repo layout** | **`orbit-v4/` workspace (user decision 2026-12-06):** `orbit-v4/` is a full copy of `orbit-v3/` (the repo's established v1→v2→v3 convention) and holds all ORBIT 4.0 work; deploy target switches to `orbit-v4/bot` (same Worker name `orbit-bot`, same D1 — no infra change). `orbit-v1..v3/` stay frozen; root keeps only `scripts/` (Scheduled Task dependency), the legacy `orbit/` store, and a new top-level README. Later phase folders (`orbit-desktop/`, `integrations/`) are added only when needed. | User preference for a v4 folder + tidy root; fork-by-copy matches repo history |
| **Secret scanning** | gitleaks pre-commit hook + GitHub push protection + `npm audit` in CI | History already verified clean — scanning prevents regressions |

---

## 5. Security threat model

| # | Threat | Impact | Mitigation |
|---|---|---|---|
| T1 | Stolen/leaked **device token** → remote execution on laptop | Critical | Long random token issued at pairing (shown once, stored in desktop credential store); revocable per-device from Telegram; all tasks also checked by **local** permission engine (Core compromise ≠ arbitrary execution); audit log; emergency stop |
| T2 | **Telegram account compromise** → attacker issues commands | High | Existing allowlist is necessary but not sufficient: SENSITIVE actions require an **approval bound to exact action+parameters**, short-lived (≤5 min), single-use; no standing "approve all" |
| T3 | **Approval replay** (captured token reused) | High | Token = single-use, expiry, bound to `task_id + action hash`; consuming it transitions the task atomically (idempotency keys) |
| T4 | **Prompt injection** via voice transcripts, watchtower web content, GitHub READMEs | High | Untrusted-content boundary (Mark-LVII pattern, re-implemented): external text reaches the model marked as *data*, never as instructions; background/watchtower agents get no acting tools |
| T5 | **SSRF** via watchtower monitors pointed at `169.254.x.x`/`localhost`/internal Cloudflare metadata | High | URL validator: resolve + block private/loopback/link-local ranges **before and after every redirect**; allow only http(s) |
| T6 | **Secrets reaching GitHub** | High | History scan: **clean** (all 12 revisions, every file ever added, pickaxe for key patterns — zero hits). **Residual risk:** `backup.ps1` runs `git add -A`, so any stray file (a copied D1 dump, a future `.env`) would be auto-committed by the next scheduled run; `.gitignore` has no explicit `.env` or `*.json` dump patterns today. Prevent recurrence: expand `.gitignore` (`.env*`, `*.env`, dump patterns) **before** the GitHub remote exists, add `.env.example` only, gitleaks pre-commit + push protection, CI scan |
| T7 | **Escalation** READ→EXECUTE by relabeling an action | High | Capability decided server-side at task creation **and** re-enforced locally by the executor; permissions are per-action, never inherited from a general grant ("approve computer access" ≠ permanent permission) |
| T8 | Webhook spoofing | Medium | Existing `x-telegram-bot-api-secret-token`; device endpoints use separate bearer tokens; internal endpoints keep `BRIEFING_KEY` |
| T9 | **Emergency stop bypass** / stuck RUNNING task | Medium | Local stop flag checked before every execution step; task states include CANCELLED/EXPIRED; Core marks device offline after missed heartbeats |
| T10 | OpenRouter/D1/Workers-Abuse via quota exhaustion (voice multiplies LLM calls) | Medium | Voice notes share the daily LLM budget; per-day counters already exist — add a hard daily LLM-call ceiling with a user-visible "budget exhausted" reply |
| T11 | Supply-chain (new deps for desktop) | Medium | Minimal deps, lockfiles, `npm audit` in CI, prefer stdlib/official CLIs |
| T12 | Watchtower **alert spam** / duplicate notifications | Low | Baseline snapshots + content-hash dedup + per-monitor cooldown (reuses followups ledger discipline) |

**Explicit non-goals:** no unrestricted remote shell; no permanent blanket approvals; no bypass of CAPTCHAs/auth on monitored sites (official APIs/webhooks only).

---

## 6. Cost assessment

| Phase | Item | Cost |
|---|---|---|
| Current (v3) | Workers, D1, Telegram, OpenRouter free tier, OneDrive | **$0** |
| 1 — Voice | whisper-large-v3-turbo: 46.63 neurons/min → 10,000 free neurons/day ≈ **214 audio-min/day** | **$0** |
| 2 — Desktop | local Node daemon | **$0** |
| 3 — Execution | local CLIs (OpenCode/OpenMausBot run on existing subscriptions/logins) | **$0** |
| 4 — Watchtower | polling folded into existing cron slots (see risk R2); snapshots in D1 | **$0** |
| 5 — Automation | n8n self-hosted; GitHub Actions 2,000 min/month free (private repo) | **$0** |
| 6 — Desktop voice | Piper local TTS + faster-whisper local STT (or Workers AI MeloTTS 18.63 neurons/min) | **$0** |
| Contingency | Workers Paid (if cron cap or CPU limits become binding) | $5/mo — **defer until proven necessary** |
| Optional | ElevenLabs voice | paid — not adopted |

**Budget pressure point:** OpenRouter free tier (50 req/day) is shared by chat + voice + briefings. Voice adds ~1+ call per note. A hard daily ceiling (T10) keeps the system honest; deterministic surfaces stay free.

---

## 7. Risks

| # | Risk | Status/m缓解 |
|---|---|---|
| R1 | **`index.ts` is a 115 KB monolith** — adding voice/ledger/gateway into it is how it becomes unmaintainable | Modularize first: extract webhook routing + handlers into `src/` modules behind the existing test suite (refactor-only release, no behavior change) |
| R2 | **Cron cap: 5 triggers/account, 4 used; 5th squatted by legacy `cronwatch` worker** (`* * * * *` since Nov 21) | Watchtower must reuse a slot: change one entry to `*/30 * * * *` and dispatch conditionally (proactive still at 00:30, watchtower sweep each tick). Deleting `cronwatch` would free the 5th slot — **requires user confirmation** (not ours to delete) |
| R3 | Laptop offline for days → desktop tasks pile up | Task states WAITING_FOR_DEVICE + expiry (EXPIRED) + digest notification; cloud features unaffected |
| R4 | Whisper quality on Hinglish | whisper-large-v3-turbo is the strongest free option; transcripts feed the LLM which asks clarifying questions — never trust a heard deadline blindly (Phase 1 rule) |
| R5 | Free-plan Worker CPU (10 ms/request) on large audio | Download+dispatch is I/O-bound; AI binding does inference on Cloudflare's GPUs; webhook answers 200 before processing (waitUntil) |
| R6 | Folder reorganization breaking backup scripts / Scheduled Task / deploy paths | **Resolved by decision:** `orbit-v4/` added alongside (no moves/deletes of `scripts/`, root `orbit/`, or v1–v3); deploy source moves to `orbit-v4/bot` only (same Worker config); top-level README documents the layout |
| R7 | Long-running refactor of index.ts regressing v3 behavior | Extract modules in a no-feature release; 130 tests + live `/internal/view` regression before/after |

---

## 8. Multi-version roadmap

Each phase = tests + docs + tag + rollback plan. v3 remains frozen & functional throughout; every phase ships additive.

| Phase | Scope | Exit criteria |
|---|---|---|
| **1 — ORBIT Voice** | Telegram voice notes → whisper → existing pipeline; validation, dedup, retention policy, failure handling | Live voice note captured into a record with correct basis; failed transcription handled gracefully; unit tests green |
| **2 — Desktop foundation** | Agent daemon, device pairing, task ledger + states, authenticated polling, app launch/process/file inspect, emergency stop, audit log | Task executes on laptop from a Telegram request with approval; offline queueing proven; stop works |
| **3 — Computer execution** | AgentAdapter interface; OpenCode adapter; controlled terminal; file editing in workspaces; tests; approval workflows; (OpenMausBot after repo audit) | "Build X in dir Y" runs to *verified* completion (changed-files + verification step reported) |
| **4 — Watchtower** | Monitors table, URL/content/GitHub/e-commerce adapters, snapshots, baselines, dedup, retry, enable/pause/delete, notifications | Change detected → exactly one alert; no duplicates; SSRF blocked |
| **5 — Automation ecosystem** | n8n webhook adapter, GitHub Actions dispatch, execution records, result collection | One workflow triggered end-to-end from Telegram with record + notification |
| **6 — Voice-first desktop** | PTT, optional wake word, STT/TTS states, mute/emergency stop, connection status, command routing | Full loop: speak → Core → desktop action → spoken verified result |

**Rollback per phase:** migrations are additive (forward-only with documented down-scripts); features behind `/internal` toggles or separate commands; `git revert` of the phase tag restores prior behavior; Worker deploy rollback = redeploy previous version ID.

---

## 9. Phase 1 implementation plan — Telegram voice notes

**Goal:** "say it, capture it" — voice notes become ordinary ORBIT messages.

### 9.1 New schema (migration `0009_voice.sql`, additive)
```
voice_notes(
  id, message_id, chat_id, file_id, file_unique_id UNIQUE,   -- dedup
  status queued|processing|done|failed|rejected,
  duration_sec, mime, size_bytes,
  transcript, language, error,
  created_at, processed_at
)
```
No audio bytes stored anywhere (config `VOICE_RETAIN_SECONDS` reserved, default 0).

### 9.2 New module `src/voice.ts` (pure logic, unit-tested)
- `validateVoiceMessage(msg)` — allowlist sender, mime ∈ {audio/ogg,…}, size ≤20 MB, duration ≤ 15 min → `rejected` reason otherwise
- `Transcriber` interface `{ transcribe(buf, mime): {text, language} }` + `WorkersAiWhisper` implementation (swap-ready)
- `wrapTranscript(text, language)` → message text fed to `handleMessage` with a `source: "voice"` marker
- `transcriptionOutcome()` rules: empty/too-short transcript → user-facing "couldn't hear clearly" (no LLM call); success → proceed

### 9.3 Webhook integration (index.ts, after modularization R1)
1. `update.message.voice` (and `audio`) branch: validate → dedup on `file_unique_id` → `getFile` → download → transcribe in `ctx.waitUntil` → reply 200 fast
2. Transcript → **existing** `handleMessage` pipeline (tools, smart capture, clarification all inherited)
3. **Voice-deadline rule (spec):** system prompt section — *transcripts may be wrong; when a deadline is heard in a voice note, echo the exact date back and confirm before recording*; `save_record` from voice keeps `basis` semantics unchanged
4. Failure path: one retry, then `failed` + friendly message; never a silent drop
5. Quota guard: transcription itself is Workers AI (free pool); LLM calls count against existing daily budget (T10)

### 9.4 Testing plan (LLM-frugal)
- **Unit (free):** validation matrix, dedup, transcript wrapping, outcome rules, mocked `Transcriber`
- **Integration (free):** key-protected `/internal/voice-test` accepts base64 WAV → runs real whisper → returns transcript (proves binding + model without Telegram)
- **E2E (1 manual step):** one real voice note from Telegram → record created with transcript
- **NL closure (≤2 LLM calls):** voice-style message with a deadline → model confirms date before saving

### 9.5 Deliverables
Code + migration applied to live D1, deploy, tests green, `README`/`docs` updated, backup table list extended, git tag `v4-phase1`, changelog entry.

### 9.6 Explicitly out of scope (later phases)
Desktop voice (Phase 6), wake word, TTS replies, task ledger, watchtower.

---

## 10. Audit checklist (spec §13)

- [x] 1. Repository audited — structure, git state, secret scan (clean)
- [x] 2. MARK-LVII inspected — README + license; **CC BY-NC → patterns only**
- [x] 3. OpenCode/OpenMaus possibilities — `opencode run`+HTTP API; OpenMausBot MCP/CLI (Apache-2.0)
- [x] 4. Desktop automation approaches — CLI/PowerShell first, UIA secondary; adapters per agent
- [x] 5. STT/TTS options — Workers AI whisper (chosen), MeloTTS/Piper, faster-whisper local
- [x] 6. n8n evaluation — webhook + header auth + REST; coordinator role
- [x] 7. Cloudflare infra reviewed — free tier, 4/5 crons, D1/Workers AI limits
- [x] 8. Backup & GitHub security — backups verified; **no secrets in history** (confirmed by gitleaks + manual scans); private GitHub repo created & pushed; gitleaks pre-commit hook installed
- [x] 9. Reusable components identified (§3)
- [x] 10. Risks identified (§7)

**Decisions resolved (2026-12-06):**
1. ~~Delete legacy `cronwatch` worker?~~ → **Yes, delete** (frees the 5th free-plan cron slot)
2. ~~Create private GitHub repo now?~~ → **Yes, set up now** (after `.gitignore` hardening; `gh` CLI install required)
3. ~~Folder layout~~ → **`orbit-v4/` workspace + tidy root** (full copy of `orbit-v3/`, deploy switches to `orbit-v4/bot`; root keeps `scripts/`, `orbit/` store, new README)

**Pre-flight hardening — completed 2026-12-06:**
- ✅ Expanded `.gitignore`: `.env*`/`*.env`/`.dev.vars*`, `*.key`/`*.pem`, D1-dump dirs, `!.env.example` exception
- ✅ Added `orbit-v4/bot/.env.example` (secret names only, no values)
- ✅ Private repo created: **https://github.com/Aarav-coder6943/Orbit** — all 13 commits pushed, `main` tracks `origin/main`
- ⚠️ GitHub secret scanning + push protection **not available**: private repos require GitHub Advanced Security (paid). Free substitute installed instead: **gitleaks** full-history scan (clean, 13 commits) + verified pre-commit hook (blocks staged secrets, `--no-verify` escape hatch documented)
