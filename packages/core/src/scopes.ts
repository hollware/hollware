/**
 * The scopes a token carries. An operation asks for scopes, never for a role: what a token may
 * do is its own scopes intersected with those of its user's role. A broad scope implies the fine
 * scopes of its primitives (`IMPLIED`), so a token may hold one primitive alone.
 */
export const SCOPES = [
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

export type Scope = (typeof SCOPES)[number]

/** Whether a value is one of the scopes. */
export function isScope(value: unknown): value is Scope {
  return SCOPES.some((scope) => scope === value)
}

/**
 * What each broad scope implies. An implication is never removed: a token made before a scope
 * existed keeps doing what it did through it.
 */
export const IMPLIED: Readonly<Partial<Record<Scope, readonly Scope[]>>> = {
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

/**
 * The scopes with those they imply: a token made before the review scopes existed reads reviews
 * with `content:read` and comments on them with `content:write`, and one made before the fine
 * scopes writes entries, changesets, menus, layouts and media with `content:write`.
 */
export function withImplied(scopes: readonly Scope[]): Scope[] {
  const all = new Set<Scope>(scopes)
  for (const scope of scopes) for (const implied of IMPLIED[scope] ?? []) all.add(implied)
  return SCOPES.filter((scope) => all.has(scope))
}

/** The most an agent's subscription may ask for: the scopes of an author. */
export const AGENT_SCOPE_CEILING: readonly Scope[] = [
  'content:read',
  'content:write',
  'review:read',
  'review:comment',
  'entries:write',
  'changesets:write',
  'menus:manage',
  'layouts:manage',
  'media:write',
]

/**
 * What a delegation grant may hold: it writes entries, in ChangeSets or not, and reads what it
 * writes. It never publishes, uploads, sets a menu or changes the definition of the site.
 */
export const GRANT_SCOPES: readonly Scope[] = [
  'content:read',
  'review:read',
  'entries:write',
  'changesets:write',
]

/**
 * What a grant for the review of one ChangeSet may hold: it reads that ChangeSet and records
 * evidence on it, and writes, approves or publishes nothing.
 */
export const CHANGESET_REVIEW_SCOPES: readonly Scope[] = [
  'content:read',
  'review:read',
  'review:comment',
]

/** What an agent's subscription gets when it names no scopes: it reads and comments, nothing more. */
export const AGENT_DEFAULT_SCOPES: readonly Scope[] = [
  'content:read',
  'review:read',
  'review:comment',
]
