import { HollwareError, withImplied, type Operation, type Scope } from '@hollware/core'
import type * as z from 'zod'
import type { AuditLine, AuditLog, AuditSite } from './audit/log.ts'
import { operationLine } from './audit/operations.ts'
import type { Principal } from './auth/types.ts'
import { admit, outside } from './bounded.ts'
import { within } from './mcp/timeout.ts'
import { candidateOf, changesetOf, inCandidate } from './ops/candidate.ts'
import { generationOf, unopened } from './ops/generation.ts'
import { invoke } from './ops/invoke.ts'
import { asReviewed } from './ops/review-target.ts'
import type { Handlers, OperationContext } from './ops/types.ts'
import type { RunDeclaration } from './ports.ts'
import { definitionVersionOf } from './structure/compiling.ts'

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

export const BOUNDED_OPERATIONS: ReadonlySet<string> = new Set([
  'abandon_changeset',
  'create_changeset',
  'create_draft',
  'delete_section',
  'describe_site',
  'get_changeset',
  'get_entry',
  'insert_section',
  'list_entries',
  'move_entry',
  'move_section',
  'port_change',
  'request_review',
  'resolve_item',
  'search',
  'update_draft',
  'update_fields',
  'update_section',
  'validate',
])

const boundsOf = (principal: Principal) =>
  principal.kind === 'token' ? (principal.bounds ?? null) : null

export function confinedTo(principal: Principal): string | null {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  return grant?.kind === 'changeset_review' ? (grant.target?.changeset ?? '') : null
}

export function withinConfinement(principal: Principal, name: string, input: unknown): boolean {
  if (boundsOf(principal) !== null && !BOUNDED_OPERATIONS.has(name)) return false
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

async function scopedTo(
  context: OperationContext,
  name: string,
  input: unknown,
): Promise<OperationContext> {
  const named = changesetOf(name, input)
  if (named === null) return context
  if (confinedTo(context.principal) === null) return inCandidate(context, named)
  return asReviewed(context, async () => {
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
  })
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
  const bounds = boundsOf(context.principal)
  const closed = await unopened(context.store, site.key, bounds?.changeset ?? null)
  if (closed !== null || !withinConfinement(context.principal, spec.name, raw ?? {})) {
    await written(audit, site, refusalLine(spec, site.key))
    throw (
      closed ??
      (bounds === null
        ? new HollwareError(
            'insufficient_scope',
            `This grant reviews the ChangeSet ${confinedTo(context.principal)} only: it reads that ChangeSet and its evidence and records evidence on it, and nothing else.`,
            'Call get_changeset, list_evidence or record_evidence with that ChangeSet.',
          )
        : outside(bounds))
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
  const run = crossing.declared?.()
  const version = context.definitionVersion ?? definitionVersionOf(context.site)
  const operating = {
    ...context,
    ...(run === undefined ? {} : { run }),
    ...(version === undefined ? {} : { definitionVersion: version }),
  }
  let answered = false
  const settle = async (result: { output: unknown } | { errorCode: string }) => {
    if (answered) return
    answered = true
    await written(audit, site, operationLine(spec, parsed.data, site.key, result))
  }
  const work = (async () => {
    try {
      const scoped = await scopedTo(operating, spec.name, parsed.data)
      const run = async (input: unknown, at: OperationContext) =>
        checked(spec, await invoke(crossing.handlers, spec, input as typeof parsed.data, at))
      const output =
        bounds === null
          ? await run(parsed.data, scoped)
          : ((await admit(spec.name, parsed.data, scoped, bounds, run)) as z.output<Spec['output']>)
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
