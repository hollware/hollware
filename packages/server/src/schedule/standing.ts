import type { Scope } from '@hollware/core'
import { effectiveScopes, ROLE_SCOPES, ROLES } from '../auth/roles.ts'
import { hasExpired, parseTokenScopes } from '../auth/token-check.ts'
import { isAdminClient } from '../oauth/admin.ts'
import { markedAdmin, memberOf, openSince, siteOf, type SignIns } from '../oauth/grants.ts'
import type { Actor } from '../ports.ts'

export async function scopesNow(
  bindings: { readonly db: D1Database; readonly kv: KVNamespace | undefined },
  actor: Actor,
  site: string,
  now: Date,
  askedAt: string,
): Promise<readonly Scope[]> {
  const member = await memberOf(bindings.db, site, actor.userId)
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
  const since = signIns.adminSince
  let known: Promise<boolean> | undefined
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
      if (!openSince(grant.metadata, signIns.since)) continue
      if (
        since !== null &&
        (askedAt < since || !openSince(grant.metadata, since)) &&
        (markedAdmin(grant) || (await (known ??= isAdminClient(db, kv, userId, clientId))))
      )
        continue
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
