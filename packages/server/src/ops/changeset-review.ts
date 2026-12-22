import { HollwareError } from '@hollware/core'
import type { ProductionBase, StoredChangesetReview } from '../ports.ts'
import { actorOf, personInTheLoop } from './actor.ts'
import { assessCandidate, candidateOf, staleGoverned } from './candidate.ts'
import { itemsAnswer } from './changeset-items.ts'
import { generationOf } from './generation.ts'
import { reviewedOf } from './changesets.ts'
import { notOpen } from './changeset-open.ts'
import { brokenMenuLinks } from './menus.ts'
import type { OperationContext } from './types.ts'
import type { HeldDefinition } from '../ports.ts'
import { refusalVerdict } from './answers.ts'
import { brokenBlocks } from './block-types.ts'
import { Transient } from '../ports.ts'

export async function brokenLayoutsOf(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
) {
  if (held.changes.length === 0) return { blocked: null, warnings: {} }
  const { layoutDelta, layoutWarningsOf } = await import('./layout-breaks.ts')
  const live = held.definition === null ? null : JSON.parse(held.definition)
  const delta = await layoutDelta(
    context,
    { before: assessCandidate(context.site.key, live).site, after: context.site },
    { changeset },
  )
  return {
    blocked:
      delta.broken === null
        ? null
        : {
            failedEntry: delta.broken.entry,
            verdict: refusalVerdict('publish', [delta.broken.violation]),
          },
    warnings: layoutWarningsOf(context.site, delta),
  }
}

export function inGeneration(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
): OperationContext {
  const site =
    held.definition === null && held.changes.length === 0
      ? context.site
      : candidateOf(context.site.key, changeset, held)
  return { ...context, site, definitionVersion: held.version }
}

export async function brokenBlocksOf(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
) {
  if (!held.changes.some(({ path: [root] }) => root === 'blocks')) return null
  return brokenBlocks(context, changeset, held)
}

async function failingItem(
  context: OperationContext,
  id: string,
  generation: NonNullable<Awaited<ReturnType<typeof generationOf>>>,
) {
  const items = await itemsAnswer(context, id, generation.items)
  for (const item of items) {
    if (item.verdict !== null && !item.verdict.ok) {
      return { failedEntry: item.entry.id, verdict: item.verdict }
    }
  }
  return null
}

async function keepsPages(
  after: OperationContext,
  { definition, items }: NonNullable<Awaited<ReturnType<typeof generationOf>>>,
): Promise<void> {
  const { structure } = after
  if (definition.changes.length === 0 || definition.definition === null) return
  if (structure === undefined) return
  const before = assessCandidate(after.site.key, JSON.parse(definition.definition)).site
  if (before === null) return
  const { pageOf, takeovers } = await import('./route-owner.ts')
  const leaving = new Set(
    items.flatMap(({ entry, born, movedFrom, unpublish }) => {
      const slugPath = movedFrom?.slugPath ?? entry.slugPath
      return !born && (unpublish || slugPath !== entry.slugPath)
        ? [pageOf({ ...entry, slugPath })]
        : []
    }),
  )
  const [problem] = await takeovers(structure.store, before, after.site, (page) =>
    leaving.has(page),
  )
  if (problem === undefined) return
  throw new HollwareError(
    'invalid_input',
    `The ChangeSet changes the structure so that ${problem.path} ${problem.message}.`,
    problem.fix,
  )
}

