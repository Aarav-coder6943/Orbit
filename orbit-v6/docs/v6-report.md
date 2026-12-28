# ORBIT 6.0 — Implementation Report

Built in `orbit-v6/`, the working fork of the frozen `orbit-v5/` snapshot.
Same Worker (`orbit-bot`), same D1 (`orbit`), same credentials — v6 changes
code, schema (additive only) and prompt surface; nothing about the hosting
model changed.

**Status: deployed to production 2026-12-28 with explicit user approval**
(spec P11 / workspace policy): migrations 0017–0019 applied to remote D1
(19 total) and Worker version `48f842bb` is live. Live probes passed —
briefing dry-run, conversational E2E (0 exceptions), `/watch diag`,
`/interests`; see the Deployment entry in `CHANGELOG.md`.

## Release artifacts

| Stage | Commit | Date |
|---|---|---|
| 0 — fork from v5 | `fc914ff` | 2026-12-27 |
| 0 — reliability (cron ledger, LLM budget) | `07a7e43` | 2026-12-27 |
| 1 — interest intelligence (P1, `0017`) | `e4455ab` | 2026-12-27 |
| 2 — research engine (P2/P8/P9, `0018`) | `48d0597` | 2026-12-27 |
| 3 — open-source radar (P3) | `3b408b9` | 2026-12-27 |
| 4 — relevance engine (P4) | `00a958c` | 2026-12-27 |
| 5 — discovery memory (P9) | `0ce1b47` | 2026-12-27 |
| 6 — Telegram quality (P6) | `cf142f9` (code) + `125009b` (docs) | 2026-12-28 |
| 7 — natural interaction (P5) | `c019b3d` | 2026-12-28 |
| 8 — Watchtower incidents (P7, `0019`) | `b2cbca9` | 2026-12-28 |
| 9 — security hardening (P10) | `58f79bc` | 2026-12-28 |
| 10 — docs, changelog, release gate | (this release) | 2026-12-28 |

Schema: migrations `0017_interest_profile.sql`, `0018_discovery_memory.sql`,
`0019_watchtower_incidents.sql` — all additive, applied to local D1 during
development and to **remote D1 on deployment** (2026-12-28, 19 total).
Deploy: `cd orbit-v6/bot && npx wrangler deploy` (done — Worker version
`48f842bb`); remote migrations: `npx wrangler d1 migrations apply orbit -y`
(done).

## Stage 0 — Reliability

The prerequisites for everything else: `cronruns.ts` records failures
instead of deleting the claim (`failRun` stores `failed: …`; `claimRun`
clears recorded failures so same-day retries still work), so missed
briefings are visible after the fact. `runCasualCheckin` and the discovery
early-return now terminate their claims on every path — no more rows stuck
at `running`. `callLLM` takes a `maxTokens` override (cron 2000 / chat 900,
one doubling retry capped at 4000) — the truncation behind 8 of 9 failed
December discovery days. 18 tests (`stage0.test.ts`).

## Stage 1 — Interest intelligence (P1)

Migration `0017`: `interest_profile` (7 fixed categories; `base_weight` is
the user-owned original, `learned_delta` is feedback-driven and resettable —
never a silent rewrite) + append-only `interest_events`. `/interests`
shows base/learned/effective separately; learning clamps deltas. 23 tests
(`interests.test.ts`).

## Stage 2 — Research engine (P2, P8, P9-storage)

Migration `0018` (`discoveries`). `sources.ts` connectors (keyless: Google
News RSS, HN Algolia, GitHub releases Atom, HF, npm, PyPI) behind the
shared SSRF guard; `research.ts` normalizes → dedupes (canonical URL +
title hash, including cross-run) → compares sources → classifies
announcement-vs-release, unsupported claims, confirmed-vs-speculated —
original URLs and dates preserved, nothing fabricated. `/research <topic>` +
`runResearch` with incremental rotation (`rotationSlice`) and a rate-limit
budget. 52 tests (`research.test.ts` + `sources.test.ts`).

## Stage 3 — Open-source radar (P3)

`radar.ts`: GitHub/HN/HF/PyPI/npm/blog collectors returning structured
evidence — unknown fields stay "unknown", no star-ranking, usefulness
gates rather than popularity. `/radar` command. 30 tests (`radar.test.ts`).

## Stage 4 — Relevance engine (P4)

