import { HollwareError, withImplied, type Operation, type Scope } from '@hollware/core'
import type * as z from 'zod'
import type { AuditLine, AuditLog, AuditSite } from './audit/log.ts'
import { operationLine } from './audit/operations.ts'
import type { Principal } from './auth/types.ts'
import { boundOf, outsideBound, policyOf, projected, type Bound } from './bounds.ts'
import { confine } from './confined.ts'
import { within } from './mcp/timeout.ts'
import { candidateOf, changesetOf, inCandidate } from './ops/candidate.ts'
import { generationOf } from './ops/changesets.ts'
import { invoke } from './ops/invoke.ts'
import type { Handlers, OperationContext } from './ops/types.ts'
import type { RunDeclaration } from './ports.ts'

export type Decision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly missing: readonly Scope[] }

export class Refusal extends HollwareError {
  readonly missing: readonly Scope[]

  constructor(missing: readonly Scope[]) {
    super(
      'insufficient_scope',
      `The token lacks a scope this operation requires. Missing: ${missing.join(', ')}.`,
      "Pass a token that carries every missing scope: create one with `hollware token create`. A token only gets the scopes its user's role allows.",
    )
    this.missing = missing
  }
}

export interface Crossing {
  readonly handlers: Handlers
  readonly audit: AuditLog | null
  readonly declared?: () => RunDeclaration | undefined
  readonly deadline?: { readonly ms: number; readonly error: () => HollwareError }
}

export function authorize(
  spec: Pick<Operation, 'scopes'>,
  principal: Pick<Principal, 'scopes'>,
): Decision {
  const granted = new Set<Scope>(withImplied(principal.scopes))
  const missing = spec.scopes.filter((scope) => !granted.has(scope))
  return missing.length === 0 ? { allowed: true } : { allowed: false, missing }
}

const REVIEWED = new Set(['get_changeset', 'list_evidence', 'record_evidence'])

export function confinedTo(principal: Principal): string | null {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  return grant?.kind === 'changeset_review' ? (grant.target?.changeset ?? '') : null
}

export function withinConfinement(principal: Principal, name: string, input: unknown): boolean {
  const changeset = confinedTo(principal)
  if (changeset === null) return true
  return REVIEWED.has(name) && (input === undefined || changesetOf(name, input) === changeset)
}

export function refusalLine(spec: Operation, site: string): AuditLine | null {
  return operationLine(spec, null, site, { errorCode: 'insufficient_scope' })
}

function writerOf(principal: Principal): string {
  if (principal.kind === 'oauth') return `oauth:${principal.userId}:${principal.clientId}`
  if (principal.kind === 'binding') return 'binding'
  return `${principal.kind}:${principal.userId}:${principal.tokenId}`
}

function checked<Spec extends Operation>(spec: Spec, value: unknown): z.output<Spec['output']> {
  const parsed = spec.output.safeParse(value)
  if (parsed.success) return parsed.data as z.output<Spec['output']>
  const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
  throw new TypeError(
    `${spec.name} answered something that is not an output of its spec: ${issues.join('; ')}`,
  )
}

async function written(
  audit: AuditLog | null,
  site: AuditSite,
  line: AuditLine | null,
): Promise<void> {
  if (line !== null) await audit?.write(site, line)
}

function confinedBy(bound: Bound, context: OperationContext) {
  const store = confine(context.store, bound)
  return (given: OperationContext): OperationContext => ({
    ...given,
    store: given.receipt === undefined ? store : store.within(given.receipt),
    semantic: null,
    analytics: null,
    previews: null,
  })
}

async function scopedTo(
  context: OperationContext,
  name: string,
  input: unknown,
): Promise<OperationContext> {
  const named = changesetOf(name, input)
  if (named === null) return context
  if (confinedTo(context.principal) === null) return inCandidate(context, named)
  const generation = await generationOf(context, named)
  if (generation === null) return context
  const pinned = {
    ...context,
    pinned: {
      changeset: named,
      generation: generation.changeset.generation,
      hash: generation.hash,
    },
  }
  if (generation.definition.changes.length === 0) return pinned
  return { ...pinned, site: candidateOf(context.site.key, named, generation.definition) }
}

async function confinedAnswer(
  crossing: Crossing,
  spec: Operation,
  input: unknown,
  context: OperationContext,
  bound: Bound,
): Promise<unknown> {
  const confining = confinedBy(bound, context)
  const scoped = await scopedTo(confining(context), spec.name, input)
  const output = await invoke(
    crossing.handlers,
    spec,
    input,
    { ...context, site: scoped.site },
    confining,
  )
  return projected(bound, spec.name, output)
}

export async function cross<Spec extends Operation>(
  crossing: Crossing,
  spec: Spec,
  raw: unknown,
  context: OperationContext,
): Promise<z.output<Spec['output']>> {
  const { audit } = crossing
  const site = context.site
  const decision = authorize(spec, context.principal)
  if (!decision.allowed) {
    await written(audit, site, refusalLine(spec, site.key))
    throw new Refusal(decision.missing)
  }
  if (!withinConfinement(context.principal, spec.name, raw ?? {})) {
    await written(audit, site, refusalLine(spec, site.key))
    throw new HollwareError(
      'insufficient_scope',
      `This grant reviews the ChangeSet ${confinedTo(context.principal)} only: it reads that ChangeSet and its evidence and records evidence on it, and nothing else.`,
      'Call get_changeset, list_evidence or record_evidence with that ChangeSet.',
    )
  }
  if (spec.effect !== 'read' && context.writes) {
    const allowed = await context.writes.limit(`write:${site.key}:${writerOf(context.principal)}`)
    if (!allowed) {
      await written(audit, site, operationLine(spec, null, site.key, { errorCode: 'rate_limited' }))
      throw new HollwareError(
        'rate_limited',
        'This token or app made too many changes to the site for now.',
        'Wait a minute, then make the change again with the same idempotencyKey.',
      )
    }
  }
  const parsed = spec.input.safeParse(raw ?? {})
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`,
    )
    throw new HollwareError(
      'invalid_input',
      `The input of ${spec.name} is not valid: ${issues.join('; ')}`,
      'Send the input of the operation as its input schema describes it.',
    )
  }
  const bound = boundOf(context.principal)
  if (bound !== null && policyOf(spec.name) === 'deny') {
    await written(audit, site, refusalLine(spec, site.key))
    throw outsideBound(bound)
  }
  const run = crossing.declared?.()
  const operating = run === undefined ? context : { ...context, run }
  let answered = false
  const settle = async (result: { output: unknown } | { errorCode: string }) => {
    if (answered) return
    answered = true
    await written(audit, site, operationLine(spec, parsed.data, site.key, result))
  }
  const work = (async () => {
    try {
      const answer =
        bound === null
          ? await invoke(
              crossing.handlers,
              spec,
              parsed.data,
              await scopedTo(operating, spec.name, parsed.data),
            )
          : await confinedAnswer(crossing, spec, parsed.data, operating, bound)
      const output = checked(spec, answer)
      await settle({ output })
      return output
    } catch (error) {
      await settle({ errorCode: error instanceof HollwareError ? error.code : 'internal' })
      throw error
    }
  })()
  const { deadline } = crossing
  if (deadline === undefined) return work
  const expired: { error?: HollwareError } = {}
  try {
    return await within(work, deadline.ms, () => {
      expired.error = deadline.error()
      return expired.error
    })
  } catch (error) {
    if (expired.error !== undefined && error === expired.error) {
      work.catch(() => undefined)
      await settle({ errorCode: expired.error.code })
    }
    throw error
  }
}
