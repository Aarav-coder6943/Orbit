# ORBIT 4.0 — Phase 3: Computer Execution (AgentAdapter + OpenCode)

**Status:** implemented 2026-12-07 · **Tests:** 234 (bot, incl. 27 agent-task) + 58 (desktop, incl. 33 adapter) = 292 passing
**Spec:** coding-agent runs behind the approval ledger, with *verified* completion — changed-files + a verification step, reported honestly.

---

## What shipped

```
Telegram/model: "build X in dir Y"
  → request_task { action: "agent_task", prompt, cwd }   (SENSITIVE)
  → approval names the EXACT prompt + cwd + reason + expiry
  → /approve → device claims (heartbeat every 30s while running)
  → desktop agent: snapshot workspace → `opencode run --format json` (NDJSON)
    → snapshot again → diff = changed_files (OBSERVED, not self-reported)
  → result { session_id, summary, changed_files, verification }
  → server verify (agent_output): ALL FOUR required → COMPLETED, else FAILED
  → completion notice + audit trail
```

## Files

| File | Role |
|---|---|
| `bot/src/device.ts` | `agent_task` catalog entry (SENSITIVE), `isSafeWorkspacePath`, `agent_output` verify mode |
| `bot/src/index.ts` | SYSTEM_PROMPT agent guidance; `POST /device/heartbeat` (keeps long runs from stale-claim recovery) |
| `bot/tests/agent.test.ts` | 27 tests: catalog, path guard, validation, verification contract, approval prompt |
| `desktop/src/opencode.ts` | **AgentAdapter #1**: `buildArgs`, NDJSON collector, `splitVerification`, `runCommand` (timeout), `resolveExecutable` (Windows npm-shim → real exe/js) |
| `desktop/src/executor.ts` | `agent_task` executor: cwd confinement, before/after `snapshotDir` + `diffSnapshots` |
| `desktop/tests/opencode.test.ts` | 25 tests incl. real stub-process spawn/timeout and shim parsing |
| `desktop/tests/executor.test.ts` | +7 agent tests (fake runner injection, escape refusal, evidence paths) |

## The AgentAdapter interface

One seam, many agents (per assessment §8): anything that can run
`prompt → { ok, session_id, summary, verification, steps, ms }` plugs into
`ExecContext.agent`. The OpenCode adapter is the first implementation;
OpenMausBot (MCP/CLI) and others slot in later without touching the ledger.

OpenCode invocation: `opencode run --format json --archived --auto <prompt+VERIFICATION instruction>`
— NDJSON events give session id + final text; `--auto` approves *inside* the
run because ORBIT's approval gate already authorized it; `--archived` keeps
scripted runs out of the interactive session list.

## Verification contract (`agent_output`)

Success requires **all four**, checked server-side before COMPLETED:

| Field | Meaning | If missing |
|---|---|---|
| `session_id` | which agent session ran | FAILED — nothing to attribute |
| `summary` | what it did | FAILED |
| `changed_files` | **observed** workspace diff (snapshot before/after), not agent-claimed | FAILED |
| `verification` | the agent's final `VERIFICATION:` line (what it checked + PASS/FAIL) | FAILED — "refusing to claim success" |

The adapter appends a standing instruction to every prompt requiring a final
`VERIFICATION:` line. No verification line → no COMPLETED, ever.

## Security decisions

- **Approval gate unchanged.** `agent_task` is SENSITIVE in the closed
  catalog: it cannot run without `/approve` bound to the exact prompt+cwd.
- **cwd confinement.** Server validates (`isSafeWorkspacePath`: no absolute,
  drive letters, UNC, `..`, null bytes) AND the executor re-resolves with
  `resolveInRoot` — double-checked on both sides.
- **No shell anywhere still holds.** The agent runs under opencode's own
  permission system (observed live: shell was denied, file write allowed);
  ORBIT never constructs a shell command. `run_script` remains registry-bound.
- **Observed evidence.** `changed_files` comes from ORBIT's own
  before/after filesystem snapshot (skips `.git`/`node_modules`, capped at
  2000 files) — the agent cannot inflate its own report.
- **Windows resolver.** npm installs expose `.cmd` shims that `spawn`
  cannot execute (ENOENT, found in E2E) — `resolveExecutable` parses the
  shim to the real `.exe`/`.js` target; unit-tested.
- **Heartbeats.** The daemon pings `/device/heartbeat` every 30s while a
  task executes, so multi-minute agent runs are never mistaken for dead
  claims; a genuinely dead device still stops pinging and is recovered
  (requeue → FAILED after 3 attempts).
- **Hard timeout.** Runs are killed at `agent.timeout_s` (default 1800s);
  a timeout reports `ok:false` → task FAILED with the timeout in the error.

## E2E results (live, 2026-12-07)

| Test | Result |
|---|---|
| Create `agent_task` → approval prompt with exact prompt+cwd | ✅ `orbit-task-0008/0010` |
| `/approve` → claim → opencode run → verify → COMPLETED | ✅ `orbit-task-0010`, session `ses_db0622652ffe…`, 4 steps, 11.7s |
| File evidence | ✅ `agenttest/hello.txt` = `ORBIT-AGENT-OK` on disk; `changed_files: ["agenttest/hello.txt"]` |
| Verification line present + relayed in audit | ✅ `Read back hello.txt — … PASS` |
| Stale agent process (old build) → honest FAILED | ✅ `orbit-task-0008` "unknown action" (spawn bug found & fixed) |
| Missing binary → honest FAILED | ✅ `orbit-task-0009` "spawn opencode ENOENT" (shim bug found & fixed) |
| Heartbeat endpoint: 401 bad token / ok:false non-running | ✅ |
| Post-deploy regression (`system_info` cycle) | ✅ `orbit-task-0011` COMPLETED |

## Release plan

1. `npx tsc --noEmit` + `npx vitest run` in `bot/` and `desktop/` — green
2. `npx wrangler deploy` from `orbit-v4/bot` — **no migration** (catalog + code only)
3. `npm run build` in `desktop/`; `.\start-agent.ps1` (restarts, single instance)
4. E2E matrix above
5. Commit + tag `v4-phase3`

## Rollback plan

- **Code:** `cd orbit-v3/bot && npx wrangler deploy` (or `git revert` the
  phase commit). No schema was added — nothing to drop.
- **Data:** tasks rows are inert history; existing tasks keep their states.
- **Agent:** `.\start-agent.ps1 -Stop`; older agent builds simply don't know
  `agent_task` and report it as unknown (verified live) — the server marks
  the task FAILED instead of hanging.
- **Desktop config:** remove the optional `agent` block from
  `~/.orbit/device.json` to disable adapter runs entirely.

## Out of scope (later phases)

Watchtower monitoring (Phase 4); n8n/GitHub automation (Phase 5);
voice-first desktop (Phase 6); additional adapters behind the same interface.

**OpenMausBot repo audit — completed 2026-12-09:** Apache-2.0,
TypeScript/Electron; integration surfaces are a **stdio MCP server** and a
**headless CLI** (`openmausbot run … --json`); approvals are deliberately
*not* exposed via MCP (they stay in its UI); its driver-per-agent pattern
(unknown driver degrades to "unavailable", never crashes) is worth copying.
The adapter itself is deferred: the tool is not installed on this machine,
so it cannot be end-to-end-tested — and untested features are not shipped.
`AgentAdapter` accepts it without interface changes once it is installed.
