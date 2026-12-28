# ORBIT

Cloud-hosted personal AI operations manager, running as a serverless Telegram
bot on Cloudflare Workers.

ORBIT maintains structured knowledge about projects, interests, research,
commitments and deadlines — reachable from Telegram — so you never have to
manually maintain a second brain.

## Status

ORBIT 6.0 complete (built, tested, **not yet deployed** — production deploy
and remote migrations 0017–0019 await explicit approval): personal
intelligence & natural interaction — weighted interest profile, web research
engine, open-source radar, relevance engine, discovery memory, natural
briefings, Watchtower incident handling, shared SSRF guard. Plan:
`docs/v6-plan.md`, report: `docs/v6-report.md`.

ORBIT 5.1 released — human interaction engine: dialogue state, natural
responses, calibrated personality, proactive check-ins. See
`docs/assessment.md` for the architecture audit and roadmap,
`docs/personality.md` for personality details,
`docs/reminders.md` for 5.0 Phase 2 details,
`docs/voice.md` for Phase 1 details, `docs/device.md` for Phase 2 details,
`docs/agent.md` for Phase 3 details, `docs/watchtower.md` for Phase 4 details,
`docs/automation.md` for Phase 5 details,
`docs/voice-desktop.md` for Phase 6 details,
`docs/v4-report.md` for the full ORBIT 4.0 report,
`docs/v5-report.md` for the full ORBIT 5.0 report,
`docs/v5.1-diagnosis.md` for the 5.1 pre-implementation audit,
`docs/v5.1-report.md` for the full ORBIT 5.1 report,
`CHANGELOG.md` for release history,
`docs/v3-plan.md` for the v3 roadmap.

| Phase | Scope | Status |
|---|---|---|
| v1 | Telegram, cloud, memory, capture, briefings, interests, deadlines, fetch | ✅ (frozen in `orbit-v1/`) |
| 2.0 | Priority engine, memory, decision journal, Mission Control, briefings v2, connectors, radar | ✅ (frozen in `orbit-v2/`) |
| 3.0-1 | Adaptive day planner: free blocks, priority allocation, versioned plans, `/plan` | ✅ 2026-12-05 |
| 3.0-2 | Project intelligence: milestones, subtasks, honest progress, health | ✅ 2026-12-06 |
| 3.0-3 | Mission mode: `/mission`, primary objective, inline buttons | ✅ 2026-12-06 |
| 3.0-4 | Intelligent follow-ups: nudges, postponement detection, quiet hours | ✅ 2026-12-06 |
| 3.0-5 | Smart capture classification + personal analytics | ✅ 2026-12-06 |
| 4.0-1 | Voice notes: whisper STT → existing pipeline, dedup, retention policy, deadline confirmation | ✅ 2026-12-07 |
| 4.0-2 | Desktop foundation: agent daemon, device pairing, task ledger, approvals, emergency stop | ✅ 2026-12-07 |
| 4.0-3 | Computer execution: AgentAdapter (OpenCode/OpenMausBot), controlled terminal | ✅ 2026-12-07 |
| 4.0-4 | Watchtower: monitors, snapshots, change alerts | ✅ 2026-12-07 |
| 4.0-5 | Automation ecosystem: n8n webhooks, GitHub Actions dispatch | ✅ 2026-12-08 |
| 4.0-6 | Voice-first desktop: push-to-talk, TTS, spoken verified results (wake word deferred) | ✅ 2026-12-09 |
| 5.0-1 | Personality system: configurable tone, context-calibrated humour, anti-repetition | ✅ 2026-12-09 |
| 5.0-2 | One-time + recurring reminders: natural language, alarm-style delivery, exactly-once, D1-persistent | ✅ 2026-12-12 |
| 5.0-3 | Voice overhaul: diagnosis-led, confidence tiers, shared intent, TTS polish | ✅ 2026-12-13 |
| 5.0-4 | Integration: personality × reminders × voice across every surface | ✅ 2026-12-13 |
| 5.0-5 | Test matrix, security regression, docs, ORBIT 5.0 report | ✅ 2026-12-13 |
| 5.1-0 | Conversational audit: traced message path, evidence-backed diagnosis | ✅ 2026-12-15 |
| 5.1-1 | Dialogue state: pending questions, deterministic follow-up resolution, grounding (migration `0016`) | ✅ 2026-12-15 |
| 5.1-2 | Natural responses: central reply polish, social fast-path (0 model calls), conversational prompt rules | ✅ 2026-12-15 |
| 5.1-3 | Personality calibration: project/technical contexts, humour table, robotic-phrase bans, repair rules | ✅ 2026-12-15 |
| 5.1-4 | Proactive check-ins: grounded candidates, frequency caps, quiet hours, `/proactive` + `/quiet` | ✅ 2026-12-15 |
| 5.1-5 | Efficiency metrics + conversational evaluation suite + ORBIT 5.1 report | ✅ 2026-12-15 |
| 6.0-0 | Reliability: cron failures recorded (not deleted), checkin runs finish, cron LLM token budget | ✅ 2026-12-27 |
| 6.0-1 | Interest intelligence: weighted 7-category profile, feedback learning (migration `0017`) | ✅ 2026-12-27 |
| 6.0-2 | Web research engine (`personal-intelligence`): multi-source search, dedupe, verification (migration `0018`) | ✅ 2026-12-27 |
| 6.0-3 | Open-source radar (`opensource-radar`): GitHub/HN/HF/PyPI/npm with evidence, not star-ranked | ✅ 2026-12-27 |
| 6.0-4 | Personal relevance engine: project + hardware fit scoring, no generic recs | ✅ 2026-12-27 |
| 6.0-5 | Discovery memory: provenance split, feedback→interest loop, `/discoveries` | ✅ 2026-12-27 |
| 6.0-6 | Telegram quality: natural morning/evening briefings, overdue ageing, chunking | ✅ 2026-12-28 |
| 6.0-7 | Natural interaction: conversational replies, no robotic reports, ID stripping | ✅ 2026-12-28 |
| 6.0-8 | Watchtower incidents: one alert per incident, grouping, recovery notice (migration `0019`) | ✅ 2026-12-28 |
| 6.0-9 | Security: shared SSRF guard, prompt-injection resistance suite | ✅ 2026-12-28 |
| 6.0-10 | Docs, changelog, backup export list, release gate (deploy needs approval) | ✅ 2026-12-28 |

