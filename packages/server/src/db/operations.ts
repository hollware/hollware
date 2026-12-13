import { HollwareError } from '@hollware/core'
import type {
  Clock,
  OperationRecord,
  OperationState,
  SettledOperation,
  StoredOperation,
} from '../ports.ts'
import type { D1Like } from './d1.ts'

export const OPERATION_RETENTION_DAYS = 90

export function keyHeldBy(error: unknown, key: string): HollwareError | null {
  if (
    !(error instanceof Error) ||
    !error.message.includes('UNIQUE constraint failed: operations.')
  ) {
    return null
  }
  return new HollwareError(
    'conflict',
    `Another change holds the idempotencyKey ${key}.`,
    'Read it with get_operation and its key, then repeat it with the same key once it answered.',
  )
}

const RECORD = 'id, key, name, args_hash, state, outcome, actor_user_id, created_at, updated_at'

interface RecordRow {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly args_hash: string
  readonly state: OperationState
  readonly outcome: string | null
  readonly actor_user_id: string
  readonly created_at: string
  readonly updated_at: string
}

function toRecord(row: RecordRow): OperationRecord {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    argsHash: row.args_hash,
    state: row.state,
    outcome: row.outcome,
    actorUserId: row.actor_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function findOperation(
  db: D1Like,
  site: string,
  ref: { readonly id: string } | { readonly key: string },
): Promise<StoredOperation | null> {
  const row = await db
    .prepare(
      `SELECT ${RECORD}, result FROM operations WHERE site_id = ?1 AND ${'id' in ref ? 'id' : 'key'} = ?2`,
    )
    .bind(site, 'id' in ref ? ref.id : ref.key)
    .first<RecordRow & { readonly result: string | null }>()
  if (row === null) return null
  return { ...toRecord(row), result: row.result === null ? null : JSON.parse(row.result) }
}

export async function listOperations(
  db: D1Like,
  site: string,
  query: { readonly limit: number; readonly cursor: string | null; readonly name: string | null },
): Promise<OperationRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${RECORD} FROM operations WHERE site_id = ?1 AND (?2 IS NULL OR id < ?2)
        AND (?3 IS NULL OR name = ?3) ORDER BY id DESC LIMIT ?4`,
    )
    .bind(site, query.cursor, query.name, query.limit)
    .all<RecordRow>()
  return results.map(toRecord)
}

export async function settleOperation(
  db: D1Like,
  clock: Clock,
  site: string,
  settled: SettledOperation,
): Promise<boolean> {
  const now = clock.now().toISOString()
  const { actor } = settled
  const [, written] = await db.batch([
    db
      .prepare(
        "DELETE FROM operations WHERE site_id = ?1 AND key = ?2 AND id <> ?3 AND state IN ('refused', 'failed')",
      )
      .bind(site, settled.key, settled.id),
    db
      .prepare(
        `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind,
            actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
            SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
            WHERE NOT EXISTS (SELECT 1 FROM operations WHERE site_id = ?2 AND key = ?3 AND id <> ?1)
            ON CONFLICT (id) DO UPDATE SET state = ?6, outcome = ?7, result = ?8, updated_at = ?14`,
      )
      .bind(
        settled.id,
        site,
        settled.key,
        settled.name,
        settled.argsHash,
        settled.state,
        settled.outcome,
        JSON.stringify(settled.result),
        actor.kind,
        actor.userId,
        actor.tokenId,
        actor.meta === null ? null : JSON.stringify(actor.meta),
        settled.at,
        now,
      ),
  ])
  return (written?.meta.changes ?? 0) > 0
}

export async function dropOperations(db: D1Like, site: string, now: Date): Promise<void> {
  const before = new Date(now.getTime() - OPERATION_RETENTION_DAYS * 86_400_000).toISOString()
  await db
    .prepare('DELETE FROM operations WHERE site_id = ?1 AND created_at < ?2')
    .bind(site, before)
    .run()
}