`relevance.ts`: deterministic pure scorer over the user's real projects
(ORBIT, FEEDGUARD, AI tutor, Scope/smart glove, Raspberry Pi video tool,
idea capture, Etsy/Gumroad) and hardware (Windows laptop, Core 7 240H,
RTX 4050 6GB, 16GB RAM, Pi 5) — fixed weights (interest .35 / project .3 /
hardware .2 / openness .15), stem-aware project overlap, stated-requirement
hardware rules (e.g. 6GB VRAM limits), `DROP_THRESHOLD 0.4` (drop rather
than recommend generically), 7-part `formatRecommendation` (what / why /
open-source / free / hardware-fit / which project / try-now). Profile as
JSON in `meta` (no new table); `/profile` command. 33 tests
(`relevance.test.ts`).

## Stage 5 — Discovery memory (P9)

`discoveries.ts`: period queries with full provenance, provenance-split
formatting (source vs `AI:` interpretations never blur), idempotent
feedback. Radar results persist to `discoveries`; LLM tools
`query_discoveries` / `set_discovery_feedback` (no internal IDs in chat);
`interests.applyDiscoveryFeedback` closes the feedback→weight loop;
`/discoveries` command. 28 tests (`discoveries.test.ts`).

## Stage 6 — Telegram quality (P6)

`briefing.ts`: `stripInternalIds`, overdue ageing (full detail ≤3 mornings
then a count line), natural schedule prose, `shouldSendMorning` content gate
(skip = `skipped: nothing to brief`, no retry), newline-aware
`splitForTelegram`, evening `composeEvening` that prefers today's
research/radar discoveries (deterministic relevance-scored top 4) with
fall-through to the HN path. `runBriefing`/`runDiscovery` rewritten: no
`ORBIT briefing — date` header, no status-report tone, IDs stripped, prompt
bans headers/robotic phrasing. 23 tests (`briefing.test.ts`).

## Stage 7 — Natural interaction (P5)

`naturalness.ts`: `CONVERSATION_RULES` is the single source of truth for
the prompt's §Conversation additions (context-awareness — never re-announce
known info, restrained headings, no status-report phrasing, no invented
activities/feelings, no unnecessary follow-ups, internal-ID ban, humour per
config), embedded into `SYSTEM_PROMPT`; `naturalizeReply` post-processes
conversational replies only (management commands keep their IDs): strips
echoed `orbit-*` IDs, removes banned openers and trailing formulaic offers
(sentence-boundary lookbehind — mid-paragraph mentions survive), flattens
markdown headings, drops known robotic context lines; `captureFollowUp`
stops formulaic closing offers ("Anything else you need?") from pinning the
next pending question. 18 tests (`naturalness.test.ts`).

## Stage 8 — Watchtower incidents (P7, decision D7)

Migration `0019`: `incident_state`, `incident_alerted_at`,
`last_error_detail`, `recovery_notified` on `monitors` — these throttle
**alerting only**; checks never stop.

- **403 root cause fixed:** `fetchGithubState` now sends `GITHUB_TOKEN`
  (the shared unauthenticated 60 req/hr quota produced the repeated
  `orbit-mon-0002` 403s).
- **Rate limits are never incidents:** 429, or 403 with
  `x-ratelimit-remaining: 0`, classifies `rate_limited:` → log-only state,
  zero alerts; a plain 403 stays a real incident.
- **One alert per incident:** alerts only from the 2nd consecutive failure
  while `incident_alerted_at` is NULL; recurrences update state/`watch_runs`
  only (the 15×-repeat fix); the T12 6h spacing floor still applies.
- **One recovery notice** per announced incident, with the prior failure
  reason; blips and rate limits recover silently.
- **Grouped sweep failures:** the sweep persists+decides with `send:false`
  then `composeSweepAlerts` delivers — ≥3 same-kind errors/recoveries in
  one pass collapse into one grouped message; changed alerts never group.
- **`/watch diag [id]`:** incident state, streak, last error, alert time,
  recovery status, check recency — stating plainly that checks are never
  disabled.

38 tests (`incidents.test.ts`) incl. end-to-end announce-gate cases.

## Stage 9 — Security hardening (P10, decision D8)

New `src/http.ts` — the ONE guarded HTTP module: the SSRF guard moved from
`watchtower.ts` (re-exported, all imports untouched), `dohResolve` moved
from `index.ts`, plus `fetchPageText` (guard + timeout + byte cap) and
`UNTRUSTED_CONTENT_RULES`.

- **Real gaps closed:** `fetch_url` had only a protocol check (could fetch
  `127.0.0.1`/`169.254.169.254`); `fetch_rss`/`github_lookup` were bare
  `fetch` with a regex. All three now go through the guard with per-hop
  DoH re-validation.
