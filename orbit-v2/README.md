# ORBIT

Cloud-hosted personal AI operations manager, running as a serverless Telegram
bot on Cloudflare Workers.

ORBIT maintains structured knowledge about projects, interests, research,
commitments and deadlines — reachable from Telegram — so you never have to
manually maintain a second brain.

## Status

ORBIT 2.0 in progress — see `docs/assessment.md` for the roadmap.

| Phase | Scope | Status |
|---|---|---|
| v1 | Telegram, cloud, memory, capture, briefings, interests, deadlines, fetch | ✅ (frozen in `orbit-v1/`) |
| 2.0-1 | Recurring schedules, exceptions, operating modes, IST fix, migrations, tests | ✅ |
| 2.0-2 | Intelligent priority engine | ⬜ |
| 2.0-3 | Contextual memory + decision journal | ⬜ |
| 2.0-4 | Mission Control (`/status`, `/today`, `/week`, inline buttons) | ⬜ |
| 2.0-5 | Briefings v2 + proactive alerts + weekly review | ⬜ |
| 2.0-6 | Connectors + opportunity radar | ⬜ |

Run tests: `cd bot && npm test` (40 unit tests, vitest).
Apply migrations: `cd bot && npx wrangler d1 migrations apply orbit --remote`.

## Architecture

Telegram **pushes** messages to a webhook; the Worker runs only while handling
a message, then sleeps — no server, no gateway, no laptop dependency.

```
Telegram ──push──▶ Worker (orbit-bot.aaravdevs.workers.dev)
                     ├── LLM tool-loop (OpenRouter free models)
                     ├── D1 database "orbit" (structured store)
                     └── cron → ops briefing / discovery briefing ──▶ Telegram
```

```
Orbit/
├── README.md            ← this file
├── docs/
│   ├── architecture.md  ← current architecture + evolution log
│   ├── plan.md          ← milestone plan (all ✅)
│   └── deploy-serv00.md ← obsolete (pre-serverless deployment plan)
├── bot/                 ← the serverless bot
│   ├── src/index.ts     ← webhook, tool-loop, briefings, cron
│   ├── schema.sql       ← D1 schema (records, messages, interests, meta)
│   └── wrangler.jsonc   ← deploy config + cron triggers
├── orbit/               ← original markdown store (milestone 1, now superseded by D1)
└── scripts/backup.ps1   ← daily git + OneDrive mirror + D1 JSON dump
```

## Principles

- Structured data (`records`, `interests`) lives in D1, separate from
  conversational memory (`messages`).
- Never silently invent deadlines — `due_date` is only ever recorded from an
  explicit user-stated date.
- No write access to external systems; integrations are read-only.
- Credentials live only in Worker secrets, never in this repository.
- Backups: `/export` on demand, plus a nightly D1 dump to OneDrive.

## Operating it

- Chat: Telegram bot, allowlisted to a single user.
- Commands: `/start`, `/export`, `/interests`, `/schedule`.
- Schedules are captured naturally: "school every weekday until 2:30",
  "unavailable this Sunday", "switch to exam mode until the 20th".
- Briefings: cron at 02:30 and 14:30 UTC; manual triggers at
  `/internal/briefing` and `/internal/discovery` (key-protected; `&force=1`
  bypasses the once-per-day idempotency ledger).
- Deploy changes: `cd bot && npx wrangler deploy`.
- Backups: `scripts/backup.ps1`, run daily at 21:00 via Scheduled Task
  `ORBIT-Daily-Backup`.
