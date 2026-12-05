# ORBIT

Cloud-hosted personal AI operations manager, running as a serverless Telegram
bot on Cloudflare Workers.

ORBIT maintains structured knowledge about projects, interests, research,
commitments and deadlines — reachable from Telegram — so you never have to
manually maintain a second brain.

## Status

All milestones complete (2026-12-04).

| Milestone | Scope | Status |
|---|---|---|
| 1 | Telegram connectivity, cloud availability, persistent memory, capture | ✅ |
| 2 | Daily personal operations briefing (08:00 IST) | ✅ |
| 3 | Daily AI/tech discovery briefing (20:00 IST) | ✅ |
| 4 | Interest tracking from repeated research | ✅ |
| 5 | Deadline prioritization with overdue detection | ✅ |
| 6 | Read-only source integration (`fetch_url`) | ✅ |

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
- Commands: `/start`, `/export`, `/interests`.
- Briefings: cron at 02:30 and 14:30 UTC; manual triggers at
  `/internal/briefing` and `/internal/discovery` (key-protected).
- Deploy changes: `cd bot && npx wrangler deploy`.
- Backups: `scripts/backup.ps1`, run daily at 21:00 via Scheduled Task
  `ORBIT-Daily-Backup`.
