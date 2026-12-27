// Cron run ledger (cron_runs): one row per (job, day), claimed before work
// starts so duplicate fires no-op. ORBIT 6.0 Stage 0 reworked failure
// handling: a failure now RECORDS `failed: …` instead of deleting the claim.
// The old releaseRun() deleted the row, which made missed briefings and
// discoveries invisible after the fact (Dec 20/21/24/25 briefing rows were
// missing for exactly that reason). A recorded failure still allows a
// same-day retry — claimRun clears failed rows before re-claiming — and
// force=1 keeps its take-over semantics.

/** Minimal D1 surface the ledger needs — keeps this module unit-testable. */
export interface CronDb {
  prepare(sql: string): {
    bind(...params: unknown[]): {
      run(): Promise<{ meta: { changes: number } }>;
    };
  };
}

const FAIL_PREFIX = "failed: ";
const FAIL_MAX = 160;

/** Normalise a failure reason into the stored `failed: …` result string. */
export function failResult(reason: string): string {
  const clean = reason.replace(/\s+/g, " ").trim() || "unknown error";
  return (FAIL_PREFIX + clean).slice(0, FAIL_MAX);
}

/**
 * Claim today's run for a job. Returns false when the job already completed
 * (or is in flight) this day. A previously recorded failure does NOT block —
 * it is cleared here so the retry can claim cleanly.
 */
export async function claimRun(db: CronDb, job: string, day: string, force = false): Promise<boolean> {
  if (force) {
    await db.prepare("DELETE FROM cron_runs WHERE job = ? AND day = ?").bind(job, day).run();
  } else {
    // Recorded failures don't block a retry (the old code deleted failures
    // outright, which hid every failure from cron_runs).
    await db
      .prepare("DELETE FROM cron_runs WHERE job = ? AND day = ? AND result LIKE 'failed:%'")
      .bind(job, day)
      .run();
  }
  const res = await db
    .prepare(
      "INSERT INTO cron_runs (job, day, ran_at, result) VALUES (?, ?, ?, 'running') ON CONFLICT (job, day) DO NOTHING",
    )
    .bind(job, day, new Date().toISOString())
    .run();
  return force || res.meta.changes > 0;
}

/**
 * Terminal failure: record WHY the run failed without unlocking a second
 * concurrent run (guarded on result='running' so a finished row can never
 * be clobbered back).
 */
export async function failRun(db: CronDb, job: string, day: string, reason: string): Promise<void> {
  await db
    .prepare("UPDATE cron_runs SET result = ? WHERE job = ? AND day = ? AND result = 'running'")
    .bind(failResult(reason), job, day)
    .run();
}

/** Terminal success (or a deliberate quiet/blocked outcome). */
export async function finishRun(db: CronDb, job: string, day: string, result: string): Promise<void> {
  await db
    .prepare("UPDATE cron_runs SET result = ? WHERE job = ? AND day = ?")
    .bind(result, job, day)
    .run();
}
