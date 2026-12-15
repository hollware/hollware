import {
  canonicalJson,
  HollwareError,
  newId,
  type Operation,
  type OutcomeInfo,
} from '@hollware/core'
import type { OperationStamp, RunIdentity, SettledOperation, StoredOperation } from '../ports.ts'
import { actorOf } from './actor.ts'
import type { OperationContext } from './types.ts'

const ASKS_AGAIN = 'needs_acknowledgement'

const RUNNING_WAIT_MS = 50

const RUNNING_WAITS = 60

async function hashOf(name: string, input: Readonly<Record<string, unknown>>): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalJson({ name, input })),
  )
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function replayed(prior: StoredOperation): Record<string, unknown> {
  return { ...prior.result, receipt: { id: prior.id, key: prior.key, replayed: true } }
}

async function heldAnswer(
  context: OperationContext,
  stamp: OperationStamp,
): Promise<Record<string, unknown> | null> {
  for (let waited = 0; ; waited += 1) {
    const prior = await context.store.findOperation(context.site.key, { key: stamp.key })
    if (prior === null || prior.id === stamp.id) return null
    if (prior.state === 'refused' || prior.state === 'failed') return null
    if (prior.argsHash !== stamp.argsHash) {
      throw new HollwareError(
        'conflict',
        `The idempotencyKey ${stamp.key} named another change: ${prior.name} with another input.`,
        'Use a new idempotencyKey for a new change, or repeat the first one with the same input.',
      )
    }
    if (prior.state === 'succeeded') return replayed(prior)
    if (waited === RUNNING_WAITS) {
      throw new HollwareError(
        'conflict',
        `The change named by the idempotencyKey ${stamp.key} is still running.`,
        'Read it with get_operation and its key, then repeat it with the same key once it answered.',
      )
    }
    await new Promise((resolve) => setTimeout(resolve, RUNNING_WAIT_MS))
  }
}

function settlementOf(
  spec: Operation,
  output: unknown,
): Omit<SettledOperation, keyof OperationStamp> | null {
  const hidden = new Set<string>(spec.shownOnce ?? [])
  const result: Record<string, unknown> = Object.fromEntries(
    Object.entries(Object(output)).filter(([key]) => !hidden.has(key)),
  )
  const outcome = String(result['outcome'])
  const info: OutcomeInfo | undefined = Reflect.get(spec.outcomes, outcome)
  if (info?.pending === true) return null
  const asks = info?.isError === true || outcome === ASKS_AGAIN
  return { state: asks ? 'refused' : 'succeeded', outcome, result }
}

function failureOf(error: unknown): Omit<SettledOperation, keyof OperationStamp> {
  if (error instanceof HollwareError) {
    return {
      state: 'failed',
      outcome: error.code,
      result: { code: error.code, message: error.message, fix: error.fix },
    }
  }
  return { state: 'failed', outcome: 'internal', result: { code: 'internal' } }
}

function agentOf(context: OperationContext): string | null {
  const { principal } = context
  if (principal.kind === 'token') return principal.agent?.name ?? principal.tokenId
  if (principal.kind === 'oauth' && principal.person === undefined) return principal.clientId
  return null
}

async function identityOf(context: OperationContext): Promise<RunIdentity> {
  const { run = null, parent = null, onBehalfOf = null } = context.run ?? {}
  const site = context.site.key
  if (parent !== null && (await context.store.findOperation(site, { id: parent })) === null) {
    throw new HollwareError(
      'invalid_input',
      `The parent operation ${parent} is no operation of this site.`,
      'Declare as parent the id of an operation of this site, as its receipt gave it, or none.',
    )
  }
  if (onBehalfOf !== null && (await context.members?.isPerson(site, onBehalfOf)) !== true) {
    throw new HollwareError(
      'invalid_input',
      `${onBehalfOf} is no person among the members of this site: a change is made on behalf of one.`,
      'Declare onBehalfOf as the id of a person who is a member of the site, or none.',
    )
  }
  return { run, parent, onBehalfOf, agent: agentOf(context) }
}

export async function withReceipt(
  spec: Operation,
  input: Readonly<Record<string, unknown>>,
  context: OperationContext,
  run: (context: OperationContext) => Promise<unknown>,
): Promise<unknown> {
  const id = newId('opn')
  const given = input['idempotencyKey']
  const stamp: OperationStamp = {
    id,
    key: typeof given === 'string' ? given : id,
    name: spec.name,
    argsHash: await hashOf(spec.name, input),
    actor: actorOf(context),
    identity: await identityOf(context),
    at: context.clock.now().toISOString(),
  }
  const site = context.site.key
  const prior = await heldAnswer(context, stamp)
  if (prior !== null) return prior
  const store = context.store.within(stamp)
  let output: unknown
  try {
    output = await run({ ...context, store, receipt: stamp })
  } catch (error) {
    const held = await heldAnswer(context, stamp)
    if (held !== null) return held
    await context.store.settleOperation(site, { ...stamp, ...failureOf(error) })
    throw error
  }
  const settled = settlementOf(spec, output)
  if (settled !== null && !(await context.store.settleOperation(site, { ...stamp, ...settled }))) {
    const held = await heldAnswer(context, stamp)
    if (held !== null) return held
    throw new HollwareError(
      'conflict',
      `Another change holds the idempotencyKey ${stamp.key}.`,
      'Read it with get_operation and its key, then repeat it with the same key once it answered.',
    )
  }
  return { ...Object(output), receipt: { id: stamp.id, key: stamp.key, replayed: false } }
}
