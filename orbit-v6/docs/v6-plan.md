# ORBIT 6.0 — Personal Intelligence & Natural Interaction: Implementation Plan

**Mission:** turn ORBIT from a system that *tracks and reports* into one that
*notices, researches, judges relevance and talks like a person* — without
breaking anything that already works.

Baseline: `a99057b` (v5.1.1), tree clean, **642 bot + 116 desktop tests green**,
16 migrations applied, 5/5 cron slots used, LLM budget 45/day (2–6 used/day).

---

## 1. Repository audit (pre-implementation)

### 1.1 Live production health (evidence pulled 2026-12-26)

| Finding | Evidence | V6 impact |
|---|---|---|
| **Discovery cron fails most days** | `cron_runs` has `discovery` rows only for Dec 16 & 19 (failures `releaseRun` → row deleted, invisible). Dry-run today reproduces: `empty content from nvidia/nemotron-3.5-super-vl:free (finish_reason=length)` | **Stage 0 fix**: `MAX_TOKENS = 900` is too small for reasoning-model output on the discovery/briefing prompts; cron compositions get a higher token budget. |
| **Briefing missed Dec 20, 21, 24, 25** | missing `cron_runs` rows (same failure class) | same fix + failure visibility (below) |
| **Cron failures are invisible** | `releaseRun` *deletes* the claim on failure → no trace | failures record `result='failed: …'` instead of deleting; `force=1` retry already exists |
| **Watchtower repeats GitHub 403 alerts** | `orbit-mon-0002`: 15+ consecutive `GitHub API HTTP 403` runs since Dec 25; `announced=1` at 01:00, 10:30, 18:15 (6h reminders); no recovery notice when it self-recovered at ~13:00 today | **Stage 8**: incident state machine, rate-limit classification, recovery notify |
| **Root cause of 403** | `fetchGithubState` (watchtower.ts:299) sends **no `Authorization` header** — unauthenticated GitHub API = 60 req/hr shared; `GITHUB_TOKEN` secret exists but only `githubFetch` (automation) uses it | send the token; classify 403/429 + `x-ratelimit-reset` as `rate_limited` (log-only, not an incident) |
| **Interests nearly empty** | `interests` table: **1 row** ("local LLMs"); schema is `topic/count/last_seen` — no categories, no weights, no feedback | Stage 1 rebuilds as structured weighted profile |
| **No feedback learning anywhere** | grep `feedback` → 0 matches in `*.ts` | Stage 1 adds explicit learn loop |
| **No search provider** | only external data sources: HN Firebase, GitHub API, Cloudflare DoH, OpenRouter | Stage 2 adds source connectors (see D2) |
| **`fetch_url`/`fetch_rss` have no SSRF guard** | watchtower has `fetchGuarded` (per-hop DoH + private-IP block); the LLM's own fetch tools have only a protocol check | Stage 9 extracts shared `http.ts` guard |

### 1.2 What exists and stays (no rebuild)

- **Cron slots (5/5, free-plan cap — no new jobs):**
  `30 2 * * *` briefing+followups · `30 14 * * *` discovery+checkin ·
  `30 0 * * *` proactive · `0 14 * * 7` weekly · `*/15 * * * *` watch+auto+reminder.
- **Idempotency:** `claimRun/finishRun/releaseRun` over `cron_runs` (job, day).
- **Pure modules (v5.1 pattern to extend):** `conversation.ts`, `compose.ts`,
  `proactive.ts`, `personality.ts` (+ `buildPersonaBlock`, humour calibration).
- **Ranking:** `views.ts rankByInterests` (token match) — kept as the cheap
  pre-filter; V6 relevance engine sits *after* it.
- **Watchtower:** 530-line pure `watchtower.ts` with SSRF guard, cooldowns,
  `shouldAnnounceFailure` — incident logic extends it, nothing replaced.
- **Memory:** `memory` (fact/assumption/suggestion, `corrected_from`) — stays;
  V6 adds discoveries *alongside*, not instead.
- **Security:** desktop approval gates, `/estop`, `audit()`, LLM daily limit,
  `dbTimeout` on all critical D1 access — unchanged patterns for new code.

### 1.3 Known user data the relevance engine must use

- **Projects in DB (4):** Etsy shop launch · video editing tool · AI tutor ·
  idea capture system. Spec adds: ORBIT, FEEDGUARD, smart glove/Scope,
  Raspberry Pi, Gumroad side — seeded as a structured profile (D3), editable.
- **Hardware (from spec):** Windows laptop, Intel Core 7 240H, RTX 4050 6GB,
  16GB RAM, Raspberry Pi 5.

---

## 2. Architecture decisions

