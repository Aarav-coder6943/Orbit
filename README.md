# ORBIT

Personal AI operations platform — a Telegram bot on Cloudflare Workers that
maintains structured knowledge about projects, commitments and deadlines, plus
an evolving set of autonomy features (voice, desktop execution, watchtower).

**Live system:** ORBIT 3.0 · `orbit-bot.aaravdevs.workers.dev` · see
[`orbit-v4/README.md`](orbit-v4/README.md) for current features.

## Repository layout

Each major version is a self-contained snapshot in a numbered folder. Older
versions are **frozen** — kept for history, never modified.

| Folder | What it is | Status |
|---|---|---|
| [`orbit-v4/`](orbit-v4/) | **ORBIT 4.0** — voice intelligence, desktop autonomy, watchtower | 🔄 active development |
| [`orbit-v3/`](orbit-v3/) | ORBIT 3.0 — planner, project intel, mission mode, follow-ups, smart capture | ✅ complete, frozen |
| [`orbit-v2/`](orbit-v2/) | ORBIT 2.0 — priority engine, decision journal, Mission Control, connectors | ✅ frozen |
| [`orbit-v1/`](orbit-v1/) | ORBIT 1.0 — Telegram bot, memory, briefings, interests, deadlines | ✅ frozen |
| [`scripts/`](scripts/) | Shared tooling — `backup.ps1` (daily git + OneDrive + D1 export via Scheduled Task) | 🔒 live |
| [`orbit/`](orbit/) | Legacy v1 knowledge store (markdown) — mirrored to OneDrive by the backup task | 📦 legacy |
| [`docs/`](docs/) | v1-era deployment runbooks (Serv00, Oracle) | 📦 legacy |

The root of this repository doubles as the v1 working copy (historical
accident — the v1 files here are byte-identical to `orbit-v1/`). New work goes
in `orbit-v4/` or later; nothing is added at the root.

## ORBIT 4.0 plan

- **Assessment:** [`orbit-v4/docs/assessment.md`](orbit-v4/docs/assessment.md) —
  architecture audit, reuse analysis, threat model, cost, roadmap
- **Phases:** 1 Voice → 2 Desktop Foundation → 3 Computer Execution →
  4 Watchtower → 5 Automation Ecosystem → 6 Voice-First Desktop
- Each phase ships with tests, docs, a git tag, and a rollback plan.
- **Report:** [`orbit-v4/docs/v4-report.md`](orbit-v4/docs/v4-report.md) —
  full ORBIT 4.0 report (delivery, verification, security, gaps)
- **Changelog:** [`orbit-v4/CHANGELOG.md`](orbit-v4/CHANGELOG.md)

## Conventions

- **Deploy:** from `orbit-v4/bot` (same Worker `orbit-bot`, same D1 database —
  v3 remains deployable as a rollback)
- **Secrets:** never committed; Worker secrets live in Cloudflare, local
  secrets in `.dev.vars` (gitignored). `.env.example` documents names only.
- **Backups:** daily Scheduled Task runs `scripts/backup.ps1` (git commit,
  OneDrive mirror, D1 table export). Dumps stay outside the repository.
- **Tests:** `cd orbit-v4/bot && npm test` before every deploy.
