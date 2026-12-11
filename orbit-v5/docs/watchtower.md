# ORBIT 4.0 - Phase 4: Watchtower (external monitoring)

## What shipped

An external-change monitoring engine inside ORBIT Core:

- **Three monitor types** — `url` (page content changed), `github` (new release/commit),
  `price` (structured price changed, optional max-price threshold).
- **Telegram command surface** — `/watch url|gh|price`, `/watch list|test|pause|resume|del|set`.
- **A 5th cron slot** (`*/15 * * * *`) running an interval-aware sweep: each monitor declares
  its own `interval_m` (min 15m, default 60m), the sweep checks only what is due, bounded to
  10 checks per tick.
- **Exactly-once alerting per change** (T12): silent baseline on first check → content-hash
  compare → one alert per real change, per-monitor cooldown (default 60m, `/watch set`).
  A change suppressed by cooldown keeps its OLD hash, so it is still detected and announced
  after the cooldown expires (never lost).
- **Failure alerting without spam** (T12): first consecutive failure is silent, the second
  alerts, reminders at most once per 6h. Recovery resets the streak.
- **SSRF guard** (T5): see below.
- **`GET /internal/status?key=…`** — health snapshot (`watchtower_last_run`, active monitors,
  open tasks, estop) for external guards/debugging.
- Audit entries for every create/pause/resume/delete/set.

## Files

| File | Contents |
|---|---|
| `bot/src/watchtower.ts` | Pure engine: SSRF guard, adapters, check decisions, formatting, `/watch` parser (66 unit tests) |
| `bot/src/index.ts` | `WATCH_DEPS` (DoH resolver), `runOneMonitorCheck`, `handleWatchSweep`, `/watch` command block, cron branch, `/internal/status` |
| `bot/migrations/0011_watchtower.sql` | `monitors` + `watch_runs` (additive only) |
| `bot/tests/watchtower.test.ts` | 66 tests — SSRF matrix, adapters, dedup/cooldown, parsing |
| `docs/watchtower.md` | This document |

## SSRF guard (threat T5)

Every URL is validated **before the fetch and after every redirect hop** (max 5 hops):

1. Scheme must be `http(s)`; no embedded credentials; ports limited to 80/443/8080/8443.
2. Blocked hostnames: `localhost`, `*.local`, `*.internal`, `*.lan`, `metadata.google.internal`, …
3. IP literals checked against private/loopback/link-local/CGNAT/multicast/reserved ranges —
   including `169.254.169.254` (cloud metadata) and IPv6 forms (`::1`, `fe80::`, `fc00::/7`,
   `::ffff:127.0.0.1`).
4. Hostnames are resolved via DNS-over-HTTPS (Cloudflare) and **every** A/AAAA answer must be
   public — a hostname resolving to a private address fails closed (DNS-rebinding depth).
5. Redirect `Location` is re-validated as a full URL (relative redirects resolved against the
   current hop); non-http schemes or private targets on any hop abort the request.
6. GitHub monitors don't take URLs at all — a validated `owner/repo` slug is interpolated into
   the fixed `https://api.github.com/repos/…` endpoints.

The fetch dependency is injected (`CheckDeps`), so the guard is fully unit-tested without
network access. Price extraction reads **structured data only** (JSON-LD, `og:price`,
`itemprop=price`) — no CAPTCHA/auth bypass (explicit non-goal).

## Alert rules (threat T12)

| Situation | Outcome |
|---|---|
| First successful check | Baseline recorded, **silent** |
| Content/hash unchanged | Nothing |
| Changed, no recent alert | **Exactly one alert**, state updated |
| Changed, alert within cooldown | Suppressed; old hash kept → announced later |
| Price changed but above threshold | Suppressed (monitor is for drops) |
| 1st consecutive failure | Silent (single blips are noise) |
| 2nd consecutive failure | Alert with failure count |
| Ongoing failures | Reminder ≥6h apart; recovery resets streak |

`watch_runs` records every check (outcome + announced flag) for auditability.

## E2E results (live, 2026-12-07)

| Check | Result |
|---|---|
| `/watch` help, SSRF refusal (`http://127.0.0.1:8080`), bad gh slug | Refused with reasons, no row created |
| `/watch url https://example.com 30` | `orbit-mon-0001` created, audited |
| `/watch test` ×1 → ×2 | `baseline` → `unchanged` (hash `06fe21c5fbf7…`, real fetch) |
| Stale baseline → `/watch test` | `changed, announced=1` → alert delivered, hash+`last_alert_at` updated |
| Second stale baseline within cooldown | `changed, announced=0` — **suppressed** (old hash kept) |
| 2nd consecutive failure | failure alert sent (during the live `fetch` binding bug below) |
| `/watch gh cloudflare/wrangler release` → test | `orbit-mon-0002` → `baseline: latest release: v1.21.0` (real GitHub API) |
| `/watch pause` / `resume` | status flips; `/internal/status` shows `monitors_active` correctly |
| `GET /internal/status` | `{"ok":true,…}` with watchtower/task/estop snapshot |

**Bug found & fixed during E2E:** passing bare `fetch` as `fetchFn` breaks its `this` binding
in the Workers runtime (`Illegal invocation`). `WATCH_DEPS` now wraps it in an arrow function.
Unit tests couldn't catch this — only the live Worker could.

## Release plan

1. `npx wrangler d1 migrations apply orbit --remote` → `0011_watchtower.sql` (additive; no
   existing table touched).
2. `npx wrangler deploy` from `orbit-v5/bot` — adds the `*/15` cron trigger.
3. Verify: `/watch` help → create → test (baseline/unchanged) → forced change (alert) →
   cooldown suppression → pause/resume → `/internal/status`.
4. Backup scripts extended to **22 tables** (`monitors`, `watch_runs` added).
5. Tag `v4-phase4`.

## Rollback plan

1. Remove the `*/15 * * * *` entry from `wrangler.jsonc` crons and redeploy (the other four
   crons are untouched).
2. `git revert` the Phase 4 commit (or redeploy the `v4-phase3` tag) — no code outside
   `watchtower.ts`/watchtower sections depends on the new tables.
3. Tables are additive; leave `monitors`/`watch_runs` in place (harmless) or drop manually:
   `DROP TABLE watch_runs; DROP TABLE monitors;`
4. No migration rollback needed — 0011 changes nothing that older code reads.

## Out of scope (later phases)

- ORBIT's own heartbeat/cron liveness monitoring (an external guard hitting
  `/internal/status` from outside Cloudflare — needs a second, independent runner).
- Monitor types beyond url/github/price (RSS, filesystem-on-desktop, n8n webhook health).
- Rich alert routing (per-monitor chat, digest mode).