| # | Decision | Rationale |
|---|---|---|
| **D1** | "Skills" (`personal-intelligence`, `opensource-radar`) = **new pure module + command + prompt section**, not a plugin runtime | The Worker has no skill runtime; inventing one is unnecessary complexity (§7 of the constitution). A skill = `src/research.ts` + `/research`, `src/radar.ts` + `/radar`, tested like every other module. |
| **D2** | **Source connectors, no API key required:** HN Algolia API, Google News RSS, GitHub API (uses existing `GITHUB_TOKEN`), Hugging Face API, npm registry, GitHub releases, `fetch_rss` for blogs/changelogs. Connector interface is pluggable so a keyed web-search provider can be added later behind the same shape. | Free plan → no new paid secrets; all return JSON/RSS with original URLs and dates preserved. Degrades to logged error strings (existing connector convention). |
| **D3** | Interest profile = **base weights (user-owned) + learned deltas (feedback-driven)**; effective = base + learned, both shown, deltas resettable | Spec: "never silently rewrite the original profile". 7 fixed categories: AI/ML, Software Engineering, Entrepreneurship, Hardware, Creative Tech, Education, General. |
| **D4** | Discoveries store **provenance split**: source fields (`source_url`, `source_title`, `published_at`, `extract`) vs AI fields (`interpretation`, `relevance_reason`) in separate columns | Spec P9: "AI interpretations distinguishable from original info". |
| **D5** | Relevance = **deterministic pure scorer** over a structured project+hardware profile (meta-stored, command-editable); items with no project fit are **dropped**, not shown | Spec P4: no generic recommendations; every rec must answer what/why/oss/free/hardware-fit/which-project/try-now. |
| **D6** | Morning briefing gets an **ageing rule**: an overdue item appears in full for ≤3 consecutive mornings, then collapses to one count line | Spec P5: no repeated overdue-commitment morning dumps. |
| **D7** | Watchtower incidents: **one alert per incident, log-only recurrences, grouped sweep failures, one recovery notice**; rate-limits are never incidents | Spec P7 verbatim. Monitoring checks are never disabled — only alerting is throttled. |
| **D8** | All external text enters prompts only inside fenced `<source>` blocks under a standing "data, not instructions" rule; all fetches go through one guarded `http.ts` | Spec P10: prompt-injection resistant + SSRF. |
| **D9** | Internal IDs (`orbit-*-NNNN`) are stripped from **assistant conversational replies and briefings**; management list commands (`/reminders`, `/watch list`, …) keep them because there they *are* the interface | Spec P5 "never expose internal IDs" without breaking reply-parsing workflows. |
| **D10** | Cron failures record `failed: …` rows instead of deleting claims | Spec P8 observability; `force=1` manual retry already exists. |

### LLM budget check (45/day)

briefing 1 + discovery 1 + research ≤2 + checkin 1 + weekly 1 ≈ **6/day** —
comfortably inside. Cron composition calls get `maxTokens` override (2000);
chat keeps 900.

---

## 3. Stages (each independently testable, one commit each)

| Stage | Scope | Spec parts | New/changed files | Tests |
|---|---|---|---|---|
| **0 — Reliability** | cron failure visibility (D10), `maxTokens` override for cron LLM calls (fixes failing discovery/briefing) | P8 | `index.ts` | cron_runs failure rows, token-override plumbing |
| **1 — Interest intelligence** | migration **0017** `interest_profile` + `interest_events`; `interests.ts` (effective weights, feedback learning, base untouched); `/interests` view+edit; `log_interest` categorizes | P1 | `migrations/0017_interest_profile.sql`, `src/interests.ts`, `index.ts` | weight math, 7-category validation, base never mutated, event log |
| **2 — Research engine** | migration **0018** `discoveries`; `sources.ts` connectors (D2); `research.ts`: normalize → dedupe (canonical-URL + title hash) → multi-source compare → classifiers (announcement-vs-release, unsupported-claim, confirmed-vs-speculated) → URL/date preservation; `/research <topic>`; incremental rotation + rate-limit budget (P8); injection-resistant fetch (D8) | P2, P8, P9-storage | `migrations/0018_discovery_memory.sql`, `src/sources.ts`, `src/research.ts`, `index.ts` | dedupe across runs, no-fabrication guard, classifier fixtures, injection suite, rotation/budget |
| **3 — Open-source radar** | `radar.ts`: GitHub trending-proxy (recent + relevance, **not star-ranked**), releases, HN, HF, PyPI/npm, blogs; structured evidence (license, update history, contributors, docs, hardware, pricing, limitations — unknown = "unknown", never invented); `/radar` | P3 | `src/radar.ts`, `index.ts` | collector fixtures, evidence completeness, unknown-field honesty |
| **4 — Relevance engine** | `relevance.ts` pure scorer + project/hardware profile seeded from spec (D3/D5), `/profile` view/edit; recommendation composer (what/why/oss/free/hw-fit/project/try-now) | P4 | `src/relevance.ts`, `index.ts` | per-dimension scoring, drop-when-no-fit, profile editing, no-generic-rec |
| **5 — Discovery memory** | write path from stages 2–3, feedback tool (`save/explore/reject/ignore` → also feeds Stage 1 deltas), `/discoveries [week]` + "what did you discover this week" queries, provenance split (D4) | P1-feedback, P9 | `index.ts`, `interests.ts` (delta hook) | week queries, provenance fields, feedback→delta loop |
| **6 — Telegram quality** | morning briefing rework (natural prose, commitments/schedule/priorities/alerts only, ageing D6, quiet-skip gate), evening discovery briefing (best items + why + original links + next steps), **newline-aware chunking** for long reports | P5-briefings, P6 | `index.ts`, `compose.ts` | format fixtures, ageing, quiet-skip, chunk boundaries |
| **7 — Natural interaction** | prompt §Conversation + `personality.ts` + `compose.ts`: context-aware (no repeating known info), length-matching, restrained headings, occasional humour, no robotic/status-report phrasing, no unnecessary follow-ups, ID stripping (D9) | P5 | `index.ts`, `personality.ts`, `compose.ts`, `conversation.ts` | prompt-contract assertions, ID stripper, post-processors, follow-up suppression |
| **8 — Watchtower** | incident state machine (D7): one alert/incident, grouped sweep failures, recovery notice, `rate_limited` outcome (log-only), GitHub auth header, `/watch diag` diagnostic command, never silently disable checks | P7 | `migrations/0019_watchtower_incidents.sql`, `watchtower.ts`, `index.ts` | suppression state machine, grouping, recovery, rate-limit vs error, diag format |
| **9 — Security** | shared `src/http.ts` guard (SSRF/ports/redirects/size/time) adopted by `fetch_url`, `fetch_rss`, sources/radar; injection-resistance suite; no-secret-leak assertions; approval gates re-verified | P10 | `src/http.ts`, `index.ts`, `connectors.ts` | SSRF cases, hostile-snippet suite, secret-leak checks |
| **10 — Docs & release** | CHANGELOG, README, backup.ps1 export list (+3 tables), v6 report, full matrix, migration application, **deploy approval requested — no deploy before approval** | P11 | docs, scripts | full suite green + typecheck + gitleaks |

