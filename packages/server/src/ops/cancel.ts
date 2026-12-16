import { HollwareError, OPERATIONS, withImplied } from '@hollware/core'
import type { StoredOperation } from '../ports.ts'
import type { OperationContext, OperationHandler } from './types.ts'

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

export function mayFollow(found: StoredOperation, principal: Principal): boolean {
  const spec = OPERATIONS.find((operation) => operation.name === found.name)
  const held = withImplied(principal.scopes)
  if (spec === undefined || !spec.scopes.every((scope) => held.includes(scope))) return false
  return ranIt(found, principal) || held.includes('site:owner')
}

export const cancelOperation: OperationHandler<'cancel_operation'> = async (input, context) => {
  const site = context.site.key
  const found = await context.store.findOperation(site, { id: input.id })
  if (found === null) return { outcome: 'not_found' }
  if (!mayFollow(found, context.principal)) {
    throw new HollwareError(
      'insufficient_scope',
      `Only who ran ${found.name}, with the scopes it needs, or someone with site:owner may cancel it.`,
      'Cancel it with the token or app that ran it, or ask an owner of the site.',
    )
  }
  const asked = await context.store.cancelJob(site, found.id, context.clock.now().toISOString())
  if (asked === 'none') return { outcome: 'not_cancellable', state: found.state }
  if (asked === 'requested') await context.structure?.wake?.(site)
  const now = await context.store.findOperation(site, { id: found.id })
  return {
    outcome: asked === 'requested' ? 'cancelling' : 'finished',
    state: now?.state ?? found.state,
  }
}
