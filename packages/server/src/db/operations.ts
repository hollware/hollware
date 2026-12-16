import { HollwareError } from '@hollware/core'
import type {
  Actor,
  Clock,
  CopyProgress,
  OperationRecord,
  OperationState,
  RunIdentity,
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

const RECORD = `id, key, name, args_hash, state, outcome, actor_user_id, run, parent_operation_id,
  on_behalf_of, agent_id, claims, grant_id, result_hash, created_at, updated_at`

interface RecordRow {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly args_hash: string
  readonly state: OperationState
  readonly outcome: string | null
  readonly actor_user_id: string
  readonly run: string | null
  readonly parent_operation_id: string | null
  readonly on_behalf_of: string | null
  readonly agent_id: string | null
  readonly claims: string | null
  readonly grant_id: string | null
  readonly result_hash: string | null
  readonly created_at: string
  readonly updated_at: string
}

interface ActorRow {
  readonly actor_kind: Actor['kind']
  readonly actor_token_id: string | null
  readonly actor_meta: string | null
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
    identity: {
      run: row.run,
      parent: row.parent_operation_id,
      onBehalfOf: row.on_behalf_of,
      agent: row.agent_id,
      claims: row.claims === null ? [] : JSON.parse(row.claims),
    },
    grant: row.grant_id,
    resultHash: row.result_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function claimsOf(identity: RunIdentity): string | null {
  const { claims = [] } = identity
  return claims.length === 0 ? null : JSON.stringify(claims)
}

export async function findOperation(
  db: D1Like,
  site: string,
  ref: { readonly id: string } | { readonly key: string },
): Promise<StoredOperation | null> {
  const row = await db
    .prepare(
      `SELECT ${RECORD}, result, actor_kind, actor_token_id, actor_meta FROM operations
        WHERE site_id = ?1 AND ${'id' in ref ? 'id = ?2' : 'key = ?2 AND retired_at IS NULL'}`,
    )
    .bind(site, 'id' in ref ? ref.id : ref.key)
    .first<RecordRow & ActorRow & { readonly result: string | null }>()
  if (row === null) return null
  return {
    ...toRecord(row),
    result: row.result === null ? null : JSON.parse(row.result),
    actor: {
      kind: row.actor_kind,
      userId: row.actor_user_id,
      tokenId: row.actor_token_id,
      meta: row.actor_meta === null ? null : JSON.parse(row.actor_meta),
    },
  }
}

export async function listOperations(
  db: D1Like,
  site: string,
  query: {
    readonly limit: number
    readonly cursor: string | null
    readonly name: string | null
    readonly run: string | null
  },
): Promise<OperationRecord[]> {
  const { run } = query
  const { results } = await db
    .prepare(
      `SELECT ${RECORD} FROM operations WHERE site_id = ?1 ${run === null ? '' : 'AND run = ?5 '}AND
        (?2 IS NULL OR id < ?2) AND (?3 IS NULL OR name = ?3) ORDER BY id DESC LIMIT ?4`,
    )
    .bind(site, query.cursor, query.name, query.limit, ...(run === null ? [] : [run]))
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
  const { actor, identity } = settled
  const [, written] = await db.batch([
    db
      .prepare(
        `UPDATE operations SET retired_at = ?4 WHERE site_id = ?1 AND key = ?2 AND id <> ?3
          AND state IN ('refused', 'failed') AND retired_at IS NULL`,
      )
      .bind(site, settled.key, settled.id, now),
    db
      .prepare(
        `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result, actor_kind,
            actor_user_id, actor_token_id, actor_meta, run, parent_operation_id, on_behalf_of, agent_id,
            claims, grant_id, result_hash, created_at, updated_at)
            SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?15, ?16, ?17, ?18, ?19, ?21, ?20, ?13, ?14
            WHERE NOT EXISTS (SELECT 1 FROM operations WHERE site_id = ?2 AND key = ?3 AND id <> ?1
              AND retired_at IS NULL)
            ON CONFLICT (id) DO UPDATE SET state = ?6, outcome = ?7, result = ?8, result_hash = ?20,
              updated_at = ?14
              WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE site_id = ?2 AND operation_id = ?1)`,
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
        identity.run,
        identity.parent,
        identity.onBehalfOf,
        identity.agent,
        claimsOf(identity),
        settled.resultHash ?? null,
        settled.grant?.id ?? null,
      ),
  ])
  return (written?.meta.changes ?? 0) > 0
}

export async function dropOperations(db: D1Like, site: string, now: Date): Promise<void> {
  const before = new Date(now.getTime() - OPERATION_RETENTION_DAYS * 86_400_000).toISOString()
  await db.batch([
    db.prepare('DELETE FROM operations WHERE site_id = ?1 AND created_at < ?2').bind(site, before),
    db
      .prepare(
        `DELETE FROM grants WHERE site_id = ?1 AND expires_at < ?2
          AND NOT EXISTS (SELECT 1 FROM operations WHERE site_id = ?1 AND grant_id = grants.id)
          AND NOT EXISTS (SELECT 1 FROM changeset_evidence
            WHERE site_id = ?1 AND producer_grant_id = grants.id)`,
      )
      .bind(site, now.toISOString()),
  ])
}

export async function copyProgress(
  db: D1Like,
  site: string,
  operation: string,
): Promise<CopyProgress | null> {
  const row = await db
    .prepare(
      `SELECT phase, done, total, state, attempts, cancel_requested_at FROM jobs
        WHERE site_id = ?1 AND operation_id = ?2`,
    )
    .bind(site, operation)
    .first<{
      phase: string
      done: number
      total: number | null
      state: CopyProgress['job']
      attempts: number
      cancel_requested_at: string | null
    }>()
  if (row === null) return null
  const phase = row.phase === 'redirects' || row.phase === 'finish' ? row.phase : 'entries'
  return {
    phase,
    copied: row.done,
    done: row.done,
    total: row.total,
    job: row.state,
    retries: row.attempts,
    cancelRequestedAt: row.cancel_requested_at,
  }
}

export async function copiesRunning(
  db: D1Like,
  site: string,
): Promise<ReadonlyMap<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT target, operation_id AS operation FROM jobs
        WHERE site_id = ?1 AND kind = 'content_version_copy' AND state = 'running'`,
    )
    .bind(site)
    .all<{ target: string; operation: string }>()
  return new Map(results.map((row) => [row.target, row.operation]))
}

export async function cancelJob(
  db: D1Like,
  site: string,
  operation: string,
  at: string,
): Promise<'requested' | 'ended' | 'none'> {
  const [, read] = await db.batch<{ state: string; ending: number; asked: string | null }>([
    db
      .prepare(
        `UPDATE jobs SET cancel_requested_at = coalesce(cancel_requested_at, ?3), next_run_at = NULL
          WHERE site_id = ?1 AND operation_id = ?2 AND state = 'running'
            AND NOT (phase = 'finish' AND cursor IS 'ready')`,
      )
      .bind(site, operation, at),
    db
      .prepare(
        `SELECT state, phase = 'finish' AND cursor IS 'ready' AS ending,
            cancel_requested_at AS asked
          FROM jobs WHERE site_id = ?1 AND operation_id = ?2`,
      )
      .bind(site, operation),
  ])
  const job = read?.results[0]
  if (job === undefined) return 'none'
  return job.state === 'running' && job.ending === 0 && job.asked !== null ? 'requested' : 'ended'
}
