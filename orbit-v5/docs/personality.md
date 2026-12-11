# ORBIT 5.0 Phase 1 — Personality system

Central, runtime-editable tone control for every ORBIT surface. Pure logic
lives in `bot/src/personality.ts` (unit-tested); persistence is one D1 row.

## What it controls

| Field | Levels | Default | Meaning |
|---|---|---|---|
| `humour` | off / low / medium / high | **high** | How much wit is woven into replies |
| `verbosity` | concise / normal / detailed | normal | Reply length and structure |
| `formality` | casual / neutral / formal | neutral | Register of address |
| `emoji` | off / sparse / normal | off | v4 plain-text replies preserved |
| `sarcasm` | off / light / regular | light | Dry asides only — never at the user |

Defaults live in `DEFAULT_PERSONALITY` (`bot/src/personality.ts`). The
humour default is **high** per the Phase 1 decision (2026-12-09): frequent
original wit, tuned down live as real usage shows what lands.

## Context calibration (deterministic, no model)

`classifyContext({ text, estop })` assigns one of three contexts:

- **emergency** — estop is active, or crisis wording ("emergency",
  "stop everything", standalone "fire", "urgent help"). Humour and
  sarcasm are forced **off**; the reply must be the fastest possible
  factual answer.
- **focused** — work wording ("plan", "deadline", "due", "deploy",
  "remind…"). Humour capped at **low**, sarcasm at **light**.
- **casual** — everything else. Configured levels apply as-is.

Classification is keyword-regex only — zero LLM cost, unit-tested.

## Anti-repetition (the "no recycled jokes" rules)

Two structural mechanisms, not hopes:

1. **Daily register rotation** — `registerForDay(date)` picks one of five
   *style* registers (dry understatement, playful wordplay, wry
   observation, gentle mock-formality, self-aware asides) deterministically
   from the IST day. Registers vary the flavour; the model still invents
   the actual words every time. Consecutive days cannot land on the same
   starting register by construction of the rotation test.
2. **Hard prompt rules** — the persona block forbids reusing any joke,
   phrase or bit already visible in the conversation history, plus forced
   references, callbacks, performances, insults, emoji spam, and filler
   ("How may I assist you further?" is explicitly banned).

## The persona block

`buildPersonaBlock(config, context, day)` produces a trailing system
message injected into every LLM call:

- chat replies (Telegram text **and** voice — voice funnels through the
  same `handleMessage` pipeline),
- desktop voice replies (same pipeline via `POST /device/voice`),
- morning briefing, discovery briefing, weekly review (`withPersona`).

The block is explicitly **tone only**: it restates that personality never
invents actions, results, dates or confirmations; only tool results are
evidence; errors and emergencies stay plain whatever the config says.

Cron surfaces run with `focused` context (substance first). If the config
row cannot be read, `withPersona` returns the messages untouched — a tone
failure can never break a scheduled job.

## Editing the config (no code changes)

- `/personality` — show current values plus effective values for the
  current context.
- `/personality humour=low verbosity=concise` — patch one or more fields
  (comma or space separated, case-insensitive). Invalid input is rejected
  with the valid values listed; nothing is half-applied.
- `/personality reset` — restore defaults.
- Natural language: "be less funny", "more formal" → the model calls the
  `set_personality` tool, which runs the same validation.

Every change is written to the `audit_log` (`personality_updated` /
`personality_reset`).

## Storage

D1 `meta` key `personality` (JSON). `normalizeStoredPersonality` merges
stored values with defaults field-by-field: a corrupt or partial row
degrades per field to defaults and never throws, never blocks replies.

## Security / privacy notes

- The config is tone metadata only — no PII, no secrets, audited on write.
- `/personality` runs on the allowlisted sender check like every other
  command (webhook allowlist, private chat only).
- The persona block adds ~400 tokens per LLM call — within the existing
  `MAX_TOKENS=900` reply budget and daily `LLM_DAILY_LIMIT` accounting
  (no extra calls are made; it rides the same request).

## Tests

`bot/tests/personality.test.ts` — 40 tests: context classification
(emergency/crisis/focused/casual, estop override, "firewall" not an
emergency), context caps, register rotation determinism and spread, patch
parsing/validation, stored-config normalization, and every hard rule
present in the built block.
