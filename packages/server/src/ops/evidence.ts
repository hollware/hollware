import { HollwareError, newId } from '@hollware/core'
import type {
  ChangesetContributor,
  EvidenceSnapshot,
  GrantTarget,
  StoredEvidence,
} from '../ports.ts'
import { asReviewed, generationOf } from './changesets.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Generation = NonNullable<Awaited<ReturnType<typeof generationOf>>>

export function snapshotOf(generation: Generation): EvidenceSnapshot {
  return {
    generation: generation.changeset.generation,
    hash: generation.hash,
    activationSeq: generation.base.activationSeq,
    definitionVersion: generation.definition.version,
  }
}

export function snapshotText(snapshot: EvidenceSnapshot): string {
  return `v1.${snapshot.generation}.${snapshot.hash}.${snapshot.activationSeq}.${snapshot.definitionVersion}`
}

function targetOf(context: OperationContext): GrantTarget | null | undefined {
  const { principal } = context
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (principal.kind === 'token' && principal.agent !== undefined && grant === undefined)
    return null
  if (grant === undefined) return undefined
  return grant.kind === 'changeset_review' ? (grant.target ?? null) : null
}

function refusedTarget(changeset: string): HollwareError {
  return new HollwareError(
    'insufficient_scope',
    `This grant records no evidence on the ChangeSet ${changeset}: only a grant a person issued for the review of that ChangeSet, at its generation, does.`,
    'Ask a person of the admin to issue you a grant for the review of this ChangeSet.',
  )
}

async function producerKind(context: OperationContext): Promise<'person' | 'agent'> {
  const { principal } = context
  if (principal.kind === 'oauth' && principal.person !== undefined) return 'person'
  if (principal.kind === 'token' && principal.agent !== undefined) return 'agent'
  if (principal.kind === 'binding') return 'agent'
  const person = await context.members?.isPerson(context.site.key, principal.userId)
  return person === true ? 'person' : 'agent'
}

function staleReason(evidence: StoredEvidence, now: EvidenceSnapshot) {
  const { snapshot } = evidence
  if (snapshot.generation !== now.generation || snapshot.hash !== now.hash)
    return 'changed' as const
  if (snapshot.activationSeq !== now.activationSeq) return 'production_moved' as const
  if (snapshot.definitionVersion !== now.definitionVersion) return 'definition_changed' as const
  if (!evidence.buildCurrent) return 'build_changed' as const
  if (evidence.grantRevoked) return 'trust_revoked' as const
  return null
}

export function independentOf(
  contributors: readonly ChangesetContributor[],
  producer: { readonly userId: string; readonly onBehalfOf: string | null },
): boolean {
  const writers = new Set<string>()
  for (const contributor of contributors) {
    if (contributor.userId === null) return false
    writers.add(contributor.userId)
    if (contributor.onBehalfOf !== null) writers.add(contributor.onBehalfOf)
  }
  if (writers.has(producer.userId)) return false
  return producer.onBehalfOf === null || !writers.has(producer.onBehalfOf)
}

function modelOf(claims: readonly unknown[] | null) {
  for (const claim of claims ?? []) {
    const type: unknown = Reflect.get(Object(claim), 'type')
    const name: unknown = Reflect.get(Object(claim), 'name')
    const version: unknown = Reflect.get(Object(claim), 'version')
    const issuer: unknown = Reflect.get(Object(claim), 'issuer')
    if (
      type === 'model' &&
      typeof name === 'string' &&
      typeof version === 'string' &&
      typeof issuer === 'string'
    ) {
      return { name, version, issuer }
    }
  }
  return null
}

function viewOf(
  evidence: StoredEvidence,
  contributors: readonly ChangesetContributor[],
  current: EvidenceSnapshot,
) {
  const stale = staleReason(evidence, current)
  const { producer } = evidence
  return {
    id: evidence.id,
    check: evidence.check,
    verdict: evidence.verdict,
    findings: [...evidence.findings],
    coverage: { items: [...evidence.coverage], complete: evidence.complete },
    producer: {
      kind: producer.kind,
      user: producer.userId,
      agent: producer.agent,
      grant: producer.grantId,
      onBehalfOf: producer.onBehalfOf,
      independent: independentOf(contributors, producer),
    },
    model: modelOf(evidence.claims),
    tool: evidence.tool,
    toolVersion: evidence.toolVersion,
    build: evidence.build,
    generation: evidence.snapshot.generation,
    state: stale === null ? ('current' as const) : ('stale' as const),
    staleBecause: stale,
    recordedAt: evidence.recordedAt,
  }
}

