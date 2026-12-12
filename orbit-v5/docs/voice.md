# ORBIT 4.0 — Phase 1: Telegram Voice Notes

> **ORBIT 5.0:** Phase 3 overhauled this pipeline — confidence tiers, the
> low-confidence write gate, language-label gating and TTS sanitization.
> See `docs/voice-diagnosis.md` for the evaluation, benchmark and design.

**Status:** implemented 2026-12-07 · **Tests:** 30 (voice) + 130 (existing) = 160 passing
**Spec:** say it, capture it — voice notes become ordinary ORBIT messages.

---

## What shipped

```
Telegram voice note
  → webhook (200 fast; work in ctx.waitUntil)
  → validate   (allowlist · private chat · mime · ≤10 MB · ≤15 min)
  → dedup      (one run per file_unique_id — ON CONFLICT DO NOTHING)
  → download   (getFile → fetch; real byte count re-checked; 1 retry)
  → transcribe (Workers AI whisper-large-v3-turbo; 1 retry; audio discarded)
  → outcome    (empty/noise → friendly dead-end, NO LLM call)
  → handleMessage (existing pipeline: tools, smart capture, clarifications)
```

Transcripts enter the **same** `handleMessage` pipeline as typed text — no new
NLU, all v3 behavior inherited unchanged.

## Files

| File | Role |
|---|---|
| `bot/migrations/0009_voice.sql` | `voice_notes` table (metadata + transcript only) |
| `bot/src/voice.ts` | Pure logic: validation, `Transcriber` interface, whisper adapter, outcome rules, transcript wrapping, retry |
| `bot/src/index.ts` | `processVoiceNote`, webhook branch, `/internal/voice-test`, daily LLM ceiling |
| `bot/tests/voice.test.ts` | 30 unit tests (fake transcriber, no network) |
| `wrangler.jsonc` | `"ai": { "binding": "AI" }`, `LLM_DAILY_LIMIT` var |

## Design decisions

**Swappable STT.** Everything downstream of audio bytes talks to the
`Transcriber` interface (`transcribe(audio) → {text, language}`). The Workers
AI adapter (`createWorkersAiWhisper`) is one implementation. To swap providers:
write a new adapter with the same signature, pass it wherever
`createWorkersAiWhisper(env.AI)` appears today (2 call sites:
`processVoiceNote`, `/internal/voice-test`). Validation, dedup, outcome rules
and the webhook are provider-agnostic.

**Audio retention: none.** Raw bytes exist only in Worker memory between
download and transcription — never written to D1, KV, R2, or logs.
`voice_notes` stores metadata + transcript. The transcript persists because it
is the conversation content (mirrored in `messages`), not an audio recording.

**Fail closed.** Silence/noise/punctuation-only transcripts get a user-facing
dead-end and **zero** LLM calls (protects the 50 req/day budget from garbage).
Failed downloads/transcription get one retry, then `failed` status + a friendly
message — never a silent drop. Every note lands in `voice_notes` with a terminal
status (`done`/`failed`/`rejected`) for audit.

**Dedup.** `file_unique_id` is UNIQUE — Telegram webhook redeliveries and
re-sent recordings collapse to one processing run. Rejections are re-messaged
on resend (feedback repeats, row does not duplicate).

**Voice-deadline rule (spec hard rule).** The system prompt now contains a
Voice section: transcripts are *uncertain dictation*; any heard deadline/date
must be echoed back and confirmed **before** saving. Combined with the
existing `basis` gate (inferred never carries dates), a heard date cannot
become a commitment unconfirmed.

**Language.** Whisper auto-detects (no `language` pin) — correct for
English/Hindi/Hinglish code-mixing in a single recording. Detected language is
stored on the row and included in the transcript marker.

**Daily LLM ceiling (threat T10).** `callLLM` now counts every OpenRouter
attempt per UTC day (`counters` key `llm:YYYY-MM-DD`) and stops at
`LLM_DAILY_LIMIT` (default 45) with a user-visible message. Deterministic
commands (`/plan`, `/mission`, `/stats`, `/today`, `/projects`) keep working
when the ceiling trips. Transcription itself is Workers AI — separate free
pool (~214 audio-min/day), unaffected by this ceiling.

## Limits & costs

| Item | Value |
|---|---|
| Max file size | 10 MB (Telegram `getFile` allows 20; we stop at 10) |
| Max duration | 15 min |
| Accepted audio | ogg/opus, mpeg, mp4, aac, wav, flac, webm (missing mime tolerated) |
| STT cost | $0.000513/audio-min → covered by 10k free neurons/day ≈ **214 min/day** |
| STT privacy | Cloudflare zero data retention; no bytes stored by ORBIT |
| LLM cost | +1..3 OpenRouter calls per note, counted against `LLM_DAILY_LIMIT` |

## Testing

- **Unit (free, automated):** `cd bot && npm test` — validation matrix, mime
  normalization, outcome rules (incl. Devanagari/Hinglish acceptance,
  punctuation-noise rejection), wrapping, whisper adapter contract (fake
  `AiRunner`), base64 round-trips incl. chunk boundaries, retry semantics.
- **Integration (free, one call):** real whisper without Telegram:
  ```
  POST https://orbit-bot.aaravdevs.workers.dev/internal/voice-test?key=<BRIEFING_KEY>
  {"audio_base64": "<base64 wav/ogg>", "mime": "audio/wav"}
  → {"ok": true, "text": "...", "language": "...", "ms": 1234}
  ```
- **E2E (manual, 1 step):** send a real voice note in Telegram → expect a
  normal ORBIT reply; `voice_notes` row ends `done`; a deadline heard in the
  note gets its date echoed back for confirmation before saving.

## Release plan

1. `npm test` + `npx tsc --noEmit` green (local)
2. `npx wrangler d1 migrations apply orbit --remote` (adds `voice_notes`; additive only)
3. `npx wrangler deploy` **from `orbit-v5/bot`** (same Worker `orbit-bot`, same D1; `wrangler.jsonc` differs from v3 only by `ai` binding + `LLM_DAILY_LIMIT`)
4. `/health` → `ok`; `/internal/voice-test` with a sample → transcript
5. One real Telegram voice note end-to-end
6. Backup script table list already extended (`voice_notes` = 16th table)
7. Commit + tag `v4-phase1`

## Rollback plan

- **Code:** redeploy v3 — `cd orbit-v3/bot && npx wrangler deploy`
  (v3 folder is frozen and untouched; same Worker name/D1, so it fully
  restores prior behavior). Or `git revert` the phase commits on `main`.
- **Schema:** migration is additive; a rollback needs no schema change
  (extra table is inert to v3 code). If desired:
  `DROP TABLE voice_notes;` — D1 data loss limited to voice metadata/transcripts.
- **Budget ceiling:** `LLM_DAILY_LIMIT` is a var — set it high in
  `wrangler.jsonc` (or remove the var to fall back to the 45 default) if the
  ceiling ever misbehaves; no redeploy of v3 needed to neutralize it (v3 code
  ignores the var).

## Out of scope (later phases)

Desktop voice input/output, wake word, push-to-talk, TTS replies (Phase 6);
task ledger/approvals (Phase 2); watchtower (Phase 4).
