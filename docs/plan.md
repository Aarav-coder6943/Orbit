# ORBIT Staged Implementation Plan

Each milestone is tested end-to-end before the next begins.

**All milestones 1–6 complete (2026-12-04)** on the serverless architecture
(Cloudflare Workers + D1 + OpenRouter free models); see docs/architecture.md.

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
