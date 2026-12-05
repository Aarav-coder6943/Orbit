# ORBIT 3.0 — Implementation Plan

**Mission:** evolve ORBIT from a system that *understands and tracks* life into
one that *helps execute* it. Less managing. More doing.

## 1. Repository audit (pre-implementation)

### Database (migrations 0001–0004, all applied to live D1)

| Table | Purpose | v3 relevance |
|---|---|---|
| `records` | captures / projects / commitments + priority columns (importance, effort, postpone_cost, depends_on, priority_score) | **core input** for planner, mission, follow-ups, analytics |
| `messages` | chat history | smart capture context |
| `interests` | tracked research topics | radar / analytics |
| `meta`, `counters` | config + id sequences | id generation for new entities |
| `schedules` | routines / events / availability | **fixed commitments + working window** for planner |
| `schedule_exceptions` | date overrides | day blocking, quiet logic |
| `operating_modes` | exams/holidays modes | planner context |
| `cron_runs` | idempotency ledger (job, day) | follow-up jobs must reuse this pattern |
| `memory` | facts/assumptions/suggestions | smart capture classification target |
| `decisions` | decision journal | analytics + weekly insights |

### Reusable services (no rebuild)

- `schedule.ts` — `occurrencesFor` (day expansion w/ exceptions), `activeMode`,
  validation. Planner consumes these directly.
- `views.ts` — `rankFocus` (explainable ranking) → planner task ordering.
- `priority.ts` — `scoreRecord` engine untouched.
- `index.ts` — `loadFocusData` (active commitments + projects + scores),
  `loadSchedules/Exceptions/Modes`, `dayContext`, `claimRun` idempotency,
  `sendText` (inline buttons), `nextId`, `/internal/view` debug endpoint.
- `time.ts` — IST helpers; all new dates go through these.

### Duplicate/conflict analysis

- `/today` "Do these next" is an *unordered* shortlist; `/plan` will be a
  *time-blocked schedule*. Both kept — different questions, no overlap in logic
  (planner reuses `rankFocus`, does not re-implement ranking).
- No existing time-block concept anywhere → no conflicting logic.
- Plans must never write to `schedules`/`records` — planner is read-only over
  both; only its own `plans`/`plan_items` tables are written.

### Dependency map

```
Phase 1 planner ── needs schedules + focus ranking (EXISTS) ── new: plans tables
Phase 2 projects ── needs records hierarchy (EXISTS: kind=project, depends_on)
Phase 3 mission ── REUSES Phase 1 plans (mission = a plan with a primary objective)
Phase 4 follow-ups ── needs commitments + cron_runs pattern (EXISTS)
Phase 5 capture+analytics ── needs all above event trails (plans/items/status
                              changes ARE the measured data for analytics)
```
Phase order is therefore correct: planner first (its data trail feeds analytics),
mission built on planner, follow-ups after mission semantics exist.

## 2. Phases

| Phase | Scope | Status |
|---|---|---|
| 1 | Adaptive day planner: free-block computation, deterministic allocation, versioned persistence, NL interaction, `/plan` | ✅ shipped 2026-12-05 |
| 2 | Project intelligence: milestones, subtasks, next actions, honest progress, health/blockers | ⬜ |
| 3 | Mission mode: `/mission`, primary objective, inline buttons, execution UI | ⬜ |
| 4 | Intelligent follow-ups: due/nudge/reschedule, postponement detection, quiet hours, idempotent | ⬜ |
| 5 | Smart capture classification + personal analytics (measured vs estimated vs interpreted) | ⬜ |

## 3. Phase 1 — Adaptive Day Planner architecture

### New tables (migration `0005_plans.sql`, additive only, reversible by DROP)

- `plans(id, date, version, status active|superseded, reason, window_start,
  window_end, source, created_at, UNIQUE(date, version))`
  — **versioning**: a revision never overwrites; it supersedes. Full history kept.
- `plan_items(id, plan_id, seq, kind task|fixed, record_id, title, start_time,
  end_time (NULL = unscheduled), effort, priority, band,
  status pending|done|postponed|skipped, note, timestamps)`
  — fixed schedule entries are snapshotted into the plan so the view is
  self-contained and history shows what the day looked like.

### Pure logic (`src/planner.ts`, unit-tested)

1. `computeFreeBlocks(window, fixed)` — working window minus timed fixed
   commitments; drops fragments < 20 min (unrealistic slots).
2. `allocateTasks(blocks, tasks)` — greedy first-fit in **priority order**
   (from `rankFocus`); tasks only placed when their effort fully fits;
   otherwise unscheduled with an honest reason (`needs 180m, largest remaining
   slot is 90m`). Missing effort → 30 min default **with a disclosed note**.
3. `buildPlan(...)` — orchestration: whole-day exceptions block the day;
   `from_time` clamps the window for "reorganise my remaining day".
4. `composePlanView(...)` — deterministic text: fixed → scheduled → completed →
   not scheduled → assumptions → progress. Never model-generated.

### Data flow

```
"Plan my day" → LLM tool plan_day
  ├─ read: occurrencesFor(day) → fixed items + availability window
  ├─ read: loadFocusData → rankFocus → task candidates (scores)
  ├─ read: existing active plan? → return it (idempotent, no duplicates)
  ├─ buildPlan (pure) → slots + unscheduled + assumptions
  └─ write: plans v1 + plan_items (only own tables)
"I couldn't complete X" → update_plan_item(status) then plan_day(revise, reason)
  → new version carries done/skipped items forward, re-places pending ones
"Reorganise remaining day" → plan_day(revise, from_time=now, reason)
```

### Interaction surface

- Tools: `plan_day`, `get_plan`, `update_plan_item`
- Command: `/plan` (deterministic, no model call)
- `/export` gains a Plans section; `scripts/backup.ps1` gains the two tables

### Guardrails (from spec)

- Planning is **read-only** over schedules/records — never silently modifies.
- Revisions require a recorded `reason`; versions are append-only.
- Window precedence: user-stated > availability schedule > default 08:00–22:00
  (default is *disclosed as an assumption* in the output, never silent).
- Single-user auth unchanged; IST everywhere; all inputs validated
  (`isValidDate`/`isValidTime`).
