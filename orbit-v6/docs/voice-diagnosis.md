# ORBIT 5.0 Phase 3 — Voice Diagnosis (audit first)

**Status:** diagnosis complete 2026-12-12 · implementation follows this doc
**Scope:** Telegram voice notes, desktop push-to-talk + TTS, shared intent
extraction, confidence handling, language detection, preprocessing, provider
evaluation.

---

## 1. What exists today (three surfaces)

```
A. Telegram voice note
   webhook → validate (allowlist/private/mime/≤10MB/≤15min)
   → dedup (file_unique_id UNIQUE) → download → whisper (Workers AI)
   → outcome rules (empty/noise → dead end, NO LLM call)
   → wrapTranscript("[voice message (lang) — …]") → handleMessage

B. Desktop push-to-talk (Ctrl+Alt+R)
   ptt.ps1 (winmm capture, 16 kHz WAV) → POST /device/voice
   → validate (utterance id/mime/≤5MB/≤60s/energy gate MIN_PCM_PEAK)
   → dedup (utterance_id UNIQUE, idempotent retry) → whisper
   → outcome rules → wrapTranscript → handleMessage (same pipeline!)
   → replies captured (AsyncLocalStorage) → returned → spoken (TTS queue)

C. TTS (spoken output, desktop only)
   tts.ps1 → Piper (en_US-lessac-medium) first → Windows SAPI fallback;
   Devanagari text routes straight to SAPI (no Piper Hindi voice installed)
```

**What is already right (v4 foundations we keep):**

| Area | Status |
|---|---|
| Swappable STT | `Transcriber` interface; whisper is one adapter (2 call sites) |
| Shared intent extraction | Text, Telegram voice and device voice all funnel into **one** `handleMessage` → one TOOLS array → one LLM loop. There is no second NLU. |
| Fail-closed outcome rules | Empty/punctuation transcripts never reach the LLM (protects the 45-call/day budget) |
| Audio retention | Bytes live only in Worker memory during transcription; tables store metadata + transcript only |
| Dedup / idempotency | `file_unique_id` and `utterance_id` UNIQUE — redeliveries and retries collapse to one run |
| Device energy gate | Digital silence rejected **before** whisper can hallucinate "Thank you." |
| Heard-date rule | SYSTEM_PROMPT hard rule: heard dates are echoed + confirmed before saving |
| LLM ceiling | Voice multiplies LLM calls but is counted against `LLM_DAILY_LIMIT` |
| TTS engine chain | Piper → SAPI, base64 stdin, temp WAV deleted, engine diagnostics logged |
| Probe | `POST /internal/voice-test` exercises the binding end to end |

## 2. Gaps vs the Phase 3 spec

1. **No confidence tiers.** Whisper returns per-segment `avg_logprob`,
   `compression_ratio`, `no_speech_prob`, plus `language_probability` and
   `duration_after_vad` — we discard all of it. `transcriptionOutcome` only
   checks "has words". A garbled transcript gets the full tool loop and can
   mutate state on the first pass.
2. **Preprocessing knobs unused.** Workers AI whisper accepts `vad_filter`
   (default **false**), `condition_on_previous_text` (default **true** —
   hallucination-loop prone), `hallucination_silence_threshold`. The Telegram
   path has no energy gate (ogg is not measurable without decoding), so VAD
   matters most exactly where it is off. Nothing is benchmarked.
3. **No deterministic write gate.** The only consequential-action protection
   is the prompt's heard-date rule. Nothing structurally prevents a
   low-confidence voice transcript from executing a write.
4. **Language detection ungated.** `language_probability` is ignored; a
   one-word utterance gets a confident-looking language label in the marker
   (the exact failure Mark-LVIII documents: language flapping on "ok"/"hmm").
5. **No transcript-correction rule.** The prompt asks users to repeat garbled
   input but does not say a user's correction becomes authoritative for the
   interaction.
6. **Destructive voice commands unguarded.** No confirm-first rule for
   cancel/stop/archive/complete requested by voice.
7. **TTS reads raw text.** `truncateForSpeech` only cuts length. Markdown
   symbols, URLs, emoji, code spans and ids would be spoken literally
   ("H-T-T-P-S…"). Spec: never read markdown/URLs/code aloud.
8. **No confidence observability.** `voice_notes` / `device_voice` have no
   confidence column — nothing to audit after the fact.
