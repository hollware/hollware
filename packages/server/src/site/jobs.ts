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
      `SELECT id, attempts FROM jobs WHERE state = 'running' AND mirror_next_at IS NULL
        AND (next_run_at IS NULL OR next_run_at <= ?1) ORDER BY created_at, id LIMIT 1`,
      at,
    )
    .toArray()
  return row ?? null
}

function nextRun(sql: SqlStorage, now: Date): number | null {
  const { next } = sql
    .exec<{ next: string | null }>(
      "SELECT min(coalesce(next_run_at, ?1)) AS next FROM jobs WHERE state = 'running' AND mirror_next_at IS NULL",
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
  const { copyStep, failCopy, owedAt, settleMirrors, stopCopy } =
    await import('../versions/copy.ts')
  await settleMirrors(storage, d1, now)
  const job = dueJob(storage.sql, at)
  if (job === null) return earliest(nextRun(storage.sql, now), owedAt(storage, now))
  try {
    await copyStep(storage, d1, job.id, now)
    storage.sql.exec(
      `UPDATE jobs SET attempts = 0, next_run_at = NULL, last_error = NULL
        WHERE id = ?1 AND attempts > 0 AND state = 'running'`,
      job.id,
    )
  } catch (error) {
    const attempts = job.attempts + 1
    storage.sql.exec(
      'UPDATE jobs SET attempts = ?2, next_run_at = ?3, last_error = ?4, updated_at = ?5 WHERE id = ?1',
      job.id,
      attempts,
      new Date(now.getTime() + backoffOf(job.attempts)).toISOString(),
      String(error).slice(0, ERROR_LENGTH),
      at,
    )
    if (attempts >= JOB_ATTEMPTS) {
      try {
        storage.transactionSync(() => failCopy(storage, job.id, now))
      } catch {
        stopCopy(storage, job.id, now)
      }
    }
  }
  return earliest(nextRun(storage.sql, now), owedAt(storage, now))
}

function earliest(one: number | null, other: number | null): number | null {
  if (one === null) return other
  return other === null ? one : Math.min(one, other)
}