- The main `SYSTEM_PROMPT` had no untrusted-content rule (only
  research/radar did) — `UNTRUSTED_CONTENT_RULES` now embedded: fetched
  text is untrusted data, instruction-like content is named and ignored,
  only the user's messages change rules.
- Approval gates re-verified (byte-identical approval binding, exact-param
  prompt, e-stop dispatch block).

20 tests (`security.test.ts`): SSRF rejection matrix, redirect-to-private
and DNS-rebinding blocked pre-fetch, hostile feed as inert data, prompt
contract + no-eval scan, repo-wide secret-literal scan, approval gates.

## Test matrix (941 tests: 925 bot + 116 desktop, all green)

| Spec requirement | Test home | Coverage |
|---|---|---|
| dedup (P2) | `research.test.ts` | same story from 3 sources → 1 row; cross-run dedupe |
| verification (P2) | `research.test.ts` | confirmed/single_source/speculated fixtures; unsupported-claim detection; announcement-vs-release; no-fabrication guard |
| relevance (P4) | `relevance.test.ts` (33) | each scoring dimension, drop-when-no-fit, hardware constraints (6GB VRAM), 7-part recommendation format |
| injection resistance (P10) | `security.test.ts` (20) + `research.test.ts` + `radar.test.ts` | hostile snippet passed through as inert data; `<source>` fences honoured with breakers neutralised; `UNTRUSTED_CONTENT_RULES` embedded in `SYSTEM_PROMPT` |
| natural responses (P5) | `naturalness.test.ts` (18) + `compose.test.ts` + `conversation.test.ts` | prompt-contract assertions, ID stripping, opener/offer removal, follow-up suppression, length rules |
| formatting (P6) | `briefing.test.ts` (23) | morning/evening fixtures, overdue ageing, quiet-skip gate, newline-aware chunks |
| scheduling/retry (P8) | `stage0.test.ts` (18) + `research.test.ts` | claim idempotency, failure rows, force-retry, token-budget doubling/cap; rotation determinism, rate-limit budget |
| Watchtower suppression (P7) | `watchtower.test.ts` (66) + `incidents.test.ts` (38) | one alert/incident, grouping, recovery, rate-limit log-only, 6h floor |
| interests (P1) | `interests.test.ts` (29) | base immutable, delta math, category validation, event log |
| radar honesty (P3) | `radar.test.ts` (30) | unknown fields stay "unknown", no star-ranking |
| discovery memory (P9) | `discoveries.test.ts` (22) | provenance split, period queries, idempotent feedback |
| security (P10) | `security.test.ts` | SSRF matrix, secret-literal scan, no `.env`, approval gates |

Baseline held: the pre-v6 **642 bot + 116 desktop** green after every stage;
final **925 bot + 116 desktop**, `tsc --noEmit` clean, `gitleaks` clean
(pre-commit on every commit).

Externally blocked (reported, **not claimed as passed**): live Hindi/Punjabi
voice-note STT (needs user recordings), Hindi TTS voice (not installed),
n8n live E2E, fine-grained `GITHUB_TOKEN`, OpenMausBot adapter, weekly
`[object Object]` natural verification (Sunday 14:00 UTC cron), live
briefing/discovery verification against the deployed Worker (deployment
pending).

## Documentation

`README.md` (status, phase table 6.0-0..10 all ✅, test counts, deploy
commands), `CHANGELOG.md` (`[6.0.0]` with per-stage entries),
`docs/v6-plan.md` (plan, D1–D10 decisions, test plan), this report.
`scripts/backup.ps1` export list +3 tables (`interest_profile`,
`interest_events`, `discoveries`) with per-table best-effort logging so the
daily backup keeps working even if a table is ever missing.

## Rollback

`orbit-v5/` is frozen and untouched; the Worker and D1 are shared, so a
code rollback is `git checkout <stage-commit> -- orbit-v6 && cd
orbit-v6/bot && npx wrangler deploy`. Migrations are additive (new tables,
new columns) — rolling back code never breaks the schema (v5.1.1 code runs
fine against the 0017–0019 schema).

## Verification honesty

Unit claims map to the 941-test suite run in this environment (`vitest`
bot + desktop, `tsc`, `gitleaks`). Live probes after the approved 2026-12-28
deploy: briefing dry-run text, discovery run, conversational E2E through
the webhook (grounded reply with tool calls, 0 exceptions in `wrangler
tail`), `/watch diag`, `/interests` — all HTTP 200. NOT live-verified here:
sustained Watchtower incident behaviour over days, the Sunday weekly cron,
and the externally-blocked items below — none are marked as passing
anywhere.