9. **Hindi/Punjabi untested.** Existing fixtures are English + silence;
   auto-detect has never been validated against real Hindi/Punjabi audio in
   this repo's test suite.

## 3. Provider evaluation

Same model family across hosted options; the differentiators are price,
limits, privacy and whether a key/dependency is introduced.

| Provider | Accuracy / accents | Latency | Cost | Limits | Privacy | CF compat | Verdict |
|---|---|---|---|---|---|---|---|
| **Workers AI `whisper-large-v3-turbo`** (current) | Whisper large-v3 family; multilingual incl. `hi`/`pa`; accent weakness is whisper-generic → mitigated by confidence tiers, not by swapping | serverless; benchmarked below (short clips ~1–3 s class) | $0.000513/audio-min; 10k free neurons/day ≈ **214 min/day** | our caps 10 MB/15 min (device 5 MB/60 s) | **Cloudflare zero data retention**; no bytes stored | native binding, no key, no egress | **keep as default** |
| Groq `whisper-large-v3-turbo` | identical model; Groq publishes **WER 12%**, speed factor 216× | fastest hosted option | $0.04/hr; free tier rate-limited; **10 s minimum billing** | 25 MB free tier | external API retention policy | external fetch + API key | documented alternative; adapter possible later, not shipped (new key = new dependency) |
| Groq `whisper-large-v3` | **WER 10.3%** (best of the whisper pair), has translation | 189× RT | $0.111/hr | same | same | external | not needed — translation irrelevant, accuracy delta small |
| OpenAI `whisper-1` / `gpt-4o-transcribe` | strong | good | **paid only, no usable free tier** | — | external | external + paid dep | rejected (spec: no undocumented paid deps) |
| Deepgram / Azure / Google STT | Google strongest for Indian languages | very good | paid only | — | external | external + paid dep | rejected (same reason) |
| Local `faster-whisper` on the desktop | same whisper; int8 CPU, no accent advantage | model load 1.4 s + ~1 s/clip warm (Mark-LVIII measurements) | $0 | machine-bound | **fully local — best privacy** | desktop-only; needs Python + model download (new dependency) | deferred option; documented, not shipped |

**Decision:** keep Workers AI as the only live provider. The accuracy gap to
paid alternatives is smaller than the gap our *quality gating* currently has —
confidence tiers + VAD extract more real-world improvement than a model swap,
at $0 and zero new dependencies. `Transcriber` stays swappable so a Groq
adapter is a ~30-line addition if the free pool ever becomes the bottleneck.

## 4. Confidence tier design (pure, unit-tested)

New logic in `bot/src/voice.ts` (same module as the existing outcome rules):

```
meanLogprob  = duration-weighted mean of segment.avg_logprob
base         = clamp01((meanLogprob − (−1.2)) / 0.95)     // −1.2 → 0, −0.25 → 1
worstCompression = max(segment.compression_ratio)
speechRatio  = duration_after_vad / duration  (when both present)
if worstCompression ≥ 2.4      → base −= 0.20   // repetition/hallucination signal
if speechRatio < 0.35          → base −= 0.15   // mostly silence
tier: base ≥ 0.65 → high · ≥ 0.35 → medium · else low
no segments/metadata → medium (fail-open for usability; prompt rules still apply)
```

Rationale for the anchors: Groq's own docs call `avg_logprob ≈ −0.1` "very
high confidence" and `≤ −0.5` a possible issue; healthy `compression_ratio`
sits near 1.7 and the model's own hallucination filter defaults to 2.4.

**Enforcement (layered):**

| Tier | Effect |
|---|---|
| high / medium | full pipeline as today (heard-date confirmation still applies — it is confidence-independent) |
| **low** | **deterministic gate in the tool loop**: only read-only tools execute (`search_records, list_records, get_task, list_reminders, search_schedules, get_plan, project_detail, list_memory, fetch_url, fetch_rss, github_lookup`). Any write tool returns a blocked note instructing the model to ask the user to confirm the exact wording or re-record — **never retried silently**. The confirmation arrives as a normal (ungated) message, then the action executes. |
| metadata absent | treated as medium for the gate; marker carries no confidence label |

Destructive actions (cancel/stop/archive/complete) at **any** confidence get
a prompt hard rule: voice-requested destruction is confirmed first, restating
what will change. This mirrors the v4 heard-date rule — prompt-enforced, and
documented honestly as such; the low tier adds the deterministic backstop.

The marker becomes self-describing (it travels through history as text):

