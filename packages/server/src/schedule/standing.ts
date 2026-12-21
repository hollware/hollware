import type { Scope } from '@hollware/core'
import { effectiveScopes, ROLE_SCOPES, ROLES } from '../auth/roles.ts'
import { hasExpired, parseTokenScopes } from '../auth/token.ts'
import { registeredClients } from '../oauth/admin.ts'
import {
  adminGrant,
  markedAdmin,
  openSince,
  sinceFor,
  siteOf,
  type SignIns,
} from '../oauth/grants.ts'
import type { Actor } from '../ports.ts'

export async function scopesNow(
  bindings: { readonly db: D1Database; readonly kv: KVNamespace | undefined },
  actor: Actor,
  site: string,
  now: Date,
  askedAt: string,
): Promise<readonly Scope[]> {
  const member = await bindings.db
    .prepare(
      `SELECT m.role, u.sign_ins_since AS since, u.admin_sign_ins_since AS adminSince
        FROM members AS m JOIN users AS u ON u.id = m.user_id
        WHERE m.user_id = ?1 AND m.site_id = ?2`,
    )
    .bind(actor.userId, site)
    .first<{ role: string; since: string | null; adminSince: string | null }>()
  if (member === null || (member.since !== null && askedAt < member.since)) return []
  if (actor.kind === 'oauth_client') {
    const client = actor.meta?.['oauthClient']
    if (typeof client !== 'string' || bindings.kv === undefined) return []
    const granted = await grantScopes(
      bindings.db,
      bindings.kv,
      actor.userId,
      client,
      site,
      member,
      askedAt,
    )
    return effectiveScopes(member.role, granted)
  }
  if (actor.tokenId === null) return []
  const token = await bindings.db
    .prepare(
      'SELECT scopes, expires_at, revoked_at FROM tokens WHERE id = ?1 AND site_id = ?2 AND user_id = ?3',
    )
    .bind(actor.tokenId, site, actor.userId)
    .first<{ scopes: string; expires_at: string | null; revoked_at: string | null }>()
  if (token === null || token.revoked_at !== null || hasExpired(token.expires_at, now)) return []
  return effectiveScopes(member.role, parseTokenScopes(token.scopes))
}

async function grantScopes(
  db: D1Database,
  kv: KVNamespace,
  userId: string,
  clientId: string,
  site: string,
  signIns: SignIns,
  askedAt: string,
): Promise<Scope[]> {
  const prefix = `grant:${userId}:`
  const scopes = new Set<string>()
  let known: Promise<ReadonlySet<string>> | undefined
  const admins = () => (known ??= registeredClients(db, kv, userId))
  let cursor: string | null = null
  do {
    const page: KVNamespaceListResult<unknown> = await kv.list({ prefix, cursor })
    for (const key of page.keys) {
      if (key.name.slice(prefix.length).includes(':')) continue
      const grant = await kv.get<{ clientId?: unknown; scope?: unknown; metadata?: unknown }>(
        key.name,
        'json',
      )
      if (grant === null || grant.clientId !== clientId) continue
      if (siteOf(grant.metadata) !== site) continue
      const since = signIns.adminSince
      const admin = since !== null && (markedAdmin(grant) || adminGrant(grant, await admins()))
      if (admin && askedAt < since) continue
      if (!openSince(grant.metadata, sinceFor(admin, signIns))) continue
      if (Array.isArray(grant.scope)) {
        for (const scope of grant.scope) if (typeof scope === 'string') scopes.add(scope)
      }
    }
    cursor = page.list_complete ? null : page.cursor
  } while (cursor !== null)
  return parseTokenScopes(JSON.stringify([...scopes]))
}

const ACTIVATING = ROLES.filter((role) => ROLE_SCOPES[role].includes('content:publish'))

export async function mayActivate(
  db: D1Database,
  site: string,
  userId: string,
  askedAt: string,
): Promise<boolean> {
  const roles = ACTIVATING.map((_, index) => `?${String(index + 4)}`).join(', ')
  const member = await db
    .prepare(
      `SELECT m.user_id FROM members AS m JOIN users AS u ON u.id = m.user_id
        WHERE m.site_id = ?1 AND m.user_id = ?2 AND m.role IN (${roles})
          AND (u.sign_ins_since IS NULL OR u.sign_ins_since <= ?3)
          AND (u.admin_sign_ins_since IS NULL OR u.admin_sign_ins_since <= ?3)`,
    )
    .bind(site, userId, askedAt, ...ACTIVATING)
    .first()
  return member !== null
}
