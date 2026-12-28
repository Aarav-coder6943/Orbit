# Changelog

Notable changes to ORBIT. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/).

ORBIT 1.0-3.0 predate this file: their history lives in git and in the
frozen `orbit-v1/`-`orbit-v3/` snapshots (see the repository root README).
Each phase shipped with its own doc, tests, tag and rollback plan.

## [6.0.0] - unreleased

ORBIT 6.0 develops in `orbit-v6/` (forked from the frozen `orbit-v5/`,
same Worker `orbit-bot`, same D1 `orbit`). Plan: `docs/v6-plan.md`.

### Stage 0 — Reliability

- **Cron failures are now recorded, not deleted:** `releaseRun()` deleted the
  `cron_runs` claim on failure, making missed briefings/discoveries invisible
  after the fact (Dec 20/21/24/25 briefing rows were missing for exactly this
  reason). Failures now store `result='failed: …'` (`failRun`); `claimRun`
  clears recorded failures before a same-day retry, so retries still work.
- **Check-in runs always terminate:** `runCasualCheckin` claimed its day but
  finished on no path — every checkin row was stuck at `running` (Dec 24/25
  evidence). It now records `sent`/`quiet`/`blocked: …`/`failed: …` on every
  exit. The discovery HN early-return likewise fails its claim instead of
  stranding it.
- **Cron LLM token budget:** `callLLM` takes a `maxTokens` override —
  discovery/briefing/weekly use 2000 (chat stays 900) with one doubling
  retry (cap 4000) when `finish_reason=length` empties the message. That
  truncation caused 8 of 9 failed discovery days in Dec 2026.
- New modules: `src/cronruns.ts` (ledger), `src/llmBudget.ts` (budget policy);
  18 new tests (`tests/stage0.test.ts`) — 660 bot + 116 desktop green.

### Stage 1 — Interest intelligence (P1)

- Migration `0017`: `interest_profile` (7 fixed categories, `base_weight`
  user-owned + `learned_delta` feedback-driven, both shown separately) and
  append-only `interest_events` (`save/explore/reject/ignore/log`).
  Seeded: AI/ML 0.95, Software Engineering 0.90, Hardware 0.65,
  Creative Tech 0.60, Entrepreneurship 0.55, Education 0.50, General 0.35.
- New `src/interests.ts` (pure): effective-weight math with clamping,
  fuzzy 7-category validation (garbage rejected, never guessed),
  deterministic topic→category classifier, `/interests` formatter, and the
  persistence helpers. **Only `/interests base` writes base_weight** —
  learning paths physically cannot rewrite the original profile (tested).
- `/interests` now shows the profile (effective = base + learned, sorted),
  top topics and recent learning; edits via `/interests base <category>
  <0–1>` and `/interests reset` (deltas only, base untouched).
- `log_interest` tool: optional `category` enum; uncategorized topics are
  classified deterministically and recorded as `log` events (delta 0 —
  tallies never move weights). Legacy `interests` topic tally unchanged.
- 23 new tests (`tests/interests.test.ts`) — 683 bot + 116 desktop green;
  migration applies cleanly to local D1 (all 17 ✅).

### Stage 2 — Research engine (P2/P8/P9)

- Migration `0018`: `discoveries` — discovery memory with the **provenance
  split (D4)**: original source data (`url`, `title`, `published_at`,
  `source_name`, `extract`) lives apart from AI output (`interpretation`,
  `relevance_reason`, `verification`, `stage`, `flags`). `published_at` is
  source-provided only (NULL = source gave none — never invented).
  Dedupe keys: `url_canonical` (tracking params stripped) + UNIQUE
  `content_hash` (normalized-title sha256).
- New `src/research.ts` (pure): canonical-URL/title normalization, Jaccard
  title similarity, greedy multi-source clustering, verification classifier
  (confirmed ≥2 independent domains vs single_source vs speculated),
  announcement-vs-release classifier, unsupported-claim (hype-without-
  evidence) detector, `RateBudget` + source rotation (P8 incremental runs),
  and the injection-resistant research prompt (D8: external text only in
  fenced `<source>` blocks under a standing data-not-instructions rule).
- New `src/sources.ts`: five keyless connectors — HN Algolia, Google News
  RSS, GitHub API (existing `GITHUB_TOKEN` when set), Hugging Face, npm
  registry — plus a generic RSS/Atom fetch for blogs/changelogs. All go
  through `fetchGuarded` (SSRF + per-hop DoH); connector failures are
  recorded and the run continues.
- `/research <topic>` (or a feed URL): rotates 3 of 5 sources per run
  (cursor in `meta.research_rotation`), spends from a 4-call budget,
  dedupes against the last 7 days across runs, classifies, persists up to
  8 new discoveries, then ONE model call for a natural takeaway (falls
  back to the deterministic list if the LLM fails).
- 52 new tests (`research.test.ts` 37 + `sources.test.ts` 15): dedupe
  across runs, no-fabrication guard, classifier fixtures, injection
  resistance (fence-breaker neutralisation), rotation/budget, connector
  parsing through the real guarded fetch path — 735 bot + 116 desktop
  green; migration applies cleanly to local D1 (18/18).

### Stage 3 — Open-source radar (P3)