```
[voice message (hindi) (confidence: low) — automatic transcript, may contain errors]
```

`parseVoiceMarker()` recovers `{language, confidence}` for the gate; markers
written by v4 (no confidence segment) parse as `undefined` → no gate.

**Language gating** (Mark-LVIII pattern, constants shared): show the language
label in the marker only when `language_probability ≥ 0.65` **and** the text
is ≥ 12 characters; otherwise omit it. Whisper stays unpinned (correct for
Hinglish code-mixing); we only stop *displaying* guesses we cannot justify.

## 5. Preprocessing (conservative, benchmarked)

Changes to the whisper adapter input only — no audio is rewritten, decoded or
stored (that would be the non-conservative version):

- `vad_filter: true` — model-side VAD drops leading/trailing silence;
  kills the "Thank you." hallucination class on Telegram ogg (no energy gate
  possible there) and is reported back as `duration_after_vad` (a confidence
  signal).
- `condition_on_previous_text: false` — one bad segment must not steer the
  rest (same reasoning as Mark-LVIII).
- Everything else (beam size, thresholds) stays at model defaults until a
  measurement says otherwise.

**Benchmark method** (before/after numbers go in §8): `POST
/internal/voice-test` with the existing fixtures
(`orb_voice_silence.wav`, `orb_voice_benign.wav`, `orb_tts_fixture.wav`)
recording `text`, `language`, `ms`, plus the new confidence fields. Silence
must stop producing phantom text; benign speech must keep its transcript;
latency must stay in the same class.

## 6. Shared intent extractor + correction loop

- **One extractor, verified:** text, Telegram voice and device voice already
  converge on `handleMessage` → `TOOLS` → one LLM loop. Phase 3 adds no
  parallel NLU; the confidence gate lives *inside* that shared loop so voice
  and text can never diverge in tool access rules (text carries no marker →
  never gated).
- **Correction loop (current interaction only):** SYSTEM_PROMPT voice rules
  gain: *"If the user corrects what you misheard ('no, I said X'), their
  correction is authoritative for this conversation — redo the action with
  their exact words, never the original transcript."* Corrections live only
  in the conversation history (`messages`), like any other message. No
  training store, no transcript corpus, no provider-side retention beyond the
  single API call (zero data retention). Explicitly documented: we never
  learn from private audio or transcripts.

## 7. TTS polish (spoken output only — display text unchanged)

New pure `toSpeakable(text)` in `desktop/src/voice.ts`, applied at the single
choke point `VoiceSubsystem.speak()` so every spoken line (replies, task
results, errors) passes through:

1. Remove fenced code blocks and inline code spans (content dropped, not
   read).
2. Replace URLs with the word "link" (Telegram replies may carry them).
3. Strip markdown emphasis/heading/list characters (`* _ ~ \` # > |`).
4. Strip emoji and other pictographic symbols.
5. Collapse whitespace, then the existing sentence-boundary
   `truncateForSpeech` (250-char budget) runs after.

Engine behaviour stays as-is (Piper → SAPI, Devanagari → SAPI): it is
already conversational where a voice exists. **Known gap, unchanged:**
no Hindi/Punjabi TTS voice on this machine — Devanagari falls back to SAPI
which needs an installed Hindi language voice; Gurmukhi has no SAPI voice.
Listed as externally blocked, not silently claimed.

## 8. Benchmark results

Live `voice-test` runs against the deployed Worker, identical fixtures,
before (v4 params, Worker `8d4fae6`) vs after (VAD + no previous-text
conditioning, Worker `d54ad16c`):

| Fixture | Before (v4 params) | After (VAD + no-conditioning) |
|---|---|---|
| `orb_voice_silence.wav` (silence) | **`"Thank you."`** — phantom text, 2367 ms | **empty transcript → fail-closed rejection** (no LLM call), 876 ms; `language_probability 0.517` → marker label omitted |
| `orb_voice_benign.wav` (clean speech) | correct transcript, 2937 ms | correct transcript, **`confidence: high`**, avg_logprob −0.31, VAD 3.81/3.81 s, 3345 ms |
| `orb_tts_fixture.wav` (TTS speech) | correct transcript, 898 ms | correct transcript, **`confidence: high`**, avg_logprob −0.55, 1221 ms |

Findings:

- The silence hallucination class is **eliminated** — VAD zeroes the speech
  window, `transcriptionOutcome` fails closed, and the user gets the honest
  "I didn't hear anything" reply instead of a phantom answer.