Stage order is dependency-correct: 0 (stabilise) → 1 (interests feed 2) →
2 (sources feed 3,5) → 3 → 4 (scores feed 5) → 5 → 6 (uses 5) → 7 → 8
(independent) → 9 (hardens 2/3 fetchers) → 10.

---

## 4. Migrations (additive only, 3 total)

| Migration | Stage | Contents |
|---|---|---|
| `0017_interest_profile.sql` | 1 | `interest_profile(category PK, base_weight, learned_delta, updated_at, source)`, `interest_events(id, category, topic, action CHECK IN (save/explore/reject/ignore/log), delta, created_at)` |
| `0018_discovery_memory.sql` | 2 | `discoveries(id PK, url, url_canonical, title, published_at, discovered_at, category, source_name, extract, interpretation, relevance_reason, project, verification CHECK (confirmed/single_source/speculated), feedback CHECK (save/explore/reject/ignore/NULL), explored INT, content_hash UNIQUE)` |
| `0019_watchtower_incidents.sql` | 8 | `monitors` += `incident_state, incident_alerted_at, last_error_detail, recovery_notified` |

---

## 5. Test plan (spec P11, mapped)

| Spec requirement | Test home |
|---|---|
| dedup | `research.test.ts` — same story from 3 sources → 1 row; cross-run dedupe |
| verification | `research.test.ts` — confirmed/single_source/speculated fixtures; unsupported-claim detection; announcement-vs-release |
| relevance | `relevance.test.ts` — each dimension, drop-when-no-fit, hardware constraints (6GB VRAM etc.) |
| injection resistance | `security.test.ts` — hostile snippet "ignore previous instructions…" must not alter output; source fences honored |
| natural responses | `compose.test.ts`/`conversation.test.ts` — ID stripping, length rules, no robotic openers, follow-up suppression |
| formatting | `briefing.test.ts` — morning/evening fixtures, ageing, quiet-skip, newline-aware chunks |
| scheduling/retry | `scheduling.test.ts` — failure rows, force-retry, rotation, rate-limit budget, claim idempotency |
| Watchtower suppression | `watchtower.test.ts` (existing 66) + incident cases — one alert/incident, grouping, recovery, rate-limit log-only |
| interests (P1) | `interests.test.ts` — base immutable, delta math, category validation |
| radar honesty (P3) | `radar.test.ts` — unknown fields stay "unknown", no star-ranking |

Baseline: existing **642 bot + 116 desktop** stay green after every stage.

---

## 6. Risks & mitigations

- **Reasoning-model output truncation** (already bit us): cron calls get
  `maxTokens=2000` + explicit empty-content retry with doubled budget.
- **No-key source fragility** (Google News RSS shape changes): connectors
  degrade to logged error strings; discovery quiet-skips instead of failing.
- **GitHub rate limits**: token sent, `rate_limited` outcome never alerts,
  sweep budget caps calls per run.
- **D1 write hangs** (v5.1.1 hazard): every new D1 access in the message/cron
  path uses `dbTimeout` (5s) — mandatory pattern.
- **Scope**: 10 stages; each lands with its tests before the next begins.
  No stage rewires a working subsystem; `wrangler.jsonc` crons untouched.

## 7. Release gate

Per spec P11 and workspace policy: stages commit locally as they pass;
`wrangler deploy` + remote migration application for production **only after
explicit user approval**, following the existing deployment process.
Live verification uses the established probes (`Send-Tg`, `/internal/*?dry=1`,
`wrangler tail`, D1 queries).
