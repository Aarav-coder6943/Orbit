# ORBIT Staged Implementation Plan

Each milestone is tested end-to-end before the next begins. Nothing in a later
milestone is started early.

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
10. ⬜ Cloud: deploy to Serv00 free SSH host (Oracle requires a payment
    method — replaced, see docs/deploy-serv00.md): Hermes install, move
    `orbit/` + skill, gateway daemon, verify from Telegram.
11. ✅ Backup/export check: git repo (auto-commit) + daily mirror to
    `OneDrive\ORBIT-backup` via Scheduled Task `ORBIT-Daily-Backup` (21:00).

**Exit criteria:** messaging works from Telegram against a cloud-hosted gateway,
projects persist in `orbit/`, and a spoken fact becomes a structured record.

## Milestone 2 — Daily personal operations briefing

- Hermes cron job (natural language) delivering to the Telegram home channel.
- Briefing reads `orbit/`: active projects, deadlines, stale items.
- Test: trigger cron manually, verify delivery, verify no invented content.

## Milestone 3 — Daily AI tools & technology discovery briefing

- Second cron job with a web-research prompt, curated against `interests`.
- Cost control: cheap auxiliary model for the research turn.

## Milestone 4 — Interest tracking

- Skill rule: repeated research topics are tallied into `orbit/interests.md`.
- Derived only from observed conversations/records — no guessing.

## Milestone 5 — Deadline & prioritization

- `orbit/commitments/` with explicit-source deadlines only.
- Priority ranking in briefings; overdue detection.

## Milestone 6 — Read-only source integrations

- Add read-only connectors (MCP or skills) for authorized sources.
- Every extracted fact lands in `orbit/inbox/` with source attribution.

## Testing discipline

- Every component is exercised for real before the next step (real Telegram
  message, real file write, real cron delivery).
- Credentials stay in `~/.hermes/.env`.
- Consequential actions always go through Hermes approval.
