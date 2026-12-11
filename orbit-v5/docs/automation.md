# ORBIT 4.0 - Phase 5: Automation ecosystem (GitHub Actions + n8n)

## What shipped

ORBIT Core now triggers external automation systems and tracks results — it
coordinates them, it does not reimplement them:

- **GitHub Actions** — `workflow_dispatch` (with inputs) and `repository_dispatch`
  via the official REST API; run status polled to a *verified* conclusion.
- **n8n** — authenticated webhook trigger (shared header token + run id), results
  collected through a callback webhook (`POST /internal/n8n-callback`).
- **Execution records** — `automation_runs` table: `DISPATCHED → RUNNING →
  COMPLETED/FAILED`, every transition audited, exactly one Telegram notification
  per terminal state.
- **The `*/15` sweep** (shared with watchtower) polls open GitHub runs, resolves
  their run ids, notifies on completion, and fails runs with **no confirmation
  within 6h** — COMPLETED is only ever set from an external confirmation.
- `/internal/status` now reports `auto_runs_open`.

## Commands

```
/auto                                  help
/auto gh list                         workflows available in the repo
/auto gh <workflow.yml> [ref] [k=v…]  dispatch workflow_dispatch
/auto gh-event <event_type> [json]    repository_dispatch fallback
/auto n8n <webhook-path> [json]       trigger an n8n webhook
/auto runs                            recent execution records
/auto run <run-id>                    detail + refresh status now
```

All commands are deterministic (no LLM), owner-only (existing sender allowlist),
and idempotent: **one open run per target** — a second dispatch while one is
open is refused with the open run's id.

## Files

| File | Contents |
|---|---|
| `bot/src/automation.ts` | Pure module: validation, request builders, run-status mapping, callback mapping, command parser, formatting (52 unit tests) |
| `bot/src/index.ts` | `githubFetch`, `insertAutoRun`, `finishAutoRun`, `refreshGithubRun`, `handleAutoSweep`, `/auto` commands, callback endpoint, cron + status wiring |
| `bot/migrations/0012_automation.sql` | `automation_runs` (additive) |
| `bot/tests/automation.test.ts` | 52 tests — traversal/injection matrix, builders, status mapping, n8n contract, parsing, formatting |
| `.github/workflows/orbit-e2e.yml` | Canary workflow (`workflow_dispatch` only — costs nothing unless dispatched) |
| `docs/automation.md` | This document |

## Configuration (Worker secrets/vars — never in the repo)

| Name | Type | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | secret | repo-scoped token with Actions read/write (dispatch + status) |
| `GH_REPO` | var (optional) | target repo, default `Aarav-coder6943/Orbit` |
| `N8N_WEBHOOK_BASE` | secret | `https://<n8n-host>` — unset means "n8n not configured" |
| `N8N_WEBHOOK_TOKEN` | secret | shared token sent as `x-orbit-token` |
| `N8N_CALLBACK_TOKEN` | secret | credential for `x-orbit-callback-token` on the callback |

n8n workflow contract (documented for workflow authors):

```
POST <N8N_WEBHOOK_BASE>/webhook/<path>
headers: x-orbit-token: <N8N_WEBHOOK_TOKEN>, x-orbit-run: <run id>
body:    { "orbit_run": "<run id>", "payload": { … } }

# when finished (any n8n workflow / HTTP node):
POST https://orbit-bot.aaravdevs.workers.dev/internal/n8n-callback
headers: x-orbit-callback-token: <N8N_CALLBACK_TOKEN>
body:    { "run_id": "<run id>", "status": "success" | "failure", "detail": "…" }
```

## Security decisions

- **Fixed-host GitHub calls** — no SSRF surface; the run id must be numeric,
  workflow names may not contain path separators, refs/events are pattern-checked.
- **n8n URL reuses the Phase 4 SSRF guard** (`fetchGuarded`): http(s) only,
  private/loopback/metadata targets blocked, DoH resolution, re-validated after
  every redirect.
- **Bounded inputs** — ≤20 workflow inputs, ≤4 KB payloads, scalar-only JSON,
  control characters rejected; request bodies (never tokens) stored for audit.
