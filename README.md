# ORBIT

Cloud-hosted personal AI operations manager, powered by [Hermes Agent](https://github.com/NousResearch/hermes-agent).

ORBIT maintains structured knowledge about projects, interests, research, commitments
and deadlines — reachable from Telegram — so you never have to manually maintain a
second brain.

## Status

| Milestone | Scope | Status |
|---|---|---|
| 1 | Telegram connectivity, cloud availability, persistent project memory, basic information capture | In progress |
| 2 | Daily personal operations briefing (Hermes cron) | Planned |
| 3 | Daily AI tools & technology discovery briefing | Planned |
| 4 | Interest tracking from repeated research/conversations | Planned |
| 5 | Deadline & project prioritization | Planned |
| 6 | Read-only integrations with authorized information sources | Planned |

## Architecture

ORBIT does not rebuild what Hermes already provides. Hermes Agent provides the
Telegram gateway, conversational memory, session persistence, cron scheduling,
approvals and security. ORBIT adds a **structured store** that is deliberately
kept separate from conversational memory:

```
Telegram ──► Hermes Gateway (single process, cloud host)
               │
               ├── Conversational memory → Hermes built-in (MEMORY.md, session search)
               ├── Structured store      → orbit/ directory in this workspace (ORBIT skill)
               ├── Briefings             → Hermes cron → Telegram home channel (milestone 2+)
               └── Sources               → read-only integrations (milestone 6)
```

### Layout

```
Orbit/
├── README.md            ← this file
├── docs/
│   ├── architecture.md  ← proposed architecture and integration limits
│   └── plan.md          ← staged implementation plan
├── orbit/               ← the structured store (the actual "second brain")
│   ├── INDEX.md         ← machine-maintained index over all records
│   ├── projects/        ← one markdown file per project
│   ├── commitments/     ← explicit deadlines/commitments (never inferred)
│   └── inbox/           ← captured facts awaiting classification
└── (skill)              ← ~/.hermes/skills/orbit/SKILL.md — how Hermes edits the store
```

## Principles

- Prefer existing Hermes functionality over custom code.
- Structured data lives in `orbit/`, separate from conversational memory.
- Never silently invent deadlines or commitments — only record what was stated,
  with the source and date of the statement.
- Consequential actions go through Hermes' approval gate.
- Credentials live only in `~/.hermes/.env`, never in this repository.
- Read-only integrations wherever possible; exports and backups supported.

## Operating it

- Chat: Telegram bot (allowlisted to one user).
- Inspect records: open `orbit/` directly, or ask ORBIT over Telegram.
- The ORBIT skill (`~/.hermes/skills/orbit/SKILL.md`) defines how records are
  created and updated.