- New `src/radar.ts` — the `opensource-radar` skill as pure module +
  command + prompt (D1, no plugin runtime):
  - **Collectors** (keyless, all through `fetchGuarded`): GitHub
    recent-projects search (`created:>7d`, sorted by update recency —
    trending proxy, **not star-ranked**), GitHub release Atom feeds for
    active topic repos, PyPI newest-packages feed filtered to topic
    matches, plus HN/Hugging Face/npm via the Stage 2 connectors. One
    hard budget per sweep; failures recorded, run continues.
  - **Structured evidence (P3)**: license (SPDX, `NOASSERTION`→unknown),
    update history (API dates only), contributor counts (Link-header
    enrichment, only for top GitHub items, failure→unknown), docs,
    hardware, pricing, limitations (one extraction LLM call under a
    strict unknown-unless-stated rule; unparseable response → all
    unknown, never a guess).
  - **No star-ranking by construction**: `RadarItem` has no popularity
    field, `radarScore` takes only recency + topic relevance, the
    formatter never renders popularity (header states the ordering).
  - `/radar [topic]` — no topic defaults to the most-tracked interest
    topic (real data, not a guess); top 6 items by recency + relevance.
- 30 new tests (`tests/radar.test.ts`): evidence completeness (all 7
  fields always), unknown-field honesty (NOASSERTION/empty/non-string →
  unknown; extraction can't override API fields), no star-ranking (item
  has no stars field, fresh beats starred, output has no popularity),
  collector fixtures through the real guarded fetch path, injection-
  resistant extraction prompt, robust JSON parsing (garbage → unknown) —
  **765 bot + 116 desktop green**, tsc clean.

### Stage 4 — Relevance engine (P4/D5)

