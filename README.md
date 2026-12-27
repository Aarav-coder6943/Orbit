# ORBIT

Personal AI operations platform — a Telegram bot on Cloudflare Workers that
maintains structured knowledge about projects, commitments and deadlines, plus
an evolving set of autonomy features (voice, desktop execution, watchtower).

**Live system:** ORBIT 5.1.1 · `orbit-bot.aaravdevs.workers.dev` · see
[`orbit-v6/README.md`](orbit-v6/README.md) for current work.

## Repository layout

Each major version is a self-contained snapshot in a numbered folder. Older
versions are **frozen** — kept for history, never modified.

| Folder | What it is | Status |
|---|---|---|
| [`orbit-v6/`](orbit-v6/) | **ORBIT 6.0** — personal intelligence & natural interaction | 🔄 active development |
| [`orbit-v5/`](orbit-v5/) | ORBIT 5.1 — personality, reminders, voice overhaul, dialogue state | ✅ complete, frozen |
| [`orbit-v4/`](orbit-v4/) | ORBIT 4.0 — voice intelligence, desktop autonomy, watchtower | ✅ complete, frozen |
| [`orbit-v3/`](orbit-v3/) | ORBIT 3.0 — planner, project intel, mission mode, follow-ups, smart capture | ✅ complete, frozen |
| [`orbit-v2/`](orbit-v2/) | ORBIT 2.0 — priority engine, decision journal, Mission Control, connectors | ✅ frozen |
| [`orbit-v1/`](orbit-v1/) | ORBIT 1.0 — Telegram bot, memory, briefings, interests, deadlines | ✅ frozen |
| [`scripts/`](scripts/) | Shared tooling — `backup.ps1` (daily git + OneDrive + D1 export via Scheduled Task) | 🔒 live |
| [`orbit/`](orbit/) | Legacy v1 knowledge store (markdown) — mirrored to OneDrive by the backup task | 📦 legacy |
| [`docs/`](docs/) | v1-era deployment runbooks (Serv00, Oracle) | 📦 legacy |

The root of this repository doubles as the v1 working copy (historical
accident — the v1 files here are byte-identical to `orbit-v1/`). New work goes
in `orbit-v6/` or later; nothing is added at the root.

## ORBIT 6.0 plan

- **Plan:** [`orbit-v6/docs/v6-plan.md`](orbit-v6/docs/v6-plan.md) —
  repository audit, architecture decisions, 10-stage implementation plan,
  3 migrations, test matrix, release gate
- **Stages:** 0 Reliability → 1 Interest intelligence → 2 Research engine →
  3 Open-source radar → 4 Relevance engine → 5 Discovery memory →
  6 Telegram quality → 7 Natural interaction → 8 Watchtower → 9 Security →
  10 Docs & release
- Each stage lands with tests; production deploy only after explicit approval.
- **Prior releases:** [`orbit-v5/CHANGELOG.md`](orbit-v5/CHANGELOG.md),
  [`orbit-v5/docs/v5-report.md`](orbit-v5/docs/v5-report.md)

## Conventions

- **Deploy:** from `orbit-v6/bot` (same Worker `orbit-bot`, same D1 database —
  v5 remains deployable as a rollback)
- **Secrets:** never committed; Worker secrets live in Cloudflare, local
  secrets in `.dev.vars` (gitignored). `.env.example` documents names only.
- **Backups:** daily Scheduled Task runs `scripts/backup.ps1` (git commit,
  OneDrive mirror, D1 table export). Dumps stay outside the repository.
- **Tests:** `cd orbit-v6/bot && npm test` before every deploy.
