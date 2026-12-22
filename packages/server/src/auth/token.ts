import {
  hashPersonalToken,
  isAgentGrant,
  isPersonalToken,
  isReadToken,
  type Scope,
} from '@hollware/core'
import { checkAgentGrant } from './grant.ts'
import { effectiveScopes } from './roles.ts'
import {
  hasExpired,
  parseTokenScopes,
  type TokenCheck,
  type TokenCheckOptions,
} from './token-check.ts'
import type { TokenBounds } from './types.ts'

const TOUCH_INTERVAL_MS = 60 * 60 * 1000

const LOOKUP = `SELECT t.id AS token_id, t.site_id AS site_id, t.user_id AS user_id,
    t.kind AS kind, t.scopes AS scopes, t.expires_at AS expires_at, t.revoked_at AS revoked_at,
    t.last_used_at AS last_used_at, t.bounds AS bounds, m.role AS role
  FROM tokens AS t JOIN members AS m ON m.user_id = t.user_id AND m.site_id = t.site_id
  WHERE t.hash = ?1`

interface TokenRow {
  readonly token_id: string
  readonly site_id: string
  readonly user_id: string
  readonly kind: string
  readonly scopes: string
  readonly expires_at: string | null
  readonly revoked_at: string | null
  readonly last_used_at: string | null
  readonly bounds: string | null
  readonly role: string
}

const BOUNDED_SCOPES: readonly Scope[] = [
  'content:read',
  'content:write',
  'entries:write',
  'changesets:write',
]

const listed = (value: unknown): value is string[] | null =>
  value === null ||
  (Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === 'string'))

function parseTokenBounds(json: string): { bounds: TokenBounds; scopes: string } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  const { collections = null, paths = null, changeset = null, scopes } = Object(parsed)
  if (!listed(collections) || !listed(paths) || !Array.isArray(scopes)) return null
  if (changeset !== null && typeof changeset !== 'string') return null
  if (collections === null && paths === null && changeset === null) return null
  return { bounds: { collections, paths, changeset }, scopes: JSON.stringify(scopes) }
}

function anHourBefore(now: Date): string {
  return new Date(now.getTime() - TOUCH_INTERVAL_MS).toISOString()
}

export async function recordTokenUse(
  db: D1Database,
  token: { readonly id: string; readonly site: string },
  now: Date,
): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE tokens SET last_used_at = ?1, updated_at = ?1
          WHERE id = ?2 AND site_id = ?3 AND (last_used_at IS NULL OR last_used_at < ?4)`,
      )
      .bind(now.toISOString(), token.id, token.site, anHourBefore(now))
      .run()
  } catch (error) {
    console.error('hollware: could not record the last use of a token', error)
  }
}

export async function checkPersonalToken(
  db: D1Database,
  token: string,
  options: TokenCheckOptions,
): Promise<TokenCheck> {
  if (isAgentGrant(token)) {
    return checkAgentGrant(db, token, options)
  }
  const kind = isPersonalToken(token) ? 'personal' : isReadToken(token) ? 'read' : null
  if (kind === null) return { ok: false, reason: 'unknown' }
  const row = await db
    .prepare(LOOKUP)
    .bind(await hashPersonalToken(token))
    .first<TokenRow>()
  if (row === null || row.kind !== kind || !options.sites.has(row.site_id)) {
    return { ok: false, reason: 'unknown' }
  }
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' }
  if (hasExpired(row.expires_at, options.now)) return { ok: false, reason: 'expired' }
  const bounded = row.bounds === null ? null : parseTokenBounds(row.bounds)
  if (row.bounds !== null && (bounded === null || kind === 'read')) {
    return { ok: false, reason: 'revoked' }
  }
  const recent = row.last_used_at !== null && row.last_used_at >= anHourBefore(options.now)
  const scopes = effectiveScopes(row.role, parseTokenScopes(bounded?.scopes ?? row.scopes))
  const identity = { userId: row.user_id, tokenId: row.token_id, site: row.site_id }
  return {
    ok: true,
    principal:
      kind === 'read'
        ? { kind: 'read', ...identity, scopes: scopes.filter((scope) => scope === 'content:read') }
        : bounded === null
          ? { kind: 'token', ...identity, scopes }
          : {
              kind: 'token',
              ...identity,
              scopes: scopes.filter((scope) => BOUNDED_SCOPES.includes(scope)),
              bounds: bounded.bounds,
            },
    touch: recent ? null : recordTokenUse(db, { id: row.token_id, site: row.site_id }, options.now),
  }
}
