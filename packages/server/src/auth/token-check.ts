import { isScope, type Scope } from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import type { Principal } from './types.ts'

export type TokenRejection = 'unknown' | 'expired' | 'revoked'

export type TokenPrincipal = Extract<Principal, { readonly kind: 'token' | 'read' }>

export type TokenCheck =
  | {
      readonly ok: true
      readonly principal: TokenPrincipal
      readonly touch: Promise<void> | null
    }
  | { readonly ok: false; readonly reason: TokenRejection }

export interface TokenCheckOptions {
  readonly sites: ReadonlySet<string>
  readonly now: Date
  readonly contentOf: (site: string) => D1Like
}

export function parseTokenScopes(json: string): Scope[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((value): value is Scope => typeof value === 'string' && isScope(value))
}

export function hasExpired(expiresAt: string | null, now: Date): boolean {
  if (expiresAt === null) return false
  const instant = Date.parse(expiresAt)
  return Number.isNaN(instant) || instant <= now.getTime()
}
