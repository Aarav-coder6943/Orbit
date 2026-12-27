# ORBIT 5.0 Phase 2 — Reminders (alarm-style, exactly-once)

One-time and recurring reminders delivered as Telegram alarm messages with
action buttons. Pure logic lives in `bot/src/reminders.ts` (93 unit tests);
persistence and delivery in `bot/src/index.ts`; table `reminders`
(migration `0014_reminders.sql`).

## Why a separate table from `schedules`

`schedules` model what the day *looks like* (availability, events, routines
with exceptions). Reminders are **delivery objects**: wake me at X, with
buttons, retries and an exactly-once contract. Different lifecycle,
different table — recurring reminders are internally distinct from one-time
(`kind` column) and still distinct from schedules.

## State model

```
pending ──claim──▶ delivering ──Telegram accepts──▶ delivered ──Done──▶ completed
   ▲                   │
   │                   ├─send fails (attempts < 3)──▶ pending (retry next tick)
   │                   └─send fails (attempts = 3)──▶ failed
   ├─snooze / reschedule (from delivered/pending/failed)──┐
   └──────────────────────────────────────────────────────┘
any live state ──cancel──▶ cancelled        recurring: after send → pending (next occurrence)
```

- `pending → delivering` is an **atomic SQL claim**
  (`UPDATE … WHERE id = ? AND status = 'pending'`): duplicate or overlapping
  sweeps cannot double-send — the loser sees `changes = 0` and skips.
- `delivering → delivered` happens **only after `sendText` resolves**
  (Telegram accepted the message). A crash mid-send leaves the row in
  `delivering`; the next sweep recovers it (optimistic `updated_at` guard)
  or fails it after the attempt cap (`MAX_DELIVERY_ATTEMPTS = 3`).
- `pending → completed` is deliberately forbidden: completion implies
  delivery first.

## Overdue handling (honest, no flooding)

| Case | Behaviour |
|---|---|
| One-time ≤ 6h late | Sent with a `(was due 42m late)` note |
| One-time > 6h late | Expired to `failed` with `missed: … grace window` — visible in `/reminders`, never replayed |
| Recurring ≤ 3h late | One late message, then advances |
| Recurring > 3h late | Advances **silently** to the next future occurrence — no backlog replay |

Grace windows: `ONCE_GRACE_MS = 6h`, `RECURRING_GRACE_MS = 3h`
(`reminders.ts`). A recurring row never accumulates missed occurrences.

## Delivery & buttons

Fired message: `⏰ REMINDER`, title, `Scheduled: Tue 9 Dec, 17:30 IST`,
repeats line for recurring, lateness note, row id. Buttons are **protocol
tokens** (`rem:<id>:<action>`) parsed exactly and handled without a model —
they work on the day the LLM quota is spent:

- **Done** — one-time: `delivered → completed`. Recurring: acknowledges only
  (the series continues; the message says so).
- **Snooze 5/15/30** — back to `pending` at now+N, `snooze_count + 1`.
- **Reschedule** — stores a 10-minute prompt in `meta`
  (`reschedule_prompt:<chatId>`); the next non-command message is parsed as
  the new time (same clarify rules). `/cancel` aborts; any other command
  dismisses; stale prompts self-expire.
- **Stop** (recurring only) — `cancelled`, no further occurrences.

Every button action is audited (`reminder_completed`, `reminder_snoozed`,
`reminder_rescheduled`, `reminder_stopped`).

## Creating reminders

**Commands (deterministic, no model):**
- `/remind <when> <what>` — e.g. `/remind in 45 minutes submit homework`,
  `/remind tomorrow 9am call mom`, `/remind every day at 9am water plants`,
  `/remind next monday 8:30 am stand-up`.
- `/reminders` — grouped list (Pending / Waiting on you / Completed /
  Missed) with ids and relative times.
- `/cancelreminder orbit-rem-0001`.

**Natural language (text *and* voice — both funnel through `handleMessage`):**
the model calls `create_reminder(title, when)`, `list_reminders`, or
`update_reminder(id, action, …)`. Ambiguous times come back as
`clarify: …` for the model to relay verbatim — the parser never guesses.

