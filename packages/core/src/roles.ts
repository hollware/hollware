import { isScope, withImplied, type Scope } from './scopes.ts'
import { parseTokenBounds, type StoredTokenBounds } from './tokens.ts'

export const ROLES = ['owner', 'admin', 'editor', 'author', 'reviewer'] as const

export type Role = (typeof ROLES)[number]

/** Whether a value is one of the roles a member of a site holds. */
export function isRole(value: string | null): value is Role {
  return ROLES.some((role) => role === value)
}

/** The scopes each role allows: a token never does more than its user's role in the site. */
export const ROLE_SCOPES: Readonly<Record<Role, readonly Scope[]>> = {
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

/** The scopes of a token held by a member of `role`: its own, with those they imply, that the role allows. */
export function effectiveScopes(role: string | null, tokenScopes: readonly Scope[]): Scope[] {
  if (!isRole(role)) return []
  const granted = withImplied(tokenScopes)
  return ROLE_SCOPES[role].filter((scope) => granted.includes(scope))
}

/** The most a bounded token may hold: it reads and writes entries and ChangeSets within its bounds. */
export const BOUNDED_SCOPES: readonly Scope[] = [
  'content:read',
  'content:write',
  'entries:write',
  'changesets:write',
]

/** What Hollware grants a bounded token: its bounds and the scopes it holds through them. */
export interface BoundedGrant {
  readonly bounds: StoredTokenBounds['bounds']
  readonly scopes: Scope[]
}

/**
 * What Hollware grants a bounded token held by a member of `role`, from its `bounds` column and
 * its `kind`: the scopes its bounds store, with those they imply, that are bounded scopes and
 * that the role allows. `null` when Hollware refuses the token: `parseTokenBounds` refuses its
 * bounds, or they grant no scope.
 */
export function boundedGrant(json: string, kind: string, role: string | null): BoundedGrant | null {
  const stored = parseTokenBounds(json, kind)
  const scopes = effectiveScopes(role, stored?.scopes.filter(isScope) ?? []).filter((scope) =>
    BOUNDED_SCOPES.includes(scope),
  )
  return stored === null || scopes.length === 0 ? null : { bounds: stored.bounds, scopes }
}