Run tests: `cd bot && npm test` (925 unit tests) and `cd desktop && npm test` (116 agent tests).
Desktop agent: `cd desktop && npm run build`, then `.\start-agent.ps1` (see `docs/device.md`).
Apply migrations: `cd bot && npx wrangler d1 migrations apply orbit --remote`.
Deploy: `cd bot && npx wrangler deploy` (from `orbit-v6/bot` — same Worker, same D1).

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

### Commands

| Command | What it shows |
|---|---|
| `/start` | Greeting |
| `/status` | Mode + day schedule + top focus + overdue + stalled + counts (↻ refresh button) |
| `/today` | Today's schedule, due-today, do-these-next (↻ refresh button) |
| `/week` | 7-day agenda with deadlines on their days |
| `/focus` | Top 5 ranked by the priority engine, with per-factor explanations |
| `/projects` | Projects with health (blocked/overdue/stalled/on-track), honest progress %, next action |
| `/schedule` | Full schedule view: day, recurring, exceptions, mode, conflicts |
| `/plan` | Today's day plan: fixed commitments, time-blocked tasks, progress (versioned) |
| `/mission` | Execution view: primary objective, progress, ✓/⏭ inline buttons |
| `/stats` | Personal analytics: completion, priority mix, effort accuracy, weekday pattern |
| `/memory` | Inspect remembered facts/assumptions/suggestions |
| `/review` | Decision journal: due reviews + recently reviewed |
| `/discover` | On-demand discovery briefing (once/day, then replays stored one) |
| `/interests` | Weighted interest profile: effective/base/learned, top topics, recent learning (`base <category> <0–1>`, `reset`) |
| `/research <topic>` | Multi-source research (HN, news, GitHub, Hugging Face, npm; or a feed URL) — deduped, verified, saved to discovery memory |
| `/radar [topic]` | Open-source radar: new projects, releases, discussions, models, packages with structured evidence (license/updates/contributors/docs/hardware/pricing/limitations — unknown stays "unknown"); recency + relevance ordered, never star-ranked |
| `/profile` | Relevance profile: projects + hardware the scorer matches against (`project <name> \| <desc>`, `hw <line>`, `reset`) |
| `/discoveries [day\|week\|month\|all]` | Discovery memory with provenance split — source facts verbatim, AI notes marked `AI:`; feedback via `save/explore/reject/ignore` also tunes the interest profile |
| `/personality` | Tone config: humour, verbosity, formality, emoji, sarcasm (set: `/personality humour=low`) |
| `/proactive` | Casual check-in controls: status, `/proactive off` (operational updates unaffected), `/proactive 3` (weekly cap) |
| `/quiet` | Pause casual check-ins: `/quiet 8h`, `/quiet until 7pm`, `/quiet off` |
| `/remind` | Create a reminder: `/remind in 45 minutes submit homework`, `/remind every day at 9am water plants` |
| `/reminders` | List reminders grouped by state, with ids and buttons on firing (Done / Snooze / Reschedule / Stop) |
| `/cancelreminder` | Cancel by id: `/cancelreminder orbit-rem-0001` |
| `/export` | Export of all records |

- Natural language does the rest: capture facts ("capture this: …"), set
  priorities ("physics assignment is critical, due tomorrow, ~2 hours"),
  remember preferences ("remember that I study best in the morning"),
  log decisions ("I'm going with X because Y"), read feeds/repos,
  set alarms ("remind me to stretch in 10 minutes", "wake me at 6").
- Smart capture tags each save with a category and `explicit` vs `inferred`
  basis; inferred items can never carry a due date or effort estimate.
- Follow-up replies: the daily digest accepts "done" / "not relevant" for any
  item it lists.
- Schedules are captured naturally: "school every weekday until 2:30",
  "unavailable this Sunday", "switch to exam mode until the 20th".

### Scheduled jobs (all idempotent via `cron_runs`, `&force=1` overrides)

| UTC | IST | Job |
|---|---|---|
| 00:30 daily | 06:00 | Proactive check (deterministic, free): overdue, stalls, conflicts |
| 02:30 daily | 08:00 | Operations briefing + follow-up digest (briefing = 1 model call; follow-ups deterministic) |
| 14:00 Sun | 20:00 Sun | Weekly review (stats + 1 model call) |
| 14:30 daily | 20:00 | Discovery briefing (interest-ranked radar) + casual check-in (deterministic, capped) |

- Manual triggers (key-protected): `/internal/briefing`, `/internal/discovery`,
  `/internal/proactive`, `/internal/weekly`, `/internal/followups`,
  `/internal/checkin`, `/internal/plan`, `/internal/view?cmd=…`
  (schedule|memory|review|plan|mission|stats|projects).
- Deploy changes: `cd bot && npx wrangler deploy`.
- Backups: `scripts/backup.ps1`, run daily at 21:00 via Scheduled Task
  `ORBIT-Daily-Backup` (dumps all 27 D1 tables to OneDrive).
