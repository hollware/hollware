import { withImplied, type Operation } from '@hollware/core'
import type { StoredOperation } from '../ports.ts'
import type { OperationContext } from './types.ts'

type Principal = OperationContext['principal']

export function ranIt(found: StoredOperation, principal: Principal): boolean {
  const { actor } = found
  if (principal.kind === 'token') {
    return actor.kind === 'token' && actor.tokenId === principal.tokenId
  }
  if (principal.kind === 'oauth') {
    return (
      actor.kind === 'oauth_client' &&
      actor.userId === principal.userId &&
      actor.meta?.['oauthClient'] === principal.clientId
    )
  }
  return false
}

export function mayReadAnswer(
  found: StoredOperation,
  spec: Operation | undefined,
  principal: Principal,
): boolean {
  const held = withImplied(principal.scopes)
  if (ranIt(found, principal)) return true
  if (principal.kind === 'token' && (principal.agent?.review ?? null) !== null) return false
  if (held.includes('site:owner')) return true
  if (spec === undefined || spec.ownAnswer === true) return false
  return spec.scopes.every((scope) => held.includes(scope))
}

export function mayFollow(
  found: StoredOperation,
  spec: Operation | undefined,
  principal: Principal,
): boolean {
  const held = withImplied(principal.scopes)
  if (spec === undefined || !spec.scopes.every((scope) => held.includes(scope))) return false
  return ranIt(found, principal) || held.includes('site:owner')
}
