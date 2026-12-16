import { HollwareError, OPERATIONS } from '@hollware/core'
import { mayFollow } from './follow.ts'
import type { OperationHandler } from './types.ts'

export const cancelOperation: OperationHandler<'cancel_operation'> = async (input, context) => {
  const site = context.site.key
  const found = await context.store.findOperation(site, { id: input.id })
  if (found === null) return { outcome: 'not_found' }
  const spec = OPERATIONS.find((operation) => operation.name === found.name)
  if (!mayFollow(found, spec, context.principal)) {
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
