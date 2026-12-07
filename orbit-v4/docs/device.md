# ORBIT 4.0 — Phase 2: Desktop Foundation

**Status:** implemented 2026-12-07 · **Tests:** 47 (ledger) + 25 (agent) + 130 (existing) = 207 bot + 25 agent passing
**Spec:** device pairing, task ledger with approvals, emergency stop — the permission layer for everything that follows.

---

## What shipped

```
Telegram / model request_task
  → validate against CLOSED action catalog (no shell, ever)
  → server computes category (READ/PREPARE/EXECUTE/SENSITIVE)
  → SENSITIVE: approval row bound to exact action+params → WAITING_FOR_APPROVAL
     (user gets the exact action/target/params + Approve/Deny)
  → others: QUEUED (or WAITING_FOR_DEVICE if nothing paired)
Desktop agent polls (bearer token)
  → atomic claim QUEUED → RUNNING (one writer wins)
  → executes the catalogued action (path-confined to workspace root)
  → posts result → server: RUNNING → VERIFYING → verify → COMPLETED/FAILED
  → completion notice back to the requesting chat; full audit_log trail
```

## Files

| File | Role |
|---|---|
| `bot/migrations/0010_device_tasks.sql` | `devices`, `tasks`, `approvals`, `audit_log` |
| `bot/src/device.ts` | Pure ledger core: catalog, state machine, approval binding, tokens, verification, estop |
| `bot/src/index.ts` | Commands, model tools, `/device/pair|poll|complete` API, claim/complete/expire/recover |
| `bot/tests/device.test.ts` | 47 unit tests |
| `desktop/src/executor.ts` | Path-security boundary + 8 action executors |
| `desktop/src/index.ts` | `pair` / `run` CLI, poll loop, config (`~/.orbit/device.json`, 0600) |
| `desktop/tests/executor.test.ts` | 25 tests incl. escape-attempt matrix |
| `desktop/start-agent.ps1` | Start + logon auto-start (`ORBIT-Desktop-Agent` Scheduled Task) |

## Commands (Telegram)

| Command | Effect |
|---|---|
| `/pair <name>` | 6-digit code, 10-min TTL, single-use → device runs `pair` |
| `/devices` | list devices + dispatch state |
| `/revoke <id>` | kill token, cancel that device's queued/running work |
| `/tasks` · `/task <id>` | ledger views |
| `/approve <id>` · `/deny <id>` | single-use decision (also via inline notice) |
| `/cancel` via `/estop on` | see below |
| `/estop [on\|off]` | emergency stop: cancels in-flight, blocks all dispatch |

## Security decisions

- **Closed catalog, no shell.** `run_script` takes a `script_id` resolved against a **pre-registered** map on the device — there is no "command" parameter anywhere. `open_app` is an allowlist. Unknown actions fail on **both** sides (server rejects at creation, agent rejects at execution).
- **Four categories, server-computed.** Category comes from the catalog, never from input. SENSITIVE (delete, external send) cannot leave `WAITING_FOR_APPROVAL` without a decision.
- **Approval binding.** `approvals.params_json` is canonical (sorted-key) JSON and must byte-equal the task's — an approval can never be replayed against different params or another task. Single-use (`WHERE status='pending'` flip), 30-min expiry handled at decision time.
- **Tokens.** 256-bit random, returned once at pairing, stored only as SHA-256. Poll/complete require the bearer; bad/missing token → 401; `/revoke` makes it dead instantly (verified: agent exits on 401).
- **Path confinement (agent side).** Every filesystem action resolves inside `~/OrbitWorkspace` — `..`, absolute outside, UNC, drive letters, null bytes all rejected (tested). Delete refuses non-empty directories (no recursive wipes). Depth: server validates params → agent re-validates paths → allowlists for apps/scripts/channels.
- **Never claim success.** `RUNNING → COMPLETED` is illegal; every completion passes `VERIFYING` and the server independently checks the result contract (shape / path+bytes match / non-empty output) before `COMPLETED`. Stale claims (dead agent) re-queue, fail after 3 attempts.
- **Estop.** `dispatchBlocked()` refuses all new work while active but never blocks cancellation/expiry; `/estop on` also cancels everything queued/running (verified live).

## E2E results (live, 2026-12-07)

| Test | Result |
|---|---|
| Pairing (code → token, single-use) | ✅ `orbit-dev-0001`, second use refused |
| READ task full cycle | ✅ QUEUED→RUNNING→VERIFYING→COMPLETED, audit 4 events |
| SENSITIVE blocked pre-approval | ✅ file untouched while `WAITING_FOR_APPROVAL` |
| `/approve` → execute → delete | ✅ file deleted only after approval |
| `/deny` | ✅ CANCELLED, file survived |
| `/estop on` | ✅ new task creation refused; in-flight cancelled |
| `/estop off` | ✅ normal dispatch resumed |
| Bad/missing bearer token | ✅ HTTP 401 |
| `/revoke` | ✅ agent exited with "Token rejected" |
| `write_draft` verification | ✅ path + byte-count verified server-side, file on disk |
| Stale-claim recovery | ✅ logic unit-tested (re-queue, fail after 3) |

## Release plan

1. `npm test` + `npx tsc --noEmit` in both `bot/` and `desktop/` — green
2. `npx wrangler d1 migrations apply orbit --remote` (0010 — additive)
3. `npx wrangler deploy` from `orbit-v4/bot`
4. `npm run build` in `desktop/`; `/pair` → `pair` → `start-agent.ps1`
5. E2E matrix above
6. Backup list extended (20 tables)
7. Commit + tag `v4-phase2`

## Rollback plan

- **Code:** `cd orbit-v3/bot && npx wrangler deploy` restores the pre-v4 worker (v3 frozen). Or `git revert` phase commits.
- **Schema:** additive only — v3 ignores the 4 extra tables. Optional `DROP TABLE audit_log, approvals, tasks, devices;`
- **Agent:** `powershell -File start-agent.ps1 -Stop` then `Unregister-ScheduledTask -TaskName 'ORBIT-Desktop-Agent'`; `~/.orbit/device.json` can be deleted (revoking nothing server-side — use `/revoke` first for a clean cut).

## Out of scope (later phases)

Agent adapters for coding tools + controlled terminal (Phase 3); Watchtower (Phase 4); n8n/GitHub automation (Phase 5); voice-first desktop (Phase 6).
