import type { DatabaseSync } from 'node:sqlite'

const SCOPES = [
  'content:read',
  'content:write',
  'content:publish',
  'schema:admin',
  'site:owner',
  'review:read',
  'review:comment',
  'entries:write',
  'changesets:write',
  'menus:manage',
  'layouts:manage',
  'media:write',
  'versions:manage',
  'analytics:manage',
  'webhooks:manage',
] as const

type Scope = (typeof SCOPES)[number]

const IMPLIED: Readonly<Partial<Record<Scope, readonly Scope[]>>> = {
  'content:read': ['review:read'],
  'content:write': [
    'review:comment',
    'entries:write',
    'changesets:write',
    'menus:manage',
    'layouts:manage',
    'media:write',
  ],
  'schema:admin': ['versions:manage', 'analytics:manage', 'webhooks:manage'],
}

function isScope(value: string): value is Scope {
  return SCOPES.some((scope) => scope === value)
}

function withImplied(scopes: readonly Scope[]): Scope[] {
  const all = new Set<Scope>(scopes)
  for (const scope of scopes) for (const implied of IMPLIED[scope] ?? []) all.add(implied)
  return SCOPES.filter((scope) => all.has(scope))
}

const ROLE_SCOPES: Readonly<Record<string, readonly Scope[]>> = {
  owner: withImplied([
    'content:read',
    'content:write',
    'content:publish',
    'schema:admin',
    'site:owner',
    'review:read',
    'review:comment',
  ]),
  admin: withImplied([
    'content:read',
    'content:write',
    'content:publish',
    'schema:admin',
    'review:read',
    'review:comment',
  ]),
  editor: withImplied([
    'content:read',
    'content:write',
    'content:publish',
    'review:read',
    'review:comment',
  ]),
  author: withImplied(['content:read', 'content:write', 'review:read', 'review:comment']),
  reviewer: withImplied(['content:read', 'review:read', 'review:comment']),
}

function parseTokenScopes(json: string): Scope[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((value): value is Scope => typeof value === 'string' && isScope(value))
}

function effectiveScopes(role: string, tokenScopes: readonly Scope[]): Scope[] {
  const scopes = ROLE_SCOPES[role]
  if (scopes === undefined) return []
  const granted = withImplied(tokenScopes)
  return scopes.filter((scope) => granted.includes(scope))
}

const LOOKUP = `SELECT t.id AS token_id, t.site_id AS site_id, t.user_id AS user_id,
    t.kind AS kind, t.scopes AS scopes, t.expires_at AS expires_at, t.revoked_at AS revoked_at,
    t.last_used_at AS last_used_at, m.role AS role
  FROM tokens AS t JOIN members AS m ON m.user_id = t.user_id AND m.site_id = t.site_id
  WHERE t.hash = ?1`

export function scopesOfToken(db: DatabaseSync, hash: string): readonly string[] | null {
  const row = db.prepare(LOOKUP).get(hash)
  if (row === undefined) return null
  return effectiveScopes(String(row.role), parseTokenScopes(String(row.scopes)))
}

export function missingScopes(granted: readonly string[], required: readonly string[]): string[] {
  return required.filter((scope) => !granted.includes(scope))
}