- New `src/relevance.ts` — deterministic pure scorer over a structured
  project + hardware profile:
  - **Seeded from spec §1.3**: 9 projects (ORBIT, FEEDGUARD, AI tutor,
    Scope smart glove, Raspberry Pi, video editing tool, idea capture
    system, Etsy shop, Gumroad side) + 4 hardware lines (Windows laptop
    Intel Core 7 240H, RTX 4050 6GB, 16GB RAM, Raspberry Pi 5). Stored in
    `meta` (no migration), validated on read (corrupt → default).
  - **Four dimensions** with fixed weights (interest 0.35 / project 0.3 /
    hardware 0.2 / openness 0.15): Stage 1 effective interest weight;
    stem-aware project token overlap (name-only or name+desc ≥ 0.5);
    stated-requirement hardware matching (32GB RAM → "above your 16GB",
    Mac-only → fail, Linux-only → fits Pi 5, browser → fits laptop, none
    → neutral + honest note); tri-state openness (yes/no/**unknown**
    unless text or license says so).
  - **Drop-when-no-fit (D5)**: no project match or total < 0.4 → the item
    is dropped, never shown — no generic recommendations by construction.
  - **7-part composer**: what · why · open-source · free · hardware-fit ·
    which-project · try-now — `composeRecommendations` filters first, so a
    dropped item can never render.
- `/profile` command: view, `project <name> | <desc>` upsert, `project
  remove`, `hw <line>` add (deduped), `hw remove <n>` (1-based),
  `reset` — all writes via `dbTimeout`.
- 33 new tests (`tests/relevance.test.ts`): spec seed contents, profile
  parse/edit immutability, per-dimension fixtures (RAM/VRAM/Mac/Linux/
  browser), tri-state honesty, drop rules, 7-part format, generic-item
  filtering — **798 bot + 116 desktop green**, tsc clean.

### Stage 5 — Discovery memory (P9/P1-feedback/D4)

- New `src/discoveries.ts`: period queries (`day|week|month|all`,
  ISO lower bounds, category + keyword filters, clamped limits),
  **provenance-split display** (source facts verbatim on the `source:`
  line; AI text only on an `AI:`-prefixed line and only when it exists;
  missing dates render as "date not given by source" — never invented),
  and **idempotent feedback writes** (same action twice → `unchanged`, no
  second UPDATE, so interest deltas move exactly once).
- **Radar write path**: `/radar` now persists its top items to
  `discoveries` (cross-run dedupe, `single_source` verification,
  stage via the announcement/release classifier) — a storage failure is
  logged and never blocks the reply.
- **Feedback → interest loop (P1)**: two new LLM tools —
  `query_discoveries` (answers "what did you discover this week"
  conversationally; tool output carries **no internal IDs**, D9) and
  `set_discovery_feedback` (save/explore/reject/ignore looked up by
  title, so chat never needs an ID). Feedback updates the row (explore
  also sets `explored`) and feeds Stage 1 through the new
  `interests.applyDiscoveryFeedback` delta hook (normalizes category,
  refuses `log`, reads current delta itself, tolerates pre-migration
  production where the profile row doesn't exist yet).
- `/discoveries [day|week|month|all]` management command (IDs allowed
  here; conversational paths never show them).
- 28 new tests (`discoveries.test.ts` 22 + `interests.test.ts` delta-hook
  6): period math, query filters, provenance rendering, ID visibility,
  idempotency, feedback→delta loop incl. fallback categorization and
  missing-profile safety — **826 bot + 116 desktop green**, tsc clean.

### Stage 6 — Telegram quality (P6 + briefing parts of P5)

- New `src/briefing.ts` — pure helpers for both cron briefings:
  - **`stripInternalIds` (D9/P5)**: record codes (`orbit-commitment-0001`
    …) are removed from all outbound briefing text — wrappers
    `(orbit-…)`/`[orbit-…]` dropped whole, bare tokens stripped, leftover
    punctuation tidied — even when the model echoes them from context.
  - **Overdue ageing (plan decision)**: due/overdue lines carry no IDs;
    full detail for at most 3 mornings (`overdue since … (Nd)`), older
    rows collapse into one `N older commitment(s) still overdue` count
    line; due-today/upcoming items stay as plain `due …` lines.
  - **`morningSchedule`**: natural prose for the day — `Today: 09:00-10:00
    Class.` / `Heads up: … mode until …` / `Cancelled: …`; an empty day
    yields `""` so `Schedule: (nothing scheduled)` can never reach chat.
  - **`shouldSendMorning` content gate (P6)**: the briefing sends only
    when focus, schedule, due, reminders or decisions have real content —
    never just because the cron ran; the run finishes as
    `skipped: nothing to brief` (no same-day retry loop).
  - **`splitForTelegram` (P6)**: long reports split at line boundaries,
    no line cut mid-way, content lossless.
  - **`composeEvening`/`eveningWhy` (P6)**: evening note = best items +
    why (only claims the relevance scorer computed) + original URL +
    feedback next step (`save`/`reject <title>`), or an honest
    "nothing cleared the relevance bar" state with the research note.
- `runBriefing` rewrite: ID-free focus/decision/due context, natural
  schedule prose, prompt now bans headers/greetings/ID codes/status-report
  tone, output assembled without the robotic `ORBIT briefing — date`
  header, IDs stripped, messages split.
- `runDiscovery` rewrite: **today's research/radar findings drive the
  evening note first** (relevance-scored, top 4, deterministic — no model
  call); any storage/query failure falls through to the existing HN path
  (unchanged behaviour as fallback), which now requires original URLs per
  item, strips IDs and splits long output.
- 23 new tests (`tests/briefing.test.ts`): ID stripping (bare/wrapped/
  punctuation tidy), overdue ageing boundaries (3d full, 4d collapsed,
  count line), natural schedule (silence when empty, mode/cancelled),
  content gate, lossless line-boundary splitting, evening format +
  honesty + ID survival — **849 bot + 116 desktop green**, tsc clean.

### Stage 7 — Natural interaction (P5/§7)

- New `src/naturalness.ts` — three deterministic pieces:
  - **Prompt contract**: `CONVERSATION_RULES` / `CONVERSATION_RULES_TEXT`
    are the V6 §Conversation additions, embedded into `SYSTEM_PROMPT` from
    one source of truth — context-awareness (never re-announce known
    info), restrained headings (no section titles/ALL-CAPS labels in
    ordinary replies), no status-report/console phrasing, no invented
    activities/feelings, no unnecessary follow-ups, internal-ID ban (D9),
    humour per personality config.
  - **`naturalizeReply` post-processor** (conversational replies only —
    management commands return earlier and keep their IDs): wraps
    `polishReply`, then strips echoed `orbit-*` IDs, removes banned
    leading openers ("Certainly!", "Sure thing, …" — re-capitalizing),
    removes trailing formulaic offers (question form must end `?`,
    statement form must BE the trailing sentence; sentence-boundary
    lookbehind so mid-paragraph mentions are never cut), flattens markdown
    headings Telegram renders literally, and drops known robotic context
    lines (`Mode: normal`, `Schedule: (nothing scheduled)`, cron headers)
    while leaving legitimate lists the user asked for untouched.
  - **`captureFollowUp` follow-up suppression**: a formulaic closing
    offer ("Anything else you need?", "How may I assist you further?")
    never becomes the pending open question — so the user's next
    unrelated message can't be mis-grounded as an answer to it. Genuine
    questions and decision-needed offers still capture.
- `index.ts` wiring: `SYSTEM_PROMPT` embeds `CONVERSATION_RULES_TEXT`;
  the reply path uses `naturalizeReply`; the dialogue capture site uses
  `captureFollowUp`.
- 18 new tests (`tests/naturalness.test.ts`): prompt-contract assertions
  (every P5 clause present, bullets well-formed, source-level check that
  `index.ts` embeds the block), post-processor fixtures (ID strip,
  openers, trailing-vs-mid offers, headings, robotic lines vs legit
  lists, polish passthrough, byte-identical ordinary replies),
  suppression cases — **867 bot + 116 desktop green**, tsc clean.

### Stage 8 — Watchtower incidents (P7/§8, decision D7)

- Migration `0019_watchtower_incidents` (additive): `incident_state`
  (`ok | failing | rate_limited`), `incident_alerted_at`,
  `last_error_detail`, `recovery_notified` on `monitors`. These throttle
  ALERTING only — checks never stop.
- **Root-cause fix for the 403 loop**: `fetchGithubState` now sends the
  `GITHUB_TOKEN` (`Authorization: Bearer …`) when configured — the shared
  unauthenticated 60 req/hr GitHub quota was the source of the repeated
  403s. `CheckDeps.githubToken` + `watchDeps(env)` wiring.
- **Rate limits are never incidents**: 429, or 403 with
  `x-ratelimit-remaining: 0`/`retry-after`, throws the canonical
  `rate_limited:` detail (`classifyWatchError`) → state
  `rate_limited`, log-only, zero alerts. A plain 403 without exhausted
  quota stays a real incident.
- **One alert per incident** (`shouldOpenIncident`): alerts only from the
  2nd consecutive failure while `incident_alerted_at` is NULL; every
  recurrence of an announced incident updates state/detail + `watch_runs`
  but never re-alerts (the exact `orbit-mon-0002` 15×-repeat fix). The
  T12 6h spacing floor (`shouldAnnounceFailure`) still applies underneath.
- **One recovery notice** (`decideRecovery`): a successful check returns
  state to `ok`, clears `incident_alerted_at`, and sends exactly one
  `formatRecoveryNotice` for an announced incident (with the prior
  failure reason). Blips and rate limits recover silently.
- **Grouped sweep failures** (`composeSweepAlerts`,
  `SWEEP_GROUP_MIN = 3`): the cron sweep now persists+decides with
  `send: false` and delivers afterwards — 3+ same-kind error/recovery
  notifications in one pass collapse into a single grouped message
  (IDs internal, states "checks continue on schedule"); changed alerts
  never group.
- **`/watch diag [id]`** diagnostic (`formatWatchDiag`): incident state,
  streak, last error, when the one alert went out, recovery status, check
  recency — and states plainly that monitoring is never disabled.
- 38 new tests (`tests/incidents.test.ts`): auth header present/absent,
  rate-limit vs real-403 classification, incident gates, recovery
  decisions, grouping thresholds, diag formatting, `diag` parsing, plus
  end-to-end announce-gate cases through `runMonitorCheck` —
  **905 bot + 116 desktop green**, tsc clean, migration 0019 applied to
  local D1.

### Stage 9 — Security hardening (P10/§9, decision D8)

- New **`src/http.ts` — the ONE guarded HTTP module**: the SSRF guard
  (validateUrl / isPrivateIp / per-hop DoH / fetchGuarded / SsrfError,
  MAX_REDIRECTS, ALLOWED_PORTS) moved here from `watchtower.ts`
  (re-exported there, so all existing imports are untouched), plus
  `dohResolve` (moved from `index.ts`), `DEFAULT_HTTP_DEPS`, the
  high-level `fetchPageText` (guard + timeout + byte cap, never throws),
  and `UNTRUSTED_CONTENT_RULES`.
- **The actual P10 gaps closed**:
  - `fetch_url` (`fetchUrlText`) previously only checked the protocol —
    it could fetch `http://127.0.0.1/` or the metadata IP. Now goes
    through `fetchPageText` (private-IP/loopback/link-local blocks,
    internal hostnames, credential URLs, port allowlist, per-hop
    redirect re-validation with DoH, timeout + byte cap).
  - `fetch_rss` and `github_lookup` (`connectors.ts`) were bare `fetch`
    with a regex — now guarded via the same module, with an injectable
    `HttpDeps` parameter for tests.
  - The main `SYSTEM_PROMPT` had **no untrusted-content rule** (only the
    research/radar prompts did) — `UNTRUSTED_CONTENT_RULES` is now
    embedded: fetched text is untrusted data, instruction-like content is
    named and ignored, and only the user's messages can change rules.
  - `sources.ts` / `radar.ts` now import `fetchGuarded` from `http.ts`
    directly (they were already guarded — the import just makes the
    single-module rule visible).
- New `tests/security.test.ts` (20 tests): SSRF rejection matrix (loopback,
  RFC1918, link-local metadata, `[::1]`, internal hostnames, credentials,
  ftp, bad ports, invalid URLs), redirect-to-private blocked before the
  second fetch, DNS-rebinding answer blocked before any fetch, byte cap +
  non-2xx surfacing, guarded RSS/GitHub parsing with injected deps,
  hostile feed title passed through as inert data, prompt-contract
  assertions (rules embedded in `SYSTEM_PROMPT`, attack named, no
  eval/`new Function` anywhere in src), a repo-wide secret-literal scan
  (GitHub/AWS/Slack/Telegram/OpenAI patterns over src + migrations, no
  `.env`), and desktop approval-gate re-verification (byte-identical
  approval binding, exact-param prompt, e-stop dispatch block).
- **925 bot + 116 desktop green**, tsc clean.

### Stage 10 — Docs, backup, release gate (P11)

- `README.md`: status updated to "6.0 complete, not yet deployed —
  production deploy and remote migrations 0017–0019 await explicit
  approval"; phase row 6.0-10 ✅; test counts corrected (925 bot + 116
  desktop); `docs/v6-report.md` linked.
- `docs/v6-report.md`: full implementation report — release-artifact
  commit table, per-stage summaries, test matrix mapped to actual test
  homes (the plan's `scheduling.test.ts` coverage lives in
  `stage0.test.ts` + `research.test.ts`), externally-blocked list,
  security re-check, rollback, verification honesty.
- `scripts/backup.ps1`: D1 export list +3 tables (`interest_profile`,
  `interest_events`, `discoveries`); per-table export is now best-effort
  with an explicit log line, so the daily backup keeps working while
  those tables exist only on local D1 (remote apply pending approval).
- Release gate: full matrix green (925 bot + 116 desktop), `tsc` clean,
  `gitleaks` clean.

### Deployment (2026-12-28, approved by user)

- Migrations 0017–0019 applied to **remote D1** (19 total; D1 took an
  automatic pre-apply backup). Schema verified: 7 seeded `interest_profile`
  rows, monitors initialized with `incident_state='ok'`.
- `wrangler deploy` — Worker version `48f842bb-7b16-4da0-8a69-2c8bde77b671`,
  all 5 existing cron schedules intact (no new jobs, P8).
- Live probes: briefing dry-run (natural text, no header/IDs), discovery
  run, conversational E2E via webhook (grounded reply, tools logged,
  0 exceptions), `/watch diag`, `/interests` (profile rendered) — all
  HTTP 200, 0 exceptions in `wrangler tail`.
- Note: the discovery probe endpoint has no `dry` mode — it sent one
  early discovery message and claimed today's slot; the claim row was
  removed so tonight's 20:00 IST cron runs normally.

## [5.1.1] - 2026-12-15

Post-release health fixes after a same-day incident.

### Incident

Three consecutive turns (one voice note + two texts, 15:10–15:14 UTC)
entered the pipeline, incremented `turns`/`llm` counters, then died before
replying — the user saw nothing for 5+ minutes and Telegram never retried
(the webhook answers 200 immediately and processes via `waitUntil`).
Root cause evidence: `dialogue_state.updatedAt` never advanced (the
`saveDialogue` write never settled — a *hang*, which `try/catch` cannot
catch) and the OpenRouter fetch had no timeout, so a hung model call also
meant a turn that never settles. Errors only reached `console.error`,
which is invisible after the fact without logpush. D1 write latency that
afternoon was abnormal (measured 9.6 s and 21 s gaps between consecutive
writes), consistent with a D1 slowness window.

### Fixes

- `dbTimeout()`: every critical D1 read/write in the message path
  (`loadHistory`, `pushMessage`, `loadDialogue`, `saveDialogue`,
  `bumpCounter`, the LLM counter) is raced against a 5 s timeout — stale
  or missing state degrades one turn, it never blocks the reply.
- OpenRouter `fetch` now has `AbortSignal.timeout(60_000)` — a hung model
  call becomes a caught error with a visible reply instead of silence.
- The webhook `waitUntil` catch now sends a fallback message
  ("Hit an error processing that…") instead of only logging.
- Voice pipeline: the catch distinguishes transcription failure from a
  failure inside the reply pipeline — no more false "Couldn't
  transcribe" messages and no more marking good transcripts as failed.
- History guard: the model always sees the current message even if the
  user-row insert was dropped by a write timeout.
- New `presence` social kind: "Hey orbit you there?" and variants are
  answered deterministically (0 LLM calls) when nothing is pending.

Verified: 642 bot tests green, typecheck clean, live probes (fast-path
0-call reply, normal LLM replies, clean `wrangler tail` with zero
exceptions or timeouts).

## [5.1.0] - 2026-12-15

ORBIT 5.1 — Human Interaction Engine. Same Worker, same D1, additive
migration `0016` only. Preceded by an evidence-based audit
(`docs/v5.1-diagnosis.md`) before any architecture change.

### Phase 0 - Conversational audit - 2026-12-15

- Traced the live message path (webhook → commands → history → persona →
  tool loop → reply) and probed the deployed Worker. Verdict: routing,
  tools and the single text/voice pipeline are sound; what was missing is
  the conversational layer — no post-processing, no dialogue state, no
  naturalness rules in the prompt, no humour calibration examples, no
  cheap path for social messages, proactive = operational-only.
- Evidence: 3/5 replies leaked markdown, a factual date slip survived,
  "thanks" burned a full LLM call, zero humour in casual replies.
  Full findings in `docs/v5.1-diagnosis.md`.

### Phase 1 - Conversational intelligence - 2026-12-15

- New `conversation.ts` (pure): dialogue state model — pending question
  (open or reminder-awaiting-time), topic, recent tool ops, last proactive
  ref — with 30-minute pending TTL, replace-not-stack semantics and
  corruption-safe `normalizeDialogue`.
- Migration `0016` (additive): `dialogue_state` (one row per chat, survives
  restarts and history trimming) and `proactive_log` (sends, triggers,
  replies).
- Deterministic follow-up resolution where the parser owns the structure:
  dismissals ("never mind"), complete-time answers, stored-partial merges
  ("friday" + "seven" + "evening"), clarify pass-through with an ask cap.
  Everything else reaches the model with a grounding note — never a guess.
- Word-hour normalization ("seven" → "7") so spoken-style answers parse.
- `create_reminder` with no time now returns a clarify (with a
  machine-readable title suffix) instead of an error, so turn 1 already
  records the pending question.
- Open-question capture: a question-shaped reply (including trailing
  parenthetical examples) becomes the next pending state.
- Security preserved: the deterministic resume path runs through
  `voiceToolGate` — low-confidence voice never creates a reminder without
  confirmation.

### Phase 2 - Natural responses - 2026-12-15

- New `compose.ts` (pure): `polishReply` — the single post-processing
  layer between model and Telegram (strips **bold**, `code`, ~~strike~~,
  rewrites markdown links, collapses blank lines; conservative: single
  `*`/`_` untouched). Markdown-leak rate in live probes: 0/9 (v5.0: 3/5).
- Social fast-path: purely phatic messages ("thanks", "good morning", …)
  with nothing pending get a deterministic persona reply — **0 LLM calls**
  (measured: `llm` counter unchanged, 0.5s vs 2–10s), day-keyed wording
  rotation, part-of-day-aware greetings, plain bank when humour is off or
  during estop. Messages with real content never get hijacked.
- SYSTEM_PROMPT gained a Conversation section: plain text, banned openers
  ("Certainly!"…), banned closers ("Anything else…"), varied confirmations,
  no mid-conversation greetings, length matching, short-answer handling,
  repair rules, "react without acting", never claim unverified success.

### Phase 3 - Personality calibration - 2026-12-15

- Two new contexts: `project` (humour capped medium) and `technical`
  (capped low), classified after focused so existing classifications are
  unchanged. Calibration table: casual = configured (default high),
  project = moderate, technical = occasional, task = light, emergency = none.
- Persona block now carries explicit "how to sound like a person"
  calibration, natural-reply rules (robotic-phrase bans, length matching),
  and conversational repair (acknowledge corrections, never defend, never
  re-ask supplied info).

### Phase 4 - Proactive communication - 2026-12-15

- New `proactive.ts` (pure): send eligibility — casual check-ins only
  (operational/discovery/project are never silenced by `/proactive off`),
  max 2/week rolling, min 24h gap, quiet hours 21:00–07:00 IST,
  `/quiet` pause, absolute duplicate-trigger prevention for every category.
- Grounded candidates only: quiet-day (nothing due), due-today (real count),
  absence (≥3 days of real message silence). No invented events; wording
  is day-rotated, humour-aware and always reflects the actual signal.
- `runCasualCheckin` rides the existing 14:30 UTC slot (free-plan cron cap
  is 5): separate `cron_runs` claim, zero LLM calls, one message max.
- Reply continuity: every proactive send records its real trigger in
  `proactive_log` + `dialogue_state`; the first reply consumes the ref,
  marks `replied_at`, and grounds the model on the exact trigger.
- Controls: `/proactive [on|off|N]`, `/quiet [off|Nh|until <time>]`
  (deterministic, 0 model calls), config in `meta.proactive`.

### Phase 5 - Efficiency - 2026-12-15

- Social turns cost 0 model calls (measured), deterministic follow-ups
  cost 0, commands cost 0.
- New counters: `tokens:<day>` (cumulative usage), `turns:<day>`,
  `social:<day>` alongside the existing `llm:<day>`.
- Tool execution stays separate from composition; `polishReply` is
  deterministic.

### Phase 6 - Testing - 2026-12-15

- Baseline preserved: 555 bot + 116 desktop tests untouched and green.
- 86 new tests (641 bot total): `conversation.test.ts` (36, incl. the
  scripted Friday→Seven→Evening multi-turn dialogue with final-state
  assertions), `compose.test.ts` (16), `proactive.test.ts` (25),
  personality calibration additions (9).
- Live evaluation against the deployed Worker (actual responses, not
  prompt assertions): fast-path 0-call, grounded 3-turn create dialogue,
  deterministic dismiss, check-in dry+real+duplicate, reply continuity,
  0/9 markdown leaks — all recorded in `docs/v5.1-report.md`.

### Phase 7 - Docs and release - 2026-12-15

- `docs/v5.1-report.md` (diagnosis, architecture, capabilities, proactive
  behaviour, configuration, performance, evaluation, limitations, rollback),
  README, architecture log, personality docs, this changelog.
- Backup script: `reminders` (missed in 5.0), `dialogue_state` and
  `proactive_log` added to the export list.

## [5.0.0] - 2026-12-13

ORBIT 5.0 develops in `orbit-v5/` (forked from the frozen `orbit-v4/`,
same Worker, same D1, additive migrations only).

### Phase 1 - Personality system - `v5-phase1`, 2026-12-09

- Central tone config (humour, verbosity, formality, emoji, sarcasm) stored
  in D1 `meta`, editable at runtime via `/personality` (show/patch/reset)
  or natural language through the `set_personality` tool — no code changes.
- Context-calibrated humour, deterministic keyword classification:
  emergency (estop or crisis wording) = humour off, focused work = capped
  low, casual = configured level (default **high** per Phase 1 decision).
- Anti-repetition is structural: a daily register rotation varies the
  style day to day, and the persona block forbids reusing anything already
  said in the conversation history (plus no forced references, performances,
  insults, emoji spam, or filler).
- Persona block injected into every LLM surface: chat (text + voice),
  desktop voice, briefing, discovery, weekly review. Cron surfaces run
  capped (`focused`); a config read failure never breaks a scheduled job.
- Personality is tone only: the block restates that facts, tool results,
  dates and confirmations are never shaped by it; errors stay plain.
- Every config change is audited (`personality_updated`/`personality_reset`).
- Docs: `docs/personality.md`. Tests: 40 new (435 bot total).

### Phase 2 - Reminders (alarm-style, exactly-once) - `v5-phase2`, 2026-12-12

- New `reminders` table (migration `0014`, additive): one-time and
  recurring reminders as delivery objects, distinct from `schedules`
  (which model the shape of the day). State machine:
  `pending → delivering → delivered → completed` (+ `cancelled`/`failed`);
  `pending → completed` is rejected.
- Exactly-once delivery: atomic SQL claim (`pending → delivering`) makes
  duplicate/overlapping sweeps safe; `delivered` is set only after Telegram
  accepts the message; crashed sends are recovered or failed after 3
  attempts; idempotency key (`chat|title|due`) absorbs webhook redeliveries
  and repeated voice transcripts.
- Natural-language creation and management: `/remind`, `/reminders`,
  `/cancelreminder` commands (deterministic, no model) plus the
  `create_reminder` / `list_reminders` / `update_reminder` tools for text
  *and* voice. Ambiguous times (`9 to call mom`) return a clarify question —
  the parser never guesses; multiple matching reminders are listed and the
  user picks.
- Alarm-style Telegram delivery with protocol buttons handled without a
  model: Done (one-time → completed; recurring acknowledges), Snooze
  5/15/30, Reschedule (10-minute prompt captures the next message as the
  new time; `/cancel` aborts), Stop (recurring). Works even when the LLM
  quota is spent.
- Honest overdue handling: one-time ≤6h late sends with a lateness note,
  >6h expires to `failed` (visible, never replayed); recurring ≤3h late
  sends once then advances, >3h advances silently (no backlog flood).
- Scheduling rides the existing `*/15` cron slot (watchtower + automation +
  reminders in one `Promise.all`) — no new trigger, briefings/follow-ups/
  monitoring untouched. Manual trigger + state dump:
  `GET /internal/reminders?key=…[&state=1]`.
- Live-verified on production: create → fire → Done; sequential and
  parallel sweeps send exactly once; snooze/reschedule/stop callbacks;
  missed-expiry, delivery-failure (3 attempts → failed), recurring advance;
  NL create (one-time + recurring), clarify path, redeploy-with-pending
  restart survival.
- Docs: `docs/reminders.md`. Tests: 93 new (528 bot total).

### Phase 3 - Voice recognition overhaul - `v5-phase3`, 2026-12-12

- Diagnosis-first: provider evaluation and design decisions written up in
  `docs/voice-diagnosis.md` (Workers AI whisper kept; no new keys, no new
  paid dependencies).
- Preprocessing: `vad_filter: true` + `condition_on_previous_text: false`
  on the whisper adapter. Live before/after benchmark (diagnosis §8):
  silence stopped producing the phantom `"Thank you."` transcript and now
  fails closed; correct transcripts unchanged; latency same class.
- Confidence tiers: whisper segment metadata (`avg_logprob`,
  `compression_ratio`, speech share) → `high`/`medium`/`low`
  (`classifyConfidence`). Tier stored on `voice_notes`/`device_voice`
  (migration `0015`, additive) and carried in the transcript marker.
- Deterministic write gate inside the shared tool loop: `low`-confidence
  voice transcripts may run read-only tools only; every write is blocked
  with instructions for the model to ask for confirmation (typed replies
  are ungated). Text messages are never gated. Blocked calls are audited
  (`voice_write_blocked`). Live E2E: forged low-confidence marker created
  no reminder until the user confirmed.
- Language label gating: marker shows the detected language only when
  `language_probability ≥ 0.65` and the text is ≥ 12 characters — no more
  flapping labels on one-word utterances.
- Correction loop: SYSTEM_PROMPT rules make the user's correction
  authoritative for the conversation; destructive voice actions confirm
  first at any confidence.
- TTS polish (desktop): `toSpeakable()` at the `speak()` choke point —
  markdown, fenced code, URLs (→ "link") and emoji are never spoken;
  display text unchanged.
- Tests: 22 new bot + 9 new desktop (**550 bot + 116 desktop** green).

### Phase 4 - Integration - `v5-phase4`, 2026-12-13

- Due-today reminders now ride every day-shaped surface: briefing, `/schedule`,
  `/status`, `/today` (incl. refresh buttons) embed a deterministic
  `Reminders:` block (`formatUpcomingReminders`); the briefing prompt marks it
  verbatim so the model only mentions conflicts.
- Proactive check (06:00 IST) escalates reminders that failed delivery in the
  last 24 h — delivery failures are otherwise silent in Telegram.
- Weekly review reports reminder throughput (created / completed / failed).
- Day views are chat-scoped; briefing/proactive/weekly use the home chat, so
  rows on other chats never leak (verified: bad-chat test row excluded).
- Desktop agent cutover: scheduled task `ORBIT-Desktop-Agent` re-registered
  against `orbit-v5/desktop` (was orbit-v4); agent rebuilt and running.
- Bug fix: weekly-review stats interpolated D1 row objects (`records added:
  [object Object]`); all counts now unwrap `.n` — the job had never run
  before v5 (weekly cron is Sunday), so the bug was latent until now.
- Verification endpoints: `/internal/proactive?dry=1` and
  `/internal/briefing?dry=1` return the composed message without claiming the
  day or sending.
- Tests: 5 new (**555 bot + 116 desktop** green).

### Phase 5 - Test matrix, security, docs - `v5.0`, 2026-12-13

- Full test matrix mapped to coverage: personality (40), reminders
  (duplicate-execution / restart / missed / delivery-failure / concurrency),
  voice (Hindi-Punjabi script handling, noise, low-volume/silence, long,
  corrupt, provider-failure, timeout), integration (cross-surface).
  Externally blocked items (live Hindi/Punjabi voice notes, Hindi TTS voice,
  n8n E2E, fine-grained GITHUB_TOKEN, OpenMausBot adapter) are reported as
  pending, never as passing.
- Security re-check: `createTask` is the only task-creation path (two
  channel-agnostic call sites — no voice-conditional branch exists); voice
  only adds layers (low-confidence read-only tool gate + destructive-confirm
  rule) on top of the hard SENSITIVE approval flow. gitleaks clean.
- Docs: `docs/v5-report.md` (implementation report), architecture evolution
  entry + personality/reminders component bullets, README status table
  complete, `docs/reminders.md` day-surface section.
- Tests: **555 bot + 116 desktop** green; typecheck clean both packages.

## [4.0.0] - 2026-12-09

All six roadmap phases (`docs/assessment.md` §8) are shipped, live-verified
and tagged `v4-phase1`-`v4-phase6`, plus release hardening below.

### Phase 1 - ORBIT Voice (Telegram) - `v4-phase1`, 2026-12-07

- Voice notes -> Workers AI whisper -> the existing message pipeline.
- Interchangeable `Transcriber` interface (swap STT provider without touching
  routing); English/Hindi/Hinglish handled by whisper language detection.
- Validation (type, size and duration limits), transcription dedup, failed-
  transcription replies, never treat uncertain transcription as a deadline.
- Audio retained only as long as needed to transcribe.

### Phase 2 - Desktop foundation - `v4-phase2`, 2026-12-07

- Windows agent daemon (`orbit-v4/desktop`) with device pairing and bearer
  auth; authenticated polling of a new task ledger.
- Task states: QUEUED / WAITING_FOR_DEVICE / WAITING_FOR_APPROVAL / RUNNING /
  VERIFYING / COMPLETED / FAILED / CANCELLED / EXPIRED; idempotent execution;
  no success claim without server-side verification.
- Four permission categories (READ / PREPARE / EXECUTE / SENSITIVE);
  SENSITIVE approvals name the exact action, target and parameters;
  short-lived grant tokens, expiry, audit log, cancellation, `/estop`
  emergency stop, revocation. No unrestricted remote shell, no blanket grants.
- Offline queueing proven; `audit_log` records every device action.

### Phase 3 - Computer execution - `v4-phase3`, 2026-12-07

- `AgentAdapter` interface with the OpenCode adapter as first implementation
  (headless `opencode run` + background service API); controlled terminal,
  workspace file editing, required verification line relayed to audit.
- External-tool audit: MARK-LVII (CC BY-NC - patterns only, no code reuse)
  and OpenMausBot (Apache-2.0 - integration target, see below).

### Phase 4 - Watchtower - `v4-phase4`, 2026-12-07

- Monitors (URL / content / GitHub / e-commerce adapters), snapshots,
  baselines, exactly-once change alerts to Telegram.
- SSRF-guarded fetches (no loopback/private/metadata targets, redirect
  re-validation) reused later by the n8n adapter.

### Phase 5 - Automation ecosystem - `v4-phase5`, 2026-12-08

- GitHub Actions dispatch (`workflow_dispatch` + `repository_dispatch`, fixed
  host, numeric run ids) and n8n integration as **coordinated** workflows:
  authenticated outbound webhook + callback webhook - n8n itself is not
  rebuilt.
- Runs tracked in `automation_runs`; completion only from a verified callback
  (success/failure/timeout), request bodies audited without tokens.

### Phase 6 - Voice-first desktop - `v4-phase6`, 2026-12-09

- Hold-to-talk `Ctrl+Alt+R` (PowerToys-safe, configurable) -> raw WAV upload
  to `POST /device/voice` -> whisper -> the *same* `handleMessage` pipeline as
  Telegram -> reply spoken back, tasks tracked, **verified** result spoken
  once the task reaches a terminal state.
- Idempotent utterance keys, size and duration limits, energy gate
  (`too_quiet` - rejects digital silence before any AI call, after live
  testing showed whisper hallucinating on it), `device_voice` table
  (migration 0013), voice audit events, minimal audio retention.
- Mute (flag file) and `/estop` wired into voice state; voice failures never
  affect the poll loop; `voice status|mute|unmute|test|say|submit` CLI.

### Release hardening - 2026-12-09

- **Piper-first TTS**: `voice/install-piper.ps1` installs local Piper
  (standalone binary + `en_US-lessac-medium`, ~90 MB, $0, offline) into
  `%LOCALAPPDATA%\Orbit\piper`; `tts.ps1` uses Piper for Latin text and falls
  back to Windows SAPI automatically (missing install, synthesis failure,
  Devanagari text). Engine used is logged (`voice: tts engine=…`).
- **Restart-safe race handling**: the early-completion stash (task finished
  before its voice reply arrived) now persists in `voice-state.json`, so a
  restart inside that window loses no announcement.
- This changelog and `docs/v4-report.md` (full ORBIT 4.0 report).
- Backup scripts extended to **24 tables** (`device_voice` added).
- **Backup pipeline repaired**: the scheduled 21:00 auto-backup commit was
  failing silently (gitleaks lives in the WinGet Links dir, which the
  task's registry PATH does not include). The scripts now prepend that dir
  and log the real exit code, the task no longer stops when unplugged and
  catches up missed runs, and the pre-commit hook falls back to the winget
  gitleaks location. A gitleaks `generic-api-key` false positive on the
  phrase "size/duration" was reworded.

### Security

- Private GitHub repository; gitleaks scan + pre-commit hook; no secrets,
  keys, backups or personal data committed; `.env.example` documents names
  only; credentials live in Worker secrets / local gitignored files.
- Device endpoints authenticated by per-device bearer tokens; internal
  endpoints key-protected; Telegram webhook secret-token verified.
- Permission model as in Phase 2: no unrestricted shell, no permanent blanket
  grants, SENSITIVE actions always explicit and audited.
- Watchtower/n8n outbound fetches SSRF-guarded; GitHub calls fixed-host.

### Known limitations (deliberate)

- **Wake word deferred** - optional in the spec; would add an always-on mic
  and an audio-model dependency. Push-to-talk is the interaction.
- **n8n live E2E** - the local n8n instance is not internet-reachable;
  `N8N_WEBHOOK_BASE` stays unset until a tunnel/VPS exists. The adapter is
  proven against a public receiver.
- **OpenMausBot adapter** - repo audit complete (Apache-2.0; stdio MCP +
  headless `--json` CLI; approvals intentionally not exposed via MCP).
  Adapter deferred: the tool is not installed here, and untested features
  are not shipped. The `AgentAdapter` interface is ready for it.
- **Hindi TTS** - no Hindi voice is installed (SAPI default speaks Latin
  text only; Piper voices are English). Hindi replies fall back to SAPI with
  the same pre-existing limitation.
- **`GITHUB_TOKEN` hardening** - currently the `gh` CLI OAuth token
  (repo scope); a fine-grained PAT scoped to Actions is recommended.

[4.0.0]: https://github.com/Aarav-coder6943/Orbit/releases/tag/v4.0
