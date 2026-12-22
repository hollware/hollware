import { AGENT_SCOPE_CEILING, IMPLIED, isScope, SCOPES, withImplied } from '@hollware/core'

export const TOKEN_SCOPES: readonly string[] = SCOPES

export const FINE_SCOPES: readonly string[] = [
  'entries:write',
  'changesets:write',
  'menus:manage',
  'layouts:manage',
  'media:write',
  'versions:manage',
  'analytics:manage',
  'webhooks:manage',
]

export interface TokenForm {
  readonly label: string
  readonly read: boolean
  readonly scopes: readonly string[]
  readonly days: number | undefined
  readonly until?: string
  readonly never: boolean
  readonly member?: string | null
}

export interface TokenRequest {
  readonly label: string
  readonly kind?: 'read'
  readonly scopes?: readonly string[]
  readonly expiresInDays?: number | null
  readonly expiresAt?: string
  readonly member?: string
}

export function scopesFor(member: string | null | undefined): readonly string[] {
  return member ? AGENT_SCOPE_CEILING : TOKEN_SCOPES
}

export function scopeGroups(member: string | null | undefined): {
  readonly broad: readonly string[]
  readonly fine: readonly string[]
} {
  const all = scopesFor(member)
  return {
    broad: all.filter((scope) => !FINE_SCOPES.includes(scope)),
    fine: all.filter((scope) => FINE_SCOPES.includes(scope)),
  }
}

export function chooseScope<Chosen extends string>(
  chosen: readonly Chosen[],
  scope: Chosen,
  on: boolean,
): Chosen[] {
  if (!on) return chosen.filter((one) => one !== scope)
  const implied = (broad: string): readonly string[] =>
    isScope(broad) ? (IMPLIED[broad] ?? []) : []
  const fine = (one: string) => FINE_SCOPES.includes(one)
  const replaced = chosen.filter(
    (one) =>
      one !== scope &&
      !(fine(scope) && implied(one).includes(scope)) &&
      !(fine(one) && implied(scope).includes(one)),
  )
  return [...replaced, scope]
}

export function grantedBy(chosen: readonly string[]): readonly string[] {
  return withImplied(chosen.filter(isScope))
}

export type TokenRefusal = 'bounds' | 'role' | 'member'

export function tokenState(
  token: {
    readonly revokedAt: string | null
    readonly expiresAt?: string | null
    readonly refused?: boolean
  },
  now: Date,
): 'revoked' | 'expired' | 'refused' | 'live' {
  if (token.revokedAt !== null) return 'revoked'
  if (typeof token.expiresAt === 'string') {
    const instant = Date.parse(token.expiresAt)
    if (Number.isNaN(instant) || instant <= now.getTime()) return 'expired'
  }
  return token.refused === true ? 'refused' : 'live'
}

export function refusalOf(token: { readonly refusal?: TokenRefusal | null }): TokenRefusal {
  return token.refusal ?? 'bounds'
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

export function tokenRequest(form: TokenForm): TokenRequest {
  const member = form.member ? form.member : undefined
  const read = form.read && member === undefined
  const until = form.until ?? ''
  const expiry =
    form.never && !read
      ? { expiresInDays: null }
      : DAY.test(until)
        ? { expiresAt: `${until}T00:00:00.000Z` }
        : typeof form.days === 'number' && Number.isInteger(form.days) && form.days > 0
          ? { expiresInDays: form.days }
          : {}
  const allowed = scopesFor(member)
  return {
    label: form.label,
    ...(read
      ? { kind: 'read' as const }
      : { scopes: form.scopes.filter((scope) => allowed.includes(scope)) }),
    ...expiry,
    ...(member === undefined ? {} : { member }),
  }
}
