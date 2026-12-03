# ORBIT Architecture

## Goal

A Telegram-accessible AI operations manager that maintains structured knowledge
about projects, interests, research, commitments and deadlines, running in the
cloud independent of any personal laptop.

## Principle: extend Hermes, don't rebuild it

Hermes Agent already provides every infrastructure concern ORBIT needs. The
architecture therefore consists of Hermes plus one addition: a structured,
file-based store with a skill that teaches Hermes to maintain it.

| Requirement | Provided by |
|---|---|
| Telegram interface | Hermes gateway (polling; webhook on cloud platforms that sleep) |
| Conversational memory, inspectable | Hermes MEMORY.md + FTS5 session search (`/resume search`) |
| Persistent structured DB | `orbit/` directory + ORBIT skill (this repo) |
| Daily briefings | Hermes cron scheduler, natural-language jobs, Telegram delivery |
| Deadlines & prioritization | ORBIT skill rules + cron (milestones 2, 5) |
| Interest tracking | ORBIT skill + memory nudges (milestone 4) |
| Approval for consequential actions | Hermes approval gate (`/approve`, `/deny`) |
| Backups & export | Plain markdown/JSON files — trivially exportable; `hermes update` takes config snapshots |
| Credential protection | `~/.hermes/.env` only; `privacy.redact_pii` available |

## Data separation

- **Conversational memory** (Hermes): ephemeral context, summaries, user profile.
  Good for "what did we discuss", bad for "list my active projects".
- **Structured store** (`orbit/`): one markdown file per record with YAML
  frontmatter. Stable, diffable, greppable, exportable, survives Hermes
  updates, and readable without Hermes. The ORBIT skill is the only writer.

Record types (milestone 1: projects + inbox):

```yaml
---
id: orbit-project-0001
type: project
status: active        # active | paused | done | archived
created: 2026-12-03
updated: 2026-12-03
deadlines: []         # only ever populated from explicit user statements
tags: []
---
# Title
...body: goal, next action, notes...
```

`deadlines` entries carry `stated_on` and `source` (e.g. `telegram:9023380742`).
A deadline without a source is invalid — the skill forbids inventing them.

## Security model

- Gateway allowlist: `TELEGRAM_ALLOWED_USERS=9023380742` (single user; all other
  senders are denied by Hermes' default-deny policy).
- Dangerous commands require approval in chat (`/approve` / `/deny`).
- No write integrations in early milestones; sources are read-only when added.
- Credentials never enter this repository.

## Integration limitations (identified up front)

1. **Telegram credentials** must be created by the user (@BotFather) — done.
2. **Cloud host**: Oracle Cloud Always Free VM chosen (truly free, always-on,
   polling mode). Fly.io/Railway rejected: they bill or sleep, which would drop
   scheduled briefings. Requires an Oracle account — the one manual step left.
3. **Windows vs Linux**: gateway currently runs on the development machine as a
   Windows scheduled task; the cloud deployment is a Linux systemd service
   (`hermes gateway install`). The `orbit/` store and skill are plain files and
   move with `rsync`/git.
4. **Webhook vs polling**: polling on always-on hosts; webhook only needed for
   sleep-capable platforms (not chosen).
5. Model provider: Nous Portal (logged in) with a free default model —
   marginal API cost ≈ 0, satisfying "minimize API expenditure".

## What is deliberately NOT built

- No custom server, bot framework, database server, or agent framework.
- No extra agents — one Hermes instance, one skill.
- No write access to external systems until a later milestone requires it.
