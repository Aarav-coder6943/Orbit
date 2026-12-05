# ORBIT Staged Implementation Plan

Each milestone is tested end-to-end before the next begins.

**All milestones 1–6 complete (2026-12-04)** on the serverless architecture
(Cloudflare Workers + D1 + OpenRouter free models); see docs/architecture.md.

**ORBIT 2.0:** see docs/assessment.md for the architecture assessment and
phased roadmap. Phase 1 (recurring schedules) shipped 2026-12-05 —
status below.

## ORBIT 2.0 phases

### Phase 1 — Recurring schedule infrastructure ✅ (2026-12-05)
- Migrations `0001_baseline`, `0002_schedules` applied to live D1.
- Tables: `schedules`, `schedule_exceptions`, `operating_modes`, `cron_runs`.
- Tools: save_schedule, update_schedule (old→new diff echo), search_schedules,
  add_exception, set_mode. `/schedule` command.
- Fixed: UTC→IST dates (P2), cron idempotency (P3), migration tracking (P4),
  40 unit tests (P5), export/backup covers new tables (P7/P11).
- Live-tested: 4 conversational captures (routine/event/exception/mode),
  update round-trip with diff, briefing idempotency (skip + force),
  regression of all v1 features (capture/search/export/interests).

### Phase 2 — Intelligent priority engine ✅ (2026-12-05)
- Migration `0003_priority`: record columns importance/effort_minutes/
  postpone_cost/depends_on + cached priority_score.
- `priority.ts` explainable scoring: factors visible, unknowns disclosed,
  never invented. Tool `set_priority` (user-stated fields only).
- `/focus` command: ranked top-5 with per-factor explanation.
- Briefing includes the ranked focus block.

### Phase 3 — Contextual memory + decision journal ✅ (2026-12-05)
- Migration `0004_memory_decisions`: `memory` (fact/assumption/suggestion,
  soft delete, corrected_from history) + `decisions` (rationale verbatim,
  expected outcome, review_on, outcome).
- Tools: save_memory, list_memory, correct_memory, delete_memory,
  log_decision, resolve_decision. Commands: `/memory`, `/review`.
- Live-tested: save → correct round-trip keeps old content; decision logged
  with rationale.

### Phase 4 — Mission Control ✅ (2026-12-05)
- `/status`, `/today`, `/week`, `/projects` — deterministic view composers
  in `views.ts` (unit-tested, never model-generated).
- Inline ↻ Refresh buttons on /status and /today via callback_query.
- Debug endpoint `/internal/view?cmd=…` for headless verification.

### Phase 5 — Briefings v2 + proactive alerts + weekly review ✅ (2026-12-05)
- Briefing v2: schedule block + ranked focus + decisions due for review.
- Proactive cron 06:00 IST (00:30 UTC): overdue escalation, stalled
  projects, today/tomorrow conflicts, decisions due — deterministic, free.
- Weekly review cron Sunday 20:00 IST: stats + 1 LLM call/week.
- All jobs idempotent via `cron_runs` (skip + `force=1` override tested).

### Phase 6 — Connectors + opportunity radar ✅ (2026-12-05)
- `connectors.ts` registry: `fetch_rss` (RSS/Atom), `github_lookup`
  (public API, read-only), `fetch_url` (existing). All best-effort,
  error strings instead of throws.
- Opportunity radar: `rankByInterests` ranks discovery stories against
  tracked interests (pure, tested); matched items flagged `[interest: …]`.
- `/discover` on-demand: runs once/day, replays stored result after that
  (no extra model call).

## Milestone 1 — Telegram, cloud, persistent memory, capture (current)

1. ✅ Inspect Hermes docs and local environment.
2. ✅ Install Hermes (v0.23.6) and verify with `hermes doctor`.
3. ✅ Install Telegram SDK (`hermes pm install --extra telegram`).
4. ✅ Configure `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS`, home channel.
5. ✅ Start gateway; verify Telegram connection (polling).
6. ✅ User sends a test message over Telegram; agent replies (verified
   2026-12-03, with automatic failover StepFun free → OpenRouter free).
7. ✅ Build `orbit/` store skeleton + ORBIT skill.
8. ✅ Capture test: fact recorded to `orbit/inbox/orbit-milestone-1-testing.md`
   (orbit-capture-0001); INDEX.md row verified on disk.
9. ✅ Install gateway as auto-start service (Startup folder fallback —
   Scheduled Task needed UAC elevation; systemd on the cloud VM).
10. ✅ Cloud: deployed serverless bot to Cloudflare Workers (free tier) —
    webhook + D1 store + LLM tool-loop; laptop gateway retired, webhook
    registered, live test verified (orbit-capture-0001 in D1). Replaces the
    Serv00/Oracle plans; see bot/ and docs/architecture.md.
11. ✅ Backup/export check: `/export` command in bot + git repo + daily
    OneDrive mirror via Scheduled Task `ORBIT-Daily-Backup` (21:00).
    D1 also keeps 7-day point-in-time recovery (Time Travel).

**Exit criteria:** messaging works from Telegram against a cloud-hosted gateway,
projects persist in `orbit/`, and a spoken fact becomes a structured record.

## Milestone 2 — Daily personal operations briefing ✅

- Worker cron `30 2 * * *` UTC (08:00 IST) → `runBriefing` reads D1
  (active records + commitments) and messages the home chat.
- Manual trigger `/internal/briefing?key=…` for testing.
- Test (2026-12-04): delivered to Telegram after fixing a model bug —
  `nemotron-3.5-lightning` is a reasoning model that burned max_tokens on its
  thinking trace and returned `content=null`; primary model swapped to
  `nemotron-3-ultra` with explicit fallback retry on empty content.

## Milestone 3 — Daily AI tools & technology discovery briefing ✅

- Worker cron `30 14 * * *` UTC (20:00 IST) → `runDiscovery`: fetches Hacker
  News top stories (free no-key API), curates against tracked interests.
- Spaced from the ops briefing so the 50 req/day free-model quota isn't hit
  twice at once.
- Test (2026-12-04): `/internal/discovery` delivered a real briefing.

## Milestone 4 — Interest tracking ✅

- `log_interest` tool tallies topics into the `interests` table (count +
  last_seen), invoked from a system-prompt rule when the user researches a
  topic. `/interests` lists them.
- Interests feed the discovery briefing (M3).
- Test (2026-12-04): live webhook message produced `local LLMs ×1` in D1.

## Milestone 5 — Deadline & prioritization ✅

- `commitment` records carry `due_date` — only ever from explicit user-stated
  dates (prompt rule + format guard; never invented).
- Both briefings order commitments by due date and tag `[OVERDUE]` when the
  date has passed.

## Milestone 6 — Read-only source integrations ✅ (first connector)

- `fetch_url` tool: read-only public http(s) GET, 8s timeout, 100 KB cap,
  tags stripped, text truncated — no auth, no writes, no internal hosts.
- Extracted facts land as `capture` records with `source` attribution.
- Test (2026-12-04): bot fetched example.com and summarized it in chat.
- Later connectors (authenticated sources) follow the same read-only pattern.

## Testing discipline

- Every component is exercised for real before the next step (real Telegram
  message, real D1 write, real briefing delivery).
- Credentials live only in Worker secrets (Cloudflare) — never in this repo.
- Consequential actions require user approval in chat (no write integrations).