- **Callback auth** — constant-time token compare; unknown run → 404, unknown
  status → 400 (never guessed), transition guarded by
  `WHERE status IN ('DISPATCHED','RUNNING')` → **idempotent, one notification**.
- **Never claim success without verification** — `mapGithubRun` maps only an
  observed `conclusion: success` to COMPLETED; every other terminal conclusion
  (failure/cancelled/timed_out/neutral/skipped/…) is FAILED; no confirmation in
  6h → FAILED "no confirmation received".
- Dispatch failures are recorded (FAILED with the reason) rather than swallowed.

## E2E results (live, 2026-12-08)

| Check | Result |
|---|---|
| `/auto gh orbit-e2e.yml note=hello-from-orbit` | `orbit-auto-run-0002` → GitHub run `48008230795` created |
| GitHub transient 500 on first dispatch | recorded `FAILED (dispatch_error)` with reason — honest failure path |
| Duplicate dispatch while open | refused with open run id (guard held) |
| `/auto run <id>` refresh | resolved run id → polled → **COMPLETED (verified via GitHub API)** + ✅ notification |
| Sweep-driven completion | `orbit-auto-run-0008` finished by the `*/15` cron without manual refresh |
| `/auto n8n e2e-test-3` (via public receiver) | `HTTP 200: auth header present, run header orbit-auto-run-0007, body carries run id: true` — wire contract proven |
| Callback success / failure | `transitioned:true` → COMPLETED/FAILED + notification + audit |
| Duplicate callback | `transitioned:false` — no second notification |
| Wrong/missing callback token | 401 · unknown run 404 · invalid status 400 · bad JSON 400 |
| `/internal/status` | `auto_runs_open` correct |

**Bugs found & fixed during E2E (unit tests couldn't catch these):**
1. `RUN_ID_RE` didn't match the ids `nextId` actually emits (`orbit-auto-run-*`) — `/auto run` rejected our own ids.
2. GitHub's `created=` filter silently returns zero results for unix timestamps — ISO-8601 required.
3. GitHub **403s requests without a `User-Agent`** (plain-text response) — bare-URL builders now get default headers in `githubFetch`.
4. Cloudflare Workers **cannot fetch their own `workers.dev` URL** (edge error 1042) — the self-test "echo" endpoint was removed; outbound testing uses a public receiver, callbacks are tested against the real endpoint (inbound works).
5. Success-path response snippets are stored redacted (`x-orbit-token` value never persisted).

## Release plan

1. `npx wrangler d1 migrations apply orbit --remote` → `0012_automation.sql` (additive).
2. Set secrets: `GITHUB_TOKEN`, `N8N_WEBHOOK_TOKEN`, `N8N_CALLBACK_TOKEN`
   (+ `N8N_WEBHOOK_BASE` when n8n is reachable from the internet).
3. `npx wrangler deploy` from `orbit-v5/bot`.
4. Verify: `/auto gh list` → dispatch canary → `/auto run` refresh → notification;
   n8n dispatch → callback → notification; auth-failure matrix; `/internal/status`.
5. Backup scripts extended to **23 tables** (`automation_runs` added).
6. Tag `v4-phase5`.

## Rollback plan

1. Revert the Phase 5 commit (or redeploy `v4-phase4`) — no other phase reads
   `automation_runs`; the `*/15` cron branch and commands disappear with it.
2. Delete secrets: `wrangler secret delete GITHUB_TOKEN N8N_WEBHOOK_TOKEN N8N_CALLBACK_TOKEN`.
3. Tables are additive — leave `automation_runs` or `DROP TABLE automation_runs;`.
4. Disable the canary workflow in the GitHub UI if no longer wanted
   (it never runs without an explicit dispatch anyway).

## Known limitations / later work

- **n8n must be reachable from the internet** for real triggers (tunnel/VPS).
  The laptop's local n8n (v2.49.5, `~/.n8n`) is not exposed — until it is,
  `N8N_WEBHOOK_BASE` stays unset and `/auto n8n` reports "not configured".
- `GITHUB_TOKEN` here is the `gh` CLI OAuth token (repo scope); rotating to a
  fine-grained PAT scoped to this repo's Actions only is recommended.
- No cron-driven dispatch yet (scheduled workflows are a GitHub/n8n feature —
  ORBIT only coordinates event-driven runs).