**Parsing rules** (`parseWhen` / `parseRecurrence` / `parseRemindInput`):
- Relative: `in 45 minutes`, `in 2 hours`, `in an hour`, `in 3 days`.
- Explicit: `2026-12-25 at 9am`, `2026-12-25 17:30` (leading-zero `09:00`
  is 24h; `17:30` is 24h; `9:00`/`9` without meridiem → **asks AM or PM**).
- Day refs: `today`, `tomorrow`, `tonight`, `monday`, `next monday` — a
  stated day with a past time asks (never silently rolls); a bare clock
  time today-if-ahead else tomorrow.
- Recurring: `every day at 9am`, `daily 17:30`, `every weekday at 8:30 am`,
  `every monday 18:00` → `daily | weekdays | weekly:<0-6>`.
- Time must consume the whole expression — trailing words are title, never
  swallowed into the time (`splitWhenTitle` tries longest prefix first).

## Idempotency

`idempotency_key = chat|lower(title)|due_at` (UNIQUE): a webhook redelivery
or a repeated voice transcript creating the same reminder hits
`ON CONFLICT DO NOTHING` and the reply points at the existing id. The
sweep's atomic claim is the second layer: even two concurrent cron runs
send one message.

## Scheduling (no new cron trigger)

The sweep rides the existing `*/15 * * * *` slot (watchtower + automation +
reminders in one `Promise.all`) — the free plan caps triggers at 5 and the
briefing/follow-up/discovery/proactive/weekly slots are untouched.
`GET /internal/reminders?key=…[&state=1]` runs a sweep manually and dumps
row state for verification.

## Restart / deploy / downtime survival

All state is in D1. A reminder due during downtime fires on the first sweep
after recovery (within grace), or is honestly expired — never lost, never
double-sent (claim + `delivering` recovery are guarded by status).

## Day-surface integration (Phase 4)

Due-today reminders are no longer invisible outside `/reminders`:

- **Briefing** (`03:30 IST`) embeds a deterministic `Reminders:` block after
  the schedule block; the prompt marks it verbatim (already shown — mention
  only conflicts).
- **`/schedule`, `/status`, `/today`** append the same block
  (`formatUpcomingReminders`, pending/delivering rows due in the IST day,
  sorted by time). Refresh buttons re-render it too.
- **Proactive check** (`06:00 IST`) escalates `failed` reminders from the
  last 24 h — delivery failures are silent in Telegram, so this is the only
  place they surface without the user asking.
- **Weekly review** reports `created / completed / failed` counts.
- Scope is one chat: day views render the requesting chat's reminders;
  briefing/proactive/weekly use the home chat (a failed row on another
  chat — e.g. the bad-chat test — never leaks into the home briefing).

Verification: `GET /internal/proactive?key=…&dry=1` and
`GET /internal/briefing?key=…&dry=1` return the composed message without
claiming the day or sending.

## Testing

- **Unit (97, `bot/tests/reminders.test.ts`):** relative/explicit/day/bare
  time parsing incl. clarify and past-date paths, title splitting,
  recurrence parsing (incl. the single-group `daily` trap), occurrence
  arithmetic (weekend skip, weekly weekday, strictly-future), state-machine
  guards (no skipping delivery confirmation, no resurrecting terminal
  states), sweep classification (claim/expire/advance/recover/skip per
  status+age), button token parsing + round-trip, formatting (incl.
  `formatUpcomingReminders` for the day views), idempotency
  keys, reschedule-prompt validation.
- **Live (after deploy):** create → fire → state check via
  `/internal/reminders?state=1`; double-trigger the sweep to prove no
  double-send; Snooze/Done/Stop callbacks; a direct-D1 past-due row for the
  missed-expiry path; a bad-chat row for the delivery-failure/retry path;
  a redeploy with a pending reminder for restart survival.

## Security / privacy

- Commands and callbacks run behind the same allowlist + private-chat +
  webhook-secret checks as every other entry point; the internal sweep
  endpoint needs `BRIEFING_KEY`.
- Reminder titles are user content stored in D1 (same retention posture as
  records); every create/cancel/snooze/reschedule/complete is in
  `audit_log`. No secrets, no new dependencies.