function contributorsOf(contributors: readonly ChangesetContributor[]) {
  const byCredential = new Map<
    string,
    {
      user: string | null
      credential: string | null
      grant: string | null
      agent: string | null
      onBehalfOf: string | null
      operations: string[]
    }
  >()
  for (const contributor of contributors) {
    const key = JSON.stringify([
      contributor.userId,
      contributor.tokenId,
      contributor.grantId,
      contributor.agent,
      contributor.onBehalfOf,
    ])
    const held = byCredential.get(key) ?? {
      user: contributor.userId,
      credential: contributor.grantId ?? contributor.tokenId,
      grant: contributor.grantId,
      agent: contributor.agent,
      onBehalfOf: contributor.onBehalfOf,
      operations: [],
    }
    const operation = contributor.operation ?? 'unknown'
    if (!held.operations.includes(operation)) held.operations.push(operation)
    byCredential.set(key, held)
  }
  return [...byCredential.values()]
}

export async function evidenceSummary(context: OperationContext, generation: Generation) {
  const snapshot = snapshotOf(generation)
  const tally = await context.store.evidenceTally(
    context.site.key,
    generation.changeset.id,
    snapshot,
  )
  return { snapshot: snapshotText(snapshot), ...tally }
}

export const recordEvidence: OperationHandler<'record_evidence'> = async (input, context) => {
  const target = targetOf(context)
  if (target === null || (target !== undefined && target.changeset !== input.changeset)) {
    throw refusedTarget(input.changeset)
  }
  const site = context.site.key
  const generation = await generationOf(context, input.changeset)
  if (generation === null) return { outcome: 'not_found' }
  if (generation.changeset.status !== 'open') return { outcome: 'not_open' }
  const snapshot = snapshotOf(generation)
  const now = snapshotText(snapshot)
  if (input.snapshot !== now) return { outcome: 'stale', snapshot: now }
  if (
    target !== undefined &&
    (target.generation !== snapshot.generation || target.hash !== snapshot.hash)
  ) {
    throw refusedTarget(input.changeset)
  }
  const held = new Map(
    generation.items.map((view) => [view.entry.id, view.revised ? view.revision.id : null]),
  )
  const uncovered = input.coverage.filter((item) => held.get(item.entry) !== item.revision)
  if (uncovered.length > 0) return { outcome: 'not_covered', uncovered }
  const covered = new Set(input.coverage.map((item) => item.entry))
  const stored = await context.store.recordEvidence(site, {
    id: newId('evd'),
    changeset: input.changeset,
    snapshot,
    check: input.check,
    verdict: input.verdict,
    findings: input.findings,
    coverage: input.coverage,
    complete: [...held.keys()].every((entry) => covered.has(entry)),
    tool: input.tool ?? null,
    toolVersion: input.toolVersion ?? null,
    producerKind: await producerKind(context),
  })
  if (stored === null) {
    const moved = await generationOf(context, input.changeset)
    return {
      outcome: 'stale',
      ...(moved === null ? {} : { snapshot: snapshotText(snapshotOf(moved)) }),
    }
  }
  const contributors = await context.store.changesetContributors(site, input.changeset)
  return {
    outcome: 'recorded',
    evidence: viewOf(stored, contributors, snapshot),
  }
}

export const listEvidence: OperationHandler<'list_evidence'> = async (input, context) => {
  const site = context.site.key
  const generation = await generationOf(context, input.changeset)
  if (generation === null) return { outcome: 'not_found' }
  asReviewed(context, generation)
  const current = snapshotOf(generation)
  const [rows, contributors] = await Promise.all([
    context.store.listEvidence(site, {
      changeset: input.changeset,
      cursor: input.cursor ?? null,
      limit: input.limit + 1,
      current: input.includeStale ? null : current,
    }),
    context.store.changesetContributors(site, input.changeset),
  ])
  const page = rows.slice(0, input.limit)
  return {
    outcome: 'ok',
    snapshot: snapshotText(current),
    evidence: page.map((row) => viewOf(row, contributors, current)),
    contributors: contributorsOf(contributors),
    nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null,
  }
}