export async function requestChangesetReview(given: OperationContext, id: string) {
  const generation = await generationOf(given, id)
  if (generation === null) return { outcome: 'not_found' as const }
  if (generation.changeset.status !== 'open') throw notOpen(id)
  if (generation.items.length === 0 && generation.definition.changes.length === 0) {
    throw new HollwareError(
      'invalid_input',
      `The ChangeSet ${id} changes nothing yet, so there is nothing to review.`,
      'Write in it with create_draft, update_draft, move_entry, unpublish, update_content_version, set_content_version_alias or set_menu and its changeset, then ask again.',
    )
  }
  const waiting = generation.items.find((item) => item.port !== null)
  if (waiting !== undefined) {
    return { outcome: 'unresolved' as const, failedEntry: waiting.entry.id }
  }
  const context = inGeneration(given, id, generation.definition)
  const failing = await failingItem(context, id, generation)
  if (failing !== null) return { outcome: 'blocked' as const, ...failing }
  if (staleGoverned(generation.definition)) {
    return { outcome: 'conflict' as const }
  }
  const menuLinks = await brokenMenuLinks(context, id, generation.definition)
  if (menuLinks.length > 0) return { outcome: 'blocked' as const, menuLinks }
  const layout = await brokenLayoutsOf(context, id, generation.definition)
  if (layout.blocked !== null) return { outcome: 'blocked' as const, ...layout.blocked }
  const blocks = await brokenBlocksOf(context, id, generation.definition)
  if (blocks !== null) return { outcome: 'blocked' as const, ...blocks }
  await keepsPages(context, generation)
  const asked = await context.store.requestChangesetReview(context.site.key, {
    changeset: id,
    generation: generation.changeset.generation,
    hash: generation.hash,
    userId: actorOf(context).userId,
    items: generation.items.map(reviewedOf),
  })
  if (asked.review === null) {
    throw new Transient(
      'unavailable',
      `The ChangeSet ${id} changed while its review was asked.`,
      'Read it with get_changeset and ask again.',
    )
  }
  return {
    outcome: asked.outcome === 'conflict' ? ('conflict' as const) : ('pending_review' as const),
    changesetReview: asked.review,
    ...layout.warnings,
  }
}

export async function approveChangesetReview(
  context: OperationContext,
  review: StoredChangesetReview,
  input: {
    readonly exclude: readonly string[]
    readonly seen?: {
      readonly generation: number
      readonly hash: string
      readonly base: ProductionBase
    }
  },
) {
  personInTheLoop(context, 'approve a ChangeSet')
  const { seen } = input
  if (input.exclude.length > 0 || seen === undefined) {
    throw new HollwareError(
      'invalid_input',
      `The review ${review.id} is of a ChangeSet, which is approved whole, as you saw it.`,
      'Approve it without exclude, with seen: the generation, hash and base get_changeset showed you.',
    )
  }
  if (review.status !== 'pending') {
    return { outcome: 'not_pending' as const, changesetReview: review }
  }
  const generation = await generationOf(context, review.changeset)
  if (generation === null) return { outcome: 'not_found' as const }
  if (
    generation.changeset.generation !== review.generation ||
    generation.hash !== review.hash ||
    seen.generation !== review.generation ||
    seen.hash !== review.hash
  ) {
    return { outcome: 'conflict' as const, changesetReview: review }
  }
  const judged = inGeneration(context, review.changeset, generation.definition)
  const failing = await failingItem(judged, review.changeset, generation)
  if (failing !== null) {
    return { outcome: 'blocked' as const, changesetReview: review, ...failing }
  }
  const layout = await brokenLayoutsOf(judged, review.changeset, generation.definition)
  if (layout.blocked !== null) {
    return { outcome: 'blocked' as const, changesetReview: review, ...layout.blocked }
  }
  await keepsPages(judged, generation)
  const decided = await context.store.decideChangesetReview(context.site.key, {
    id: review.id,
    status: 'approved',
    userId: actorOf(context).userId,
    note: null,
    base: { generation: review.generation, ...seen.base },
    basis: { version: generation.definition.version },
  })
  if (decided.outcome === 'not_found') return { outcome: 'not_found' as const }
  if (decided.outcome === 'decided') {
    return { outcome: 'approved' as const, changesetReview: decided.review }
  }
  if (decided.outcome === 'not_pending') {
    return { outcome: 'not_pending' as const, changesetReview: decided.review }
  }
  return { outcome: 'conflict' as const, changesetReview: review }
}

export async function closeChangesetReview<Status extends 'changes_requested' | 'rejected'>(
  context: OperationContext,
  id: string,
  status: Status,
  note: string,
) {
  const decided = await context.store.decideChangesetReview(context.site.key, {
    id,
    status,
    userId: actorOf(context).userId,
    note,
    base: null,
  })
  if (decided.outcome === 'not_found') return { outcome: 'not_found' as const }
  return {
    outcome: decided.outcome === 'decided' ? status : ('not_pending' as const),
    changesetReview: decided.review,
  }
}