- Correct transcripts are unchanged (no regression on the class that
  matters), latency stays in the same ~1–3 s class.
- Language gating live: silence (`p=0.517`) got no marker label; clean
  speech (`p=0.9995`) showed `(en)`.

Live E2E (deployed, not simulated):

- **Gate:** forged `[voice message (en) (confidence: low) …]` +
  "remind me to stretch in 20 minutes" → no reminder row, no write tool;
  model asked to confirm (prompt rule + deterministic gate). Plain-text
  confirmation → `orbit-rem-0909` created, `reminder_created` audited.
- **Real Telegram path:** voice note via webhook (`orbit-voice-0005`) →
  transcript `Hello Orbit, this is a voice pipeline test.`, `confidence:
  high` stored, marker `(confidence: high)` visible in message history,
  model replied normally.
- Note: a bot's own `sendAudio` does not loop back to its own webhook —
  the E2E uses a forged update carrying the real `file_id` so the Worker
  performs a genuine `getFile` + download + transcribe.

## 9. Storage & observability

- Migration `0015_voice_confidence.sql` (additive): `ALTER TABLE voice_notes
  ADD COLUMN confidence TEXT;` + same on `device_voice`. Written whenever a
  run reaches a terminal state; NULL when metadata was absent.
- `/internal/voice-test` returns `confidence`, `language_probability`,
  segment stats — the benchmark and future audits read it.
- No audio, no transcripts outside D1 conversation mirrors; no new tables
  beyond the two columns.

## 10. Test matrix (Phase 3 additions)

**Unit — bot (`voice.test.ts` additions):**
- `classifyConfidence`: clean speech → high; noisy + high compression → low;
  silence-dominated → low; no segments → medium; boundary values per tier.
- `voiceToolGate`: low blocks writes / allows reads; high, medium, missing →
  allow; blocked output tells the model not to retry.
- `parseVoiceMarker` ↔ `wrapTranscript` round-trip; v4-format marker (no
  confidence) parses as undefined; non-voice text → null.
- Language gating: probability < 0.65 or short text → label omitted.
- Whisper adapter: passes `vad_filter`/`condition_on_previous_text`, captures
  segments + `language_probability` into the result; fakes without metadata
  still work (existing 30 tests unchanged).

**Unit — desktop (`voice.test.ts` additions):**
- `toSpeakable`: URLs → "link", code/emoji/markdown stripped, whitespace
  collapsed; combined with `truncateForSpeech`; `speak()` sanitizes (queue
  entries never contain raw markdown/URLs).

**Live (after deploy):**
- `voice-test` before/after table (§8).
- Gate E2E without recording anything: send a text message carrying a
  forged `[voice message (en) (confidence: low) …]` marker + a write request
  → the write is blocked and the model asks for confirmation; reply "yes"
  (plain text) → executes. Proves the deterministic gate end to end.
- Real Telegram voice notes: English (existing fixture path), Hindi and
  Punjabi — **requires user-recorded notes**; if no speaker/instrumentation
  is available this is reported as pending, never as passed.
- Desktop PTT: one English utterance → spoken sanitized reply; silence press
  → energy gate message.

**Regression:** all existing suites stay green (550 bot + 116 desktop);
v4 security posture untouched (allowlist, webhook secret, approvals, audit,
retention — voice still cannot bypass approvals: the gate only *restricts*
further).

## 11. Implementation order

1. `voice.ts`: whisper params + confidence classification + marker
   parse/wrap + language gating (+ unit tests).
2. Migration `0015`; `index.ts`: store confidence, tool-loop gate,
   SYSTEM_PROMPT voice rules (confidence, correction, destructive-confirm),
   `/internal/voice-test` extras.
3. Desktop: `toSpeakable` + `speak()` choke point (+ tests).
4. Live: `voice-test` before/after benchmark; gate E2E; real voice notes.
5. Docs: this doc §8, `docs/voice.md` pointer, README, CHANGELOG; commit +
   tag `v5-phase3`.

## 12. Out of scope (honest list)

- Wake word (deferred by decision).
- Hindi/Punjabi TTS voices (no installed voice on the machine — external).
- Groq/local adapters (evaluated, not shipped; `Transcriber` ready).
- Training on transcripts or corrections (explicitly prohibited).
- Real-recognition accuracy scores for Hindi/Punjabi (needs user speech;
  reported pending until then).
