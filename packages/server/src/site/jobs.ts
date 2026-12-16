import type { D1Like } from '../db/d1.ts'

export const JOB_ATTEMPTS = 5
export const JOB_BACKOFF_MS = 5_000

const ERROR_LENGTH = 500

interface Due {
  readonly id: string
  readonly attempts: number
}

function dueJob(sql: SqlStorage, at: string): Due | null {
  const [row] = sql
    .exec<{ id: string; attempts: number }>(
      `SELECT id, attempts FROM jobs WHERE state = 'running'
        AND (next_run_at IS NULL OR next_run_at <= ?1) ORDER BY created_at, id LIMIT 1`,
      at,
    )
    .toArray()
  return row ?? null
}

function nextRun(sql: SqlStorage, now: Date): number | null {
  const { next } = sql
    .exec<{ next: string | null }>(
      "SELECT min(coalesce(next_run_at, ?1)) AS next FROM jobs WHERE state = 'running'",
      now.toISOString(),
    )
    .one()
  return next === null ? null : Math.max(Date.parse(next), now.getTime())
}

function backoffOf(attempts: number): number {
  return JOB_BACKOFF_MS * 2 ** Math.min(attempts, JOB_ATTEMPTS - 1)
}

export async function jobStep(
  storage: DurableObjectStorage,
  d1: D1Like,
  now: Date,
): Promise<number | null> {
  const at = now.toISOString()
  const job = dueJob(storage.sql, at)
  if (job === null) return nextRun(storage.sql, now)
  const { copyStep, failCopy } = await import('../versions/copy.ts')
  try {
    await copyStep(storage, d1, job.id, now)
    storage.sql.exec(
      `UPDATE jobs SET attempts = 0, next_run_at = NULL, last_error = NULL
        WHERE id = ?1 AND attempts > 0 AND state = 'running'`,
      job.id,
    )
  } catch (error) {
    const attempts = job.attempts + 1
    storage.transactionSync(() => {
      storage.sql.exec(
        'UPDATE jobs SET attempts = ?2, next_run_at = ?3, last_error = ?4, updated_at = ?5 WHERE id = ?1',
        job.id,
        attempts,
        new Date(now.getTime() + backoffOf(job.attempts)).toISOString(),
        String(error).slice(0, ERROR_LENGTH),
        at,
      )
      if (attempts >= JOB_ATTEMPTS) failCopy(storage.sql, job.id, now)
    })
  }
  return nextRun(storage.sql, now)
}
