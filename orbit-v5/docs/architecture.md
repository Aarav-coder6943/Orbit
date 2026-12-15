# ORBIT Architecture

## Goal

A Telegram-accessible AI operations manager that maintains structured knowledge
about projects, interests, research, commitments and deadlines, running in the
cloud independent of any personal laptop.

## Design: serverless webhook bot (no always-on process)

The original plan used Hermes Agent's polling gateway on a free VM. Hosting that
fit the constraints ($0, no payment method, always-on) proved impossible, so the
bot was rebuilt as a Cloudflare Worker: Telegram **pushes** updates to a webhook
instead of a process polling for them. The Worker runs only while handling a
message, then sleeps — no server, no gateway, no laptop dependency.

| Requirement | Provided by |
|---|---|
| Telegram interface | Webhook (`POST /telegram/webhook`, secret-header checked) |
| Conversational memory | `messages` table in D1, capped at 24 msgs/chat |
| Persistent structured DB | D1 (SQLite) tables: `records`, `interests`, `counters`, `meta` |
| Daily briefings | Worker cron `30 2 * * *` UTC (08:00 IST) → ops briefing |
| Discovery briefing (M3) | Worker cron `30 14 * * *` UTC (20:00 IST) → AI/tech stories |
| Interest tracking (M4) | `log_interest` tool tallies topics; feeds the discovery briefing |
| Deadlines & prioritization (M5) | `commitment` records with `due_date`; briefings mark `[OVERDUE]` |
| Read-only integrations (M6) | `fetch_url` tool: public http(s) GET, size/time bounded, text only |
| Backups & export | `/export` command + nightly D1 dump to OneDrive (backup.ps1) |
| Credential protection | Cloudflare Worker secrets; never in this repository |

## Components

```
Telegram ──push──▶ Worker (orbit-bot.aaravdevs.workers.dev)
                     ├── webhook handler → LLM tool-loop (OpenRouter free models)
                     ├── D1 database "orbit" (structured store)
                     └── cron → ops briefing / discovery briefing ──▶ Telegram
Local: scripts/backup.ps1 (daily 21:00) → git + OneDrive mirror + D1 JSON dump
```

- **`bot/src/index.ts`** — webhook, tool loop (`save_record`, `search_records`,
  `list_records`, `log_interest`, `fetch_url`), briefings, cron dispatch.
- **`bot/schema.sql`** — D1 schema.
- **Models**: `nvidia/nemotron-3-ultra-550b-a55b:free` primary,
  `nvidia/nemotron-3.5-super-vl:free` fallback (both verified for tool-calling;
  reasoning models that return empty content are rejected and retried).
  Free tier: 50 requests/day — briefings are spaced to avoid collisions.
- **Voice** (ORBIT 5.0): Telegram voice notes and desktop dictation both go
  through Workers AI whisper (`vad_filter` on, no previous-text
  conditioning), get a confidence tier from the provider's quality
  metadata, and enter the same tool loop as text via a transcript marker —
  `low`-confidence transcripts are deterministically blocked from write
  tools until the user confirms. Design + benchmark: `docs/voice-diagnosis.md`.
- **Personality** (ORBIT 5.0): `bot/src/personality.ts` — tone config in D1
  `meta` (editable via `/personality` or the `set_personality` tool, no
  code changes), context-calibrated humour (off in emergencies), daily
  register rotation for anti-repetition; the persona block is injected into
  every LLM surface and is tone-only — facts and results are never shaped
  by it. `docs/personality.md`.
- **Reminders** (ORBIT 5.0): `bot/src/reminders.ts` — one-time and
  recurring reminders as delivery objects (`pending → delivering →
  delivered → completed`, + `cancelled`/`failed`), atomic claim +
  idempotency key for exactly-once, alarm messages with Done/Snooze/
  Reschedule buttons, 6 h overdue grace. The sweep rides the existing
  `*/15` cron slot. Due-today rows also render in the briefing,
  `/schedule`, `/status` and `/today`; the proactive check escalates
  delivery failures. `docs/reminders.md`.

## Data separation

- **Conversational memory** (`messages`): ephemeral context for multi-turn
  replies. Truncated to the newest 48 rows per chat.
- **Structured store** (`records`): durable facts with stable sequential ids
  (`orbit-capture-0001`…). Never invented: `due_date` is only ever set from an
  explicit user-stated date (prompt rule + format guard).
- **`interests`**: tallied research topics, used to filter discovery stories.

## Security model

- Allowlist: only telegram id `9023380742` is processed; everyone else ignored.
- Webhook rejects requests missing the Telegram `secret_token` header (403).
- Briefing/test endpoints require `BRIEFING_KEY` (403 otherwise).
- `fetch_url` is read-only: http(s) only, 8s timeout, 100 KB cap, tags stripped.
- No write access to any external system.
- Credentials live only in Worker secrets (wrangler `secret put`).

## Evolution log

1. **Hermes + file store** (milestone 1 original): worked locally, but the
   polling gateway required an always-on host — no free host without a payment
   method existed (Oracle/Fly need cards, Serv00 had a 72h queue, HF Spaces
   needs a paid plan, Cloudflare Containers are paid).
2. **Serverless Worker** (current): same bot token, same store semantics, same
   $0 models — no hosting problem. ~700 lines of bot code replaced the gateway.
   The Hermes laptop gateway was stopped and its startup hook removed before the
   webhook was registered (Telegram allows only one delivery mode per bot).
3. **ORBIT 5.0** (fork `orbit-v5/`, 2026-12-09 → 2026-12-13): no
   architectural change — three subsystems added inside the same Worker
   (personality config, reminder delivery, voice confidence/gate) plus
   cross-surface integration. Same Worker, same D1, additive migrations
   only (`0014`, `0015`); `orbit-v4/` stays frozen as the rollback
   baseline. Report: `docs/v5-report.md`.
4. **ORBIT 5.1 — Human Interaction Engine** (2026-12-15): still the same
   Worker and D1, one additive migration (`0016`: `dialogue_state`,
   `proactive_log`). The change is a new *layer* between input and the
   model, not a new service: `conversation.ts` (pending-state lifecycle,
   deterministic follow-up resolution, grounding notes), `compose.ts`
   (reply polish + social fast-path with 0 LLM calls), `proactive.ts`
   (check-in eligibility: caps, quiet hours, duplicate prevention) — all
   pure and unit-tested — wired into `handleMessage`'s single pipeline
   (text, Telegram voice and desktop voice still converge there).
   Deterministic resume reuses the reminder parser as the single writer
   and honours `voiceToolGate`. Preceded by an audit
   (`docs/v5.1-diagnosis.md`); report: `docs/v5.1-report.md`.
