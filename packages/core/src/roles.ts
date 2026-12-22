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

/** Why Hollware refuses a bounded token: its stored bounds, its member's role, or no member. */
export type BoundedRefusal = 'bounds' | 'role' | 'member'

/**
 * What Hollware grants a bounded token held by a member of `role`, from its `bounds` column and
 * its `kind`: the scopes its bounds store, with those they imply, that are bounded scopes and
 * that the role allows. Else why it refuses the token: `bounds` when `parseTokenBounds` refuses
 * them or they store no bounded scope, `member` when its user is no member of the site, `role`
 * when the member's role is no role or allows none of them. A token without bounds gets `null`,
 * `member` when its user is no member, or `role` when the member's role is no role.
 */
export function boundedGrant(
  json: string | null,
  kind: string,
  role: string | null,
): BoundedGrant | BoundedRefusal | null {
  if (json === null) return role === null ? 'member' : isRole(role) ? null : 'role'
  const stored = parseTokenBounds(json, kind)
  const bounded = withImplied(stored?.scopes.filter(isScope) ?? []).filter((scope) =>
    BOUNDED_SCOPES.includes(scope),
  )
  if (stored === null || bounded.length === 0) return 'bounds'
  if (role === null) return 'member'
  if (!isRole(role)) return 'role'
  const scopes = ROLE_SCOPES[role].filter((scope) => bounded.includes(scope))
  return scopes.length === 0 ? 'role' : { bounds: stored.bounds, scopes }
}
