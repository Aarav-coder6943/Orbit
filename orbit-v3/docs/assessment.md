# ORBIT 2.0 — Architecture Assessment & Roadmap

Date: 2026-12-05 · Workspace: `orbit-v2/` · v1 frozen in `orbit-v1/` and git history

## 1. What exists today (v1, verified)

| Component | Location | State |
|---|---|---|
| Webhook Worker (Telegram push) | `bot/src/index.ts` (598 lines, single file) | Live at `orbit-bot.aaravdevs.workers.dev` |
| D1 database `orbit` | `records`, `messages`, `interests`, `meta`, `counters` | Live, backed up nightly |
| LLM tool-loop (6 tools) | save/search/list records, log_interest, fetch_url | Verified with tool-calling tests |
| Models | `nemotron-3-ultra` primary, `nemotron-3.5-super-vl` fallback | Empty-content retry on failure |
| Crons | ops briefing 02:30 UTC, discovery 14:30 UTC | Delivered & verified |
| Security | webhook secret header, user allowlist, key-protected internals | 403s verified |
| Backups | git auto-commit + OneDrive mirror + D1 JSON dump (21:00 IST task) | Tested end-to-end |

**Request flow:** Telegram → webhook (secret check) → allowlist → `waitUntil(handleMessage)`
→ LLM tool-loop (≤4 rounds) → D1 write → reply. Crons → `scheduled()` → briefing → Telegram.

## 2. Architectural problems identified

| # | Problem | Impact | Phase |
|---|---|---|---|
| P1 | Single 598-line file; every feature adds to it | Will hit ~2000 lines; untestable logic mixed with I/O | 1 (begin split) |
| P2 | **Dates use `toISOString()` = UTC**, user is IST | "Today" shows yesterday's date between 00:00–05:30 UTC | 1 (fix) |
| P3 | No cron idempotency | A retry/double-fire sends duplicate briefings | 1 (fix) |
| P4 | Schema applied manually via `schema.sql`; no migration tracking | Drift risk once tables evolve | 1 (fix) |
| P5 | No tests; business logic inline with fetch/D1 | Priority + schedule logic would be untestable | 1 (fix) |
| P6 | Tool dispatch: if-chain + separate TOOLS array | Name drift between the two as tools grow | 1 (mitigate) |
| P7 | `/export` caps at 50 records; knows nothing new | Exports go stale as v2 adds tables | 1 (fix) |
| P8 | No `callback_query` handling | Inline buttons impossible | 4 |
| P9 | Logging ad-hoc (2 `console.error`s) | Hard to diagnose cron failures | 1 (light) |
| P10 | SYSTEM_PROMPT (tool rules) reused for briefing calls | Wasted input tokens per briefing | 2 |
| P11 | Backup table list hardcoded in `backup.ps1` | New tables silently unexported | 1 (fix) |

## 3. Target v2 architecture (incremental, not a rewrite)

```
bot/
├── migrations/            ← wrangler d1 migrations (0001 baseline, 0002+ incremental)
├── src/
│   ├── index.ts           ← entry: routing, tool dispatch, commands (shrinks over phases)
│   ├── time.ts            ← IST date/time helpers (Phase 1) — pure, tested
│   ├── schedule.ts        ← recurrence, exceptions, modes, conflicts (Phase 1) — pure, tested
│   ├── priority.ts        ← scoring engine (Phase 2) — pure, tested
│   └── (briefings.ts, memory.ts extracted as phases need them)
└── tests/                 ← vitest, pure logic only (no Workers runtime needed)
```

**Policies**
- **Migrations:** `wrangler d1 migrations apply orbit --remote`; every new table gets a numbered file; baseline is idempotent (`CREATE IF NOT EXISTS`).
- **Time:** every date/time flows through `time.ts` (Asia/Kolkata). No raw `toISOString()` dates in business logic.
- **Idempotency:** `cron_runs(job, day)` PK — a job claims its IST day before running; duplicate fire = no-op. Manual triggers may `force=1`.
- **Cost:** deterministic content (schedule, deadlines) is composed in code, not asked from the LLM; ≤1 LLM call per briefing; free-tier 50 req/day respected by spacing crons.
- **Tests:** vitest on pure modules (schedule recurrence, validation, conflicts, later priority scoring). I/O stays thin and untested-by-unit, verified live.

## 4. Decisions & trade-offs (stated before irreversible changes)

