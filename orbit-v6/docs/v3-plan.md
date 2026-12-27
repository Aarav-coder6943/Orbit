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
| 2 | Project intelligence: milestones, subtasks, next actions, honest progress, health/blockers | ✅ shipped 2026-12-06 |
| 3 | Mission mode: `/mission`, primary objective, inline buttons, execution UI | ✅ shipped 2026-12-06 |
| 4 | Intelligent follow-ups: due/nudge/reschedule, postponement detection, quiet hours, idempotent | ✅ shipped 2026-12-06 |
| 5 | Smart capture classification + personal analytics (measured vs estimated vs interpreted) | ✅ shipped 2026-12-06 |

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

## 4. Phases 2–5 — what shipped

### Phase 2 — Project intelligence (migration `0006_project_intel.sql`)

- `milestones` table + `records.milestone_id/parent_id/blocker` columns.
- Membership: a project's tracked items = commitments linked by `records.project`
  **or** `records.depends_on`.
- `projectProgress` returns **null** when nothing is tracked ("no tracked
  progress") — never a fabricated percentage; otherwise `done/total` over
  milestones + linked tasks.
- `projectHealth` priority rules: blocked → overdue → no-next-action → stalled
  (no update in 7d) → on-track. `nextAction` = highest-scoring open task.
- Tools: `add_milestone`, `update_milestone`, `project_detail`,
  `set_record_status` (closes records — v2 had no way to).
- `/projects` upgraded to health + honest progress + next action.

### Phase 3 — Mission mode (pure `src/mission.ts`)

- `buildMission` picks the primary objective = earliest-scheduled pending plan
  item (allocation already prioritised it); falls back to `rankFocus` top-5
  when no plan exists; auto-builds a plan on first `/mission`.
- Whole-day blocks surface as `DAY BLOCKED — <reason>` instead of "you're clear".
- Inline buttons: `m:done:<item>` (closes plan item **and** its commitment),
  `m:post:<item>` (postpones + appends a plan revision with reason),
  `m:refresh`. Progress = done/live items from the plan only.

### Phase 4 — Intelligent follow-ups (migration `0007_followups.sql`, pure `src/followups.ts`)

- `followups` ledger, `UNIQUE(target_id, kind, day)` → ≤1 nudge per target/day,
  one digest message/day, max 5 items, quiet hours 21:00–07:00 (wrapping).
- Selection priority: overdue → due today → drift (≥3 postponements) → stale
  (30d+ with no due date); items closed today are skipped.
- Fully deterministic — zero model calls. Runs with the 08:00 IST briefing
  (free-plan cap of 5 cron triggers/account), idempotent via `cron_runs`,
  manual `/internal/followups[&force=1]`.
- Replies: "done" / "not relevant" close the target via `set_record_status`.

### Phase 5 — Smart capture + analytics (migration `0008_capture_analytics.sql`, pure `src/analytics.ts`)

- `records.category` + `records.basis` (explicit|inferred);
  `plan_items.actual_minutes` for effort tracking.
- `validateCapture` **hard-blocks** `due_date`/`effort_minutes` when
  `basis=inferred` — inferred data can never become a deadline.
- `/stats` (deterministic, no model): planned vs completed, priority
  distribution (engine's own bands via shared `bandOfScore`), effort accuracy
  (only over estimate+actual pairs), completions by weekday, 7-day counters.
  Every figure measured; percent = null when nothing tracked.
- Weekly review now labels output `MEASURED` vs `INTERPRETATION (model)` so
  model prose is never mistaken for measurement.

### LLM budget

Everything above is deterministic and tested through key-protected
`/internal/*` endpoints. Model calls are limited to: chat tool-loop, briefings
(1/day), discovery (1/day), weekly review (1/week), and the NL closure tests
(Plan my day / project / milestone / capture / outcome replies — run once at
ship time).
