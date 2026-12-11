# ORBIT

Personal AI operations platform — a Telegram bot on Cloudflare Workers that
maintains structured knowledge about projects, commitments and deadlines, plus
an evolving set of autonomy features (voice, desktop execution, watchtower).

**Live system:** ORBIT 4.0 · `orbit-bot.aaravdevs.workers.dev` · see
[`orbit-v5/README.md`](orbit-v5/README.md) for current features.

## Repository layout

Each major version is a self-contained snapshot in a numbered folder. Older
versions are **frozen** — kept for history, never modified.

| Folder | What it is | Status |
|---|---|---|
| [`orbit-v5/`](orbit-v5/) | **ORBIT 5.0** — personality, reminders, voice overhaul | 🔄 active development |
| [`orbit-v4/`](orbit-v4/) | ORBIT 4.0 — voice intelligence, desktop autonomy, watchtower | ✅ complete, frozen |
| [`orbit-v3/`](orbit-v3/) | ORBIT 3.0 — planner, project intel, mission mode, follow-ups, smart capture | ✅ complete, frozen |
| [`orbit-v2/`](orbit-v2/) | ORBIT 2.0 — priority engine, decision journal, Mission Control, connectors | ✅ frozen |
| [`orbit-v1/`](orbit-v1/) | ORBIT 1.0 — Telegram bot, memory, briefings, interests, deadlines | ✅ frozen |
| [`scripts/`](scripts/) | Shared tooling — `backup.ps1` (daily git + OneDrive + D1 export via Scheduled Task) | 🔒 live |
| [`orbit/`](orbit/) | Legacy v1 knowledge store (markdown) — mirrored to OneDrive by the backup task | 📦 legacy |
| [`docs/`](docs/) | v1-era deployment runbooks (Serv00, Oracle) | 📦 legacy |

The root of this repository doubles as the v1 working copy (historical
accident — the v1 files here are byte-identical to `orbit-v1/`). New work goes
in `orbit-v5/` or later; nothing is added at the root.

## ORBIT 5.0 plan

- **Assessment:** [`orbit-v5/docs/assessment.md`](orbit-v5/docs/assessment.md) —
  architecture audit, reuse analysis, threat model, cost, roadmap (v4-era)
- **Phases:** 1 Personality → 2 Reminders → 3 Voice Overhaul →
  4 Integration → 5 Tests/Security/Docs
- Each phase ships with tests, docs, a git tag, and a rollback plan.
- **Report:** [`orbit-v5/docs/v5-report.md`](orbit-v5/docs/v5-report.md) —
  full ORBIT 5.0 report (delivery, verification, security, gaps)
- **Prior report:** [`orbit-v5/docs/v4-report.md`](orbit-v5/docs/v4-report.md)
- **Changelog:** [`orbit-v5/CHANGELOG.md`](orbit-v5/CHANGELOG.md)

## Conventions

- **Deploy:** from `orbit-v5/bot` (same Worker `orbit-bot`, same D1 database —
  v4 remains deployable as a rollback)
- **Secrets:** never committed; Worker secrets live in Cloudflare, local
  secrets in `.dev.vars` (gitignored). `.env.example` documents names only.
- **Backups:** daily Scheduled Task runs `scripts/backup.ps1` (git commit,
  OneDrive mirror, D1 table export). Dumps stay outside the repository.
- **Tests:** `cd orbit-v5/bot && npm test` before every deploy.
