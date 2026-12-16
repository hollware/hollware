import {
  canonicalJson,
  HollwareError,
  newId,
  type Operation,
  type OutcomeInfo,
} from '@hollware/core'
import type {
  Actor,
  Claim,
  GrantRecord,
  OperationStamp,
  RunIdentity,
  SettledOperation,
  StoredOperation,
} from '../ports.ts'
import { actorOf } from './actor.ts'
import type { OperationContext } from './types.ts'

const ASKS_AGAIN = 'needs_acknowledgement'

const REFUSALS = new Set(['over_budget', 'insufficient_scope', 'unauthorized'])

const RUNNING_WAIT_MS = 50

const RUNNING_WAITS = 60

export const DIGEST_FORMAT = 'v1:'

export async function digestOf(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalJson(value)),
  )
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
  return `${DIGEST_FORMAT}${hex.join('')}`
}

export function inputDigestOf(
  spec: Pick<Operation, 'name' | 'secrets'>,
  input: Readonly<Record<string, unknown>>,
): Promise<string> {
  const secret = new Set<string>(spec.secrets ?? [])
  const kept = Object.fromEntries(Object.entries(input).filter(([key]) => !secret.has(key)))
  return digestOf({ name: spec.name, input: kept })
}

export function authorityOf(actor: Actor): string {
  return `${actor.userId} ${actor.tokenId ?? String(actor.meta?.['oauthClient'])}`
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
    if (authorityOf(prior.actor) !== authorityOf(stamp.actor)) {
      throw new HollwareError(
        'conflict',
        `The idempotencyKey ${stamp.key} names a change another principal made.`,
        'Use a new idempotencyKey for your change: a key replays only the changes of the token or app that made them.',
      )
    }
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

async function settlementOf(
  spec: Operation,
  output: unknown,
): Promise<Omit<SettledOperation, keyof OperationStamp> | null> {
  const hidden = new Set<string>(spec.shownOnce ?? [])
  const result: Record<string, unknown> = Object.fromEntries(
    Object.entries(Object(output)).filter(([key]) => !hidden.has(key)),
  )
  const outcome = String(result['outcome'])
  const info: OutcomeInfo | undefined = Reflect.get(spec.outcomes, outcome)
  if (info?.pending === true) return null
  const asks = info?.isError === true || outcome === ASKS_AGAIN
  return {
    state: asks ? 'refused' : 'succeeded',
    outcome,
    result,
    resultHash: await digestOf(result),
  }
}

async function failureOf(error: unknown): Promise<Omit<SettledOperation, keyof OperationStamp>> {
  const result =
    error instanceof HollwareError
      ? { code: error.code, message: error.message, fix: error.fix }
      : { code: 'internal' }
  return {
    state: REFUSALS.has(result.code) ? 'refused' : 'failed',
    outcome: result.code,
    result,
    resultHash: await digestOf(result),
  }
}

export function issuerOf(principal: OperationContext['principal']): string | null {
  if (principal.kind === 'token') {
    return `${principal.agent === undefined ? 'token' : 'grant'}:${principal.tokenId}`
  }
  if (principal.kind === 'oauth') return `oauth:${principal.clientId}`
  return null
}

function agentOf(context: OperationContext): string | null {
  const { principal } = context
  if (principal.kind === 'token') return principal.agent?.name ?? principal.tokenId
  if (principal.kind === 'oauth' && principal.person === undefined) return principal.clientId
  return null
}

export function grantOf(context: OperationContext): GrantRecord | undefined {
  const { principal } = context
  return principal.kind === 'token' ? principal.agent?.grant : undefined
}

export async function identityOf(context: OperationContext): Promise<RunIdentity> {
  const { run = null, parent = null } = context.run ?? {}
  const issuer = grantOf(context)?.issuedBy ?? null
  const declared = context.run?.onBehalfOf ?? null
  if (issuer !== null && declared !== null && declared !== issuer) {
    throw new HollwareError(
      'invalid_input',
      `A change under a grant is made on behalf of the person who issued it, not of ${declared}.`,
      'Leave onBehalfOf out, or declare the person who issued the grant.',
    )
  }
  const onBehalfOf = issuer ?? declared
  const site = context.site.key
  if (parent !== null && (await context.store.findOperation(site, { id: parent })) === null) {
    throw new HollwareError(
      'invalid_input',
      `The parent operation ${parent} is no operation of this site.`,
      'Declare as parent the id of an operation of this site, as its receipt gave it, or none.',
    )
  }
  if (
    issuer === null &&
    onBehalfOf !== null &&
    (await context.members?.isPerson(site, onBehalfOf)) !== true
  ) {
    throw new HollwareError(
      'invalid_input',
      `${onBehalfOf} is no person among the members of this site: a change is made on behalf of one.`,
      'Declare onBehalfOf as the id of a person who is a member of the site, or none.',
    )
  }
  const model = context.run?.model
  const asserted = issuerOf(context.principal)
  const claims: Claim[] =
    model === undefined || asserted === null ? [] : [{ type: 'model', ...model, issuer: asserted }]
  return { run, parent, onBehalfOf, agent: agentOf(context), claims }
}

export async function withReceipt(
  spec: Operation,
  input: Readonly<Record<string, unknown>>,
  context: OperationContext,
  run: (context: OperationContext) => Promise<unknown>,
): Promise<unknown> {
  const id = newId('opn')
  const given = input['idempotencyKey']
  const grant = grantOf(context)
  const stamp: OperationStamp = {
    id,
    key: typeof given === 'string' ? given : id,
    name: spec.name,
    argsHash: await inputDigestOf(spec, input),
    actor: actorOf(context),
    identity: await identityOf(context),
    at: context.clock.now().toISOString(),
    ...(grant === undefined ? {} : { grant }),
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
    await context.store.settleOperation(site, { ...stamp, ...(await failureOf(error)) })
    throw error
  }
  const settled = await settlementOf(spec, output)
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
