import type { GrantQuery, GrantRecord, StoredGrant } from '../ports.ts'
import { grantInsert } from '../site/stamp.ts'
import type { D1Like } from './d1.ts'

interface GrantRow {
  readonly id: string
  readonly kind: GrantRecord['kind']
  readonly agent_user_id: string
  readonly agent: string
  readonly issued_by: string | null
  readonly intent: string | null
  readonly scopes: string
  readonly collections: string | null
  readonly paths: string | null
  readonly expires_at: string
  readonly max_operations: number | null
  readonly max_revisions: number | null
  readonly max_bytes: number | null
  readonly used_operations: number
  readonly used_revisions: number
  readonly used_bytes: number
  readonly revoked_at: string | null
  readonly changeset_id: string | null
  readonly review_id: string | null
  readonly generation: number | null
  readonly changeset_hash: string | null
  readonly created_at: string
}

const COLUMNS = `id, kind, agent_user_id, agent, issued_by, intent, scopes, collections, paths,
  expires_at, max_operations, max_revisions, max_bytes, used_operations, used_revisions, used_bytes,
  revoked_at, changeset_id, review_id, generation, changeset_hash, created_at`

function listOf(text: string | null): string[] | null {
  return text === null ? null : JSON.parse(text)
}

function toGrant(row: GrantRow): StoredGrant {
  return {
    id: row.id,
    kind: row.kind,
    agentUserId: row.agent_user_id,
    agent: row.agent,
    issuedBy: row.issued_by,
    intent: row.intent,
    scopes: JSON.parse(row.scopes),
    collections: listOf(row.collections),
    paths: listOf(row.paths),
    expiresAt: row.expires_at,
    budget: { operations: row.max_operations, revisions: row.max_revisions, bytes: row.max_bytes },
    issuedAt: row.created_at,
    ...(row.changeset_id === null ||
    row.review_id === null ||
    row.generation === null ||
    row.changeset_hash === null
      ? {}
      : {
          target: {
            changeset: row.changeset_id,
            review: row.review_id,
            generation: row.generation,
            hash: row.changeset_hash,
          },
        }),
    revokedAt: row.revoked_at,
    used: {
      operations: row.used_operations,
      revisions: row.used_revisions,
      bytes: row.used_bytes,
    },
  }
}

export async function recordGrant(db: D1Like, site: string, grant: GrantRecord): Promise<void> {
  const { query, params } = grantInsert(site, grant, '')
  await db.batch([db.prepare(query).bind(...params)])
}

export async function listGrants(
  db: D1Like,
  site: string,
  query: GrantQuery,
): Promise<StoredGrant[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM grants WHERE site_id = ?1 AND (?2 IS NULL OR id = ?2)
        AND (?3 IS NULL OR issued_by = ?3)
        AND (?4 IS NULL OR (revoked_at IS NULL AND expires_at > ?4))
        ORDER BY created_at DESC, id DESC`,
    )
    .bind(site, query.id, query.issuedBy, query.activeAt)
    .all<GrantRow>()
  return results.map(toGrant)
}

export async function revokeGrant(
  db: D1Like,
  site: string,
  id: string,
  at: string,
): Promise<StoredGrant | null> {
  const [found] = await listGrants(db, site, { id, issuedBy: null, activeAt: null })
  if (found === undefined) return null
  await db.batch([
    db
      .prepare(
        `UPDATE grants SET revoked_at = coalesce(revoked_at, ?3), updated_at = ?3
          WHERE site_id = ?1 AND id = ?2`,
      )
      .bind(site, id, at),
  ])
  return found
}