1. **Deploying `orbit-v2/bot` replaces the live worker** (same worker name, secrets, D1). Reversible: `cd ../bot && npx wrangler deploy` redeploys v1. Accepted — v1 code is archived in `orbit-v1/` + git.
2. **Stay single-Worker, no Queues/Durable Objects.** Cron-driven "proactive" checks are sufficient at one-user scale; event-driven plumbing is premature complexity.
3. **D1 only** (no KV/R2). Data volume is tiny; one backup path already covers D1.
4. **The markdown `orbit/` store stays frozen** as a historical artifact; D1 is the single source of truth.
5. **`scripts/backup.ps1` updated in place** — it is shared data-plane infrastructure, not v1 code.
6. **NL-first, command-capped:** total commands stay ≤ ~12; features arrive as tools the model uses naturally, not new slash commands.

## 5. Roadmap

### Phase 1 — Recurring schedule infrastructure (this phase)
- Tables: `schedules` (routine/event/availability, weekdays, times, starts/ends, weekly interval), `schedule_exceptions` (one-off unavailability/cancellations), `operating_modes` (exam/holiday modes with expiry), `cron_runs` (idempotency).
- Tools: `save_schedule`, `update_schedule` (diff echo — never silent overwrite), `add_exception`, `set_mode`, `list_schedules`.
- `/schedule` command: today + routines + upcoming exceptions + active mode + conflicts.
- IST fix (P2), migrations (P4), tests (P5), briefing schedule block, export/backup coverage (P7, P11).
- **Exit:** conversational capture ("school every weekday until 2:30", "unavailable Sunday", "exam mode till the 20th") works live; `/schedule` correct; briefing shows today's schedule; existing features regression-tested; unit tests green.

### Phase 2 — Intelligent priority engine
- New record columns: `importance`, `effort_minutes`, `depends_on`, `postpone_cost` — **all optional, never invented**.
- Pure `scoreRecord()` returning score + per-factor explanation; missing factors are disclosed, not guessed.
- `/focus` command; briefing gets "top priorities" from the scorer; SYSTEM_PROMPT split (P10).
- **Exit:** explainable scores, unit-tested, `/focus` live.

### Phase 3 — Contextual memory + decision journal
- `links` table (record↔record relations), `entities` (people/orgs), `nature` column on records (fact/assumption/suggestion), `decisions` table (context/reasoning/alternatives/expected/actual).
- `/memory` with inspect → correct → delete flows (confirmation before destructive ops).
- **Exit:** linked recall works, a decision round-trip works, deletions verified.

### Phase 4 — Mission Control
- `/status`, `/today`, `/week`, `/projects`, `/focus`, `/review` composed deterministically in code (no LLM cost for structure).
- Inline buttons (complete/postpone/inspect) → new `callback_query` path (P8) with allowlist + answerCallbackQuery.
- Compact visual hierarchy with Telegram formatting (bold headers, rules).
- **Exit:** `/status` reads like a command centre; button actions mutate records correctly.

### Phase 5 — Briefings v2 + proactive intelligence
- Morning briefing: schedule + priorities + deadlines + conflicts + suggested actions (structured sections, LLM only for prose).
- Weekly review cron (Sunday): completed, postponed, progress, patterns.
- Proactive alerts via an hourly cron evaluating rules: deadline ≤24h, overdue, stalled project, conflict — deduped through `cron_runs`-style `notifications(record, kind, day)` so nothing fires twice.
- **Exit:** no duplicate notifications; weekly review delivered.

### Phase 6 — Connectors + opportunity radar
- `src/connectors/` registry: read-only, per-connector config, tested before being advertised. Start with RSS (no auth) + GitHub (token, read-only). Google Calendar/Gmail only if OAuth is acceptable effort-wise.
- Opportunity radar: curated sources, labelled "unverified" unless confirmed; eligibility/location filters only when data is reliable.
- **Exit:** each connector live-tested or explicitly marked not-connected.

## 6. What I am deliberately NOT doing

- **No frameworks** (Hono/itty-router etc.) — routing is 4 branches; a dependency buys nothing.
- **No ORM/zod** — hand-rolled validators are ~60 lines and unit-tested.
- **No confirmation state machine** for schedule edits — single user; diff-echo + prompt rule covers "never silently overwrite" without pending-change tables.
- **No true event-driven processing** — Cloudflare Cron Triggers already fire our checks; Queues would add cost and moving parts for one user.
- **No multi-user anything** (per requirements).
- **No RRULE library** — weekdays + date-range + week-interval covers daily/weekly/custom-weekly; "every 2nd Tuesday" works; exotic rules wait for real demand.
