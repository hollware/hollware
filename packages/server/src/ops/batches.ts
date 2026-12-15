import { HollwareError, newId } from '@hollware/core'
import type { OperationStamp, StoredOperation } from '../ports.ts'
import { actorOf } from './actor.ts'
import { authorityOf, digestOf, grantOf, identityOf } from './receipts.ts'
import type { OperationContext } from './types.ts'

export interface Manifest {
  readonly id: string
  readonly key: string
  readonly resumed: boolean
}

export const MANIFEST_OUTCOME = 'accepted'

function heldBy(prior: StoredOperation, stamp: OperationStamp): HollwareError | null {
  if (prior.state === 'running') {
    return new HollwareError(
      'conflict',
      `The idempotencyKey ${stamp.key} names a change that is still running.`,
      'Use a new idempotencyKey for the batch, or repeat it once that change answered.',
    )
  }
  if (
    authorityOf(prior.actor) !== authorityOf(stamp.actor) ||
    prior.grant !== (stamp.grant?.id ?? null)
  ) {
    return new HollwareError(
      'conflict',
      `The idempotencyKey ${stamp.key} names a change another principal made.`,
      'Use a new idempotencyKey for your batch: a key resumes only the batches of the token, app or grant that sent them.',
    )
  }
  if (prior.name !== stamp.name || prior.argsHash !== stamp.argsHash) {
    return new HollwareError(
      'conflict',
      `The idempotencyKey ${stamp.key} named another change: ${prior.name} with another input.`,
      'Use a new idempotencyKey for a new batch, or repeat the first one with the same change, patches and stopOnError.',
    )
  }
  return null
}

export async function claimManifest(
  context: OperationContext,
  name: string,
  key: string,
  input: Readonly<Record<string, unknown>>,
  result: Readonly<Record<string, unknown>>,
): Promise<Manifest> {
  const grant = grantOf(context)
  const stamp: OperationStamp = {
    id: newId('opn'),
    key,
    name,
    argsHash: await digestOf({ name, input }),
    actor: actorOf(context),
    identity: await identityOf(context),
    at: context.clock.now().toISOString(),
    ...(grant === undefined ? {} : { grant }),
  }
  const site = context.site.key
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prior = await context.store.findOperation(site, { key })
    if (prior !== null && prior.state !== 'refused' && prior.state !== 'failed') {
      const refusal = heldBy(prior, stamp)
      if (refusal !== null) throw refusal
      return { id: prior.id, key, resumed: true }
    }
    const recorded = await context.store.settleOperation(site, {
      ...stamp,
      state: 'succeeded',
      outcome: MANIFEST_OUTCOME,
      result: { ...result },
      resultHash: await digestOf(result),
    })
    if (recorded) return { id: stamp.id, key, resumed: false }
  }
  throw new HollwareError(
    'conflict',
    `Another change holds the idempotencyKey ${key}.`,
    'Read it with get_operation and its key, then repeat the batch with the same key once it answered.',
  )
}

export const childKey = (manifest: Manifest, index: number): string => `${manifest.id}/${index}`
