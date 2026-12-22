import {
  AGENT_SCOPE_CEILING,
  CHANGESET_REVIEW_SCOPES,
  GRANT_SCOPES,
  hashPersonalToken,
  withImplied,
} from '@hollware/core'
import type { GrantBudget, GrantRecord } from '../ports.ts'
import { effectiveScopes, isRole, ROLE_SCOPES } from './roles.ts'
import {
  hasExpired,
  parseTokenScopes,
  type TokenCheck,
  type TokenCheckOptions,
} from './token-check.ts'

const LOOKUP = `SELECT g.id AS grant_id, g.site_id AS site_id, g.user_id AS user_id, g.agent AS agent,
    g.review_id AS review_id, g.scopes AS scopes, g.expires_at AS expires_at,
    g.revoked_at AS revoked_at, g.kind AS kind, g.issued_by AS issued_by, g.intent AS intent,
    g.limits AS limits, g.changeset_id AS changeset_id, g.generation AS generation,
    g.changeset_hash AS changeset_hash, g.snapshot AS snapshot, g.created_at AS created_at, m.role AS role, u.kind AS user_kind,
    i.role AS issuer_role
  FROM agent_grants AS g
  JOIN members AS m ON m.site_id = g.site_id AND m.user_id = g.user_id
    AND (g.member_id IS NULL OR m.id = g.member_id)
  JOIN users AS u ON u.id = g.user_id
  LEFT JOIN members AS i ON i.site_id = g.site_id AND i.id = g.issuer_member_id
    AND i.user_id = g.issued_by
  WHERE g.hash = ?1`

interface GrantRow {
  readonly grant_id: string
  readonly site_id: string
  readonly user_id: string
  readonly agent: string
  readonly review_id: string | null
  readonly scopes: string
  readonly expires_at: string
  readonly revoked_at: string | null
  readonly kind: GrantRecord['kind']
  readonly issued_by: string | null
  readonly intent: string | null
  readonly limits: string | null
  readonly changeset_id: string | null
  readonly generation: number | null
  readonly changeset_hash: string | null
  readonly snapshot: string | null
  readonly created_at: string
  readonly role: string
  readonly user_kind: string
  readonly issuer_role: string | null
}

interface GrantLimits {
  readonly collections?: readonly string[] | null
  readonly paths?: readonly string[] | null
  readonly budget: GrantBudget
}

const NO_LIMITS: GrantLimits = { budget: { operations: null, revisions: null, bytes: null } }

function limitsOf(row: GrantRow): GrantLimits {
  return row.limits === null ? NO_LIMITS : JSON.parse(row.limits)
}

function bounded(limits: GrantLimits): boolean {
  return (limits.collections ?? null) !== null || (limits.paths ?? null) !== null
}

function recordOf(row: GrantRow, limits: GrantLimits): GrantRecord {
  return {
    id: row.grant_id,
    kind: row.kind,
    agentUserId: row.user_id,
    agent: row.agent,
    issuedBy: row.issued_by,
    intent: row.intent,
    scopes: parseTokenScopes(row.scopes),
    expiresAt: row.expires_at,
    budget: limits.budget,
    issuedAt: row.created_at,
    ...(row.kind !== 'changeset_review' ||
    row.changeset_id === null ||
    row.review_id === null ||
    row.generation === null ||
    row.changeset_hash === null ||
    row.snapshot === null
      ? {}
      : {
          target: {
            changeset: row.changeset_id,
            review: row.review_id,
            generation: row.generation,
            hash: row.changeset_hash,
            snapshot: row.snapshot,
          },
        }),
  }
}

function scopesOf(row: GrantRow) {
  const held = effectiveScopes(row.role, parseTokenScopes(row.scopes))
  if (row.kind === 'event') return held
  const issuer = row.issuer_role !== null && isRole(row.issuer_role) ? row.issuer_role : null
  if (issuer === null) return []
  const ceiling = withImplied(AGENT_SCOPE_CEILING)
  const allowed = row.kind === 'changeset_review' ? CHANGESET_REVIEW_SCOPES : GRANT_SCOPES
  return held.filter(
    (scope) =>
      ROLE_SCOPES[issuer].includes(scope) && ceiling.includes(scope) && allowed.includes(scope),
  )
}

export async function checkAgentGrant(
  db: D1Database,
  token: string,
  options: TokenCheckOptions,
): Promise<TokenCheck> {
  const row = await db
    .prepare(LOOKUP)
    .bind(await hashPersonalToken(token))
    .first<GrantRow>()
  if (row === null || row.user_kind !== 'agent' || !options.sites.has(row.site_id)) {
    return { ok: false, reason: 'unknown' }
  }
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' }
  const limits = limitsOf(row)
  if (bounded(limits)) return { ok: false, reason: 'revoked' }
  if (row.kind !== 'event' && row.issuer_role === null) return { ok: false, reason: 'revoked' }
  if (row.kind === 'changeset_review') {
    if (row.snapshot === null) return { ok: false, reason: 'revoked' }
    const bound = await options
      .contentOf(row.site_id)
      .prepare(
        `SELECT 1 AS bound FROM changeset_reviews AS r
          JOIN changesets AS c ON c.id = r.changeset_id AND c.site_id = r.site_id
          WHERE r.site_id = ?1 AND r.id = ?2 AND r.changeset_id = ?3 AND r.status = 'pending'
            AND r.generation = ?4 AND r.hash = ?5 AND c.status = 'open' AND c.generation = ?4`,
      )
      .bind(row.site_id, row.review_id, row.changeset_id, row.generation, row.changeset_hash)
      .first<number>('bound')
    if (bound !== 1) return { ok: false, reason: 'revoked' }
  } else if (row.review_id !== null) {
    const status = await options
      .contentOf(row.site_id)
      .prepare('SELECT status FROM reviews WHERE site_id = ?1 AND id = ?2')
      .bind(row.site_id, row.review_id)
      .first<string>('status')
    if (status !== 'pending') return { ok: false, reason: 'revoked' }
  }
  if (hasExpired(row.expires_at, options.now)) return { ok: false, reason: 'expired' }
  return {
    ok: true,
    principal: {
      kind: 'token',
      userId: row.user_id,
      tokenId: row.grant_id,
      site: row.site_id,
      scopes: scopesOf(row),
      agent: {
        name: row.agent,
        review: row.kind === 'changeset_review' ? null : row.review_id,
        grant: recordOf(row, limits),
      },
    },
    touch: null,
  }
}
