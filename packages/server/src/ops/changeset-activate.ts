import { changesetReferrers, stableReferrers } from './referrers.ts'
import { HollwareError, newId, type ResolvedCollection, type ResolvedSite } from '@hollware/core'
import type {
  ActivationItem,
  ActivationWrite,
  ChangesetEntryView,
  DueActivation,
  EntryView,
  HeldDefinition,
  StoredChangeset,
  TreeScope,
} from '../ports.ts'
import { actorOf, personInTheLoop } from './actor.ts'
import { inCandidate, staleGoverned } from './candidate.ts'
import { itemsAnswer } from './changeset-items.ts'
import { approvalOf, generationOf } from './changesets.ts'
import { collectionOfEntry } from './collections.ts'
import { sortKeyOf } from './draft.ts'
import { eventFor } from './event.ts'
import { plannedPaths } from './move-plan.ts'
import { brokenMenuLinks } from './menus.ts'
import { brokenBlocksOf, brokenLayoutsOf, inGeneration } from './changeset-review.ts'
import { definitionChanged, productionChanged, unlessMoved } from './layout-basis.ts'
import type { LayoutWarnings } from './layout-breaks.ts'
import { preparingHeld } from './preparing.ts'
import { definitionWrite, mirrored, withDeletions } from './promotion.ts'
import { descendantsSnapshot, treeOf } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

function depth(view: ChangesetEntryView): number {
  return view.entry.slugPath.split('/').length
}

function parentOf(view: ChangesetEntryView) {
  const { parentId, slug, slugPath } = view.entry
  return parentId === null ? null : { id: parentId, slugPath: slugPath.slice(0, -slug.length - 1) }
}

function places(context: OperationContext) {
  const next = new Map<string, number>()
  return async (collection: ResolvedCollection, view: ChangesetEntryView) => {
    if (collection.nesting === null) return null
    const { entry } = view
    const key = `${entry.collection}\u0000${entry.locale}\u0000${entry.parentId ?? ''}`
    let position = next.get(key)
    if (position === undefined) {
      const siblings = await context.store.childrenOf(
        context.site.key,
        { collection: entry.collection, locale: entry.locale, parentId: entry.parentId },
        'head',
      )
      position = siblings.reduce(
        (last, sibling) => Math.max(last, (sibling.entry.position ?? -1) + 1),
        0,
      )
    }
    next.set(key, position + 1)
    return position
  }
}

async function itemOf(
  context: OperationContext,
  view: ChangesetEntryView,
  verdict: NonNullable<Awaited<ReturnType<typeof itemsAnswer>>[number]['verdict']> | null,
  production: EntryView | null,
  outgoing: ResolvedSite,
  place: ReturnType<typeof places>,
  at: string,
): Promise<ActivationItem> {
  const { entry } = view
  const collection = collectionOfEntry(context.site, entry)
  const revised = view.born || view.revised
  const revision =
    revised && verdict !== null
      ? {
          from: view.revision.id,
          id: newId('rev'),
          verdict,
          acknowledged: verdict.warnings.map(({ contract, path }) => ({ contract, path })),
          sortKey:
            sortKeyOf(collection, view.revision.frontmatter) ?? production?.entry.publishedAt ?? at,
        }
      : null
  const event = (
    kind: 'entry.published' | 'entry.unpublished',
    site: ResolvedSite,
    { slug, slugPath }: { readonly slug: string; readonly slugPath: string },
  ) =>
    eventFor({
      kind,
      site,
      collection: collectionOfEntry(site, entry),
      entry: { ...entry, slug },
      slugPath,
      at,
    })
  const common = {
    entryId: entry.id,
    collection: entry.collection,
    locale: entry.locale,
    revision,
    unpublish: view.unpublish,
    event: view.unpublish
      ? event('entry.unpublished', outgoing, production?.entry ?? entry)
      : revision === null
        ? null
        : event('entry.published', context.site, entry),
  }
  if (view.born || production === null) {
    return {
      ...common,
      born: true,
      version: null,
      place: {
        slug: entry.slug,
        slugPath: entry.slugPath,
        parentId: entry.parentId,
        position: await place(collection, view),
      },
      move: null,
    }
  }
  const before = production.entry
  let move: ActivationItem['move'] = null
  if (view.movedFrom !== null) {
    const descendants = await context.store.descendantsOf(context.site.key, {
      collection: before.collection,
      locale: before.locale,
      slugPath: before.slugPath,
    })
    const planned = plannedPaths({
      site: context.site,
      collection,
      entry: before,
      slug: entry.slug,
      slugPath: entry.slugPath,
      descendants,
      at,
    })
    move = {
      from: { slug: before.slug, slugPath: before.slugPath },
      write: {
        entryId: entry.id,
        expectedVersion: before.version,
        slug: entry.slug,
        slugPath: entry.slugPath,
        parent: parentOf(view),
        position:
          entry.parentId === before.parentId ? before.position : await place(collection, view),
        positions: [],
        subtree: planned.subtree,
        events: planned.events.filter(
          ({ entryId }) => common.event === null || entryId !== entry.id,
        ),
        redirects: planned.redirects,
        descendants: descendantsSnapshot(descendants),
        livePaths: planned.livePaths,
        tree: treeOf(context.site, entry.collection, entry.locale),
      },
    }
  }
  return { ...common, born: false, version: before.version, place: null, move }
}

function replaced(view: ChangesetEntryView, production: EntryView | null): boolean {
  if (view.born || !view.revised || production === null) return false
  const { entry, revision } = production
  return (
    entry.headRevision !== entry.publishedRevision && revision.createdAt > (view.changedAt ?? '')
  )
}

function drifted(view: ChangesetEntryView, production: EntryView | null): boolean {
  const entry = production?.entry
  return (
    entry === undefined ||
    entry.publishedRevision !== view.baseRevision ||
    entry.headRevision !== entry.publishedRevision
  )
}

type Answer = Awaited<ReturnType<OperationHandler<'activate_changeset'>>>

type Prepared =
  | { readonly answer: Answer }
  | {
      readonly changeset: StoredChangeset
      readonly write: Omit<ActivationWrite, 'job'>
      readonly before: string | null
      readonly warnings: LayoutWarnings
    }

async function prepare(
  given: OperationContext,
  input: { readonly id: string; readonly generation: number },
  at: string,
): Promise<Prepared> {
  const site = given.site.key
  const generation = await generationOf(given, input.id)
  if (generation === null) return { answer: { outcome: 'not_found' } }
  const { changeset } = generation
  if (changeset.status !== 'open') return { answer: { outcome: 'not_open', changeset } }
  const waiting = generation.items.find((item) => item.port !== null)
  if (waiting !== undefined) {
    return { answer: { outcome: 'unresolved', changeset, failedEntry: waiting.entry.id } }
  }
  if (staleGoverned(generation.definition)) {
    return { answer: { outcome: 'conflict', changeset } }
  }
  const context = candidateOrConflict(given, input.id, generation.definition)
  if (context === null) return { answer: { outcome: 'conflict', changeset } }
  const menuLinks = await brokenMenuLinks(context, input.id, generation.definition)
  if (menuLinks.length > 0) return { answer: { outcome: 'blocked', changeset, menuLinks } }
  const layout = await brokenLayoutsOf(context, input.id, generation.definition)
  if (layout.blocked !== null) {
    return { answer: { outcome: 'blocked', changeset, ...layout.blocked } }
  }
  const blocks = await brokenBlocksOf(context, input.id, generation.definition)
  if (blocks !== null) return { answer: { outcome: 'blocked', changeset, ...blocks } }
  const last = await context.store.lastChangesetDecision(site, input.id)
  const approval = approvalOf(last, generation)
  if (last === null || approval === null) return { answer: { outcome: 'not_approved', changeset } }
  if (approval.reason !== null) {
    return { answer: { outcome: 'void', changeset, reason: approval.reason } }
  }
  if (input.generation !== changeset.generation)
    return { answer: { outcome: 'conflict', changeset } }
  const answers = await itemsAnswer(context, input.id, generation.items)
  const verdicts = new Map(answers.map((answer) => [answer.entry.id, answer.verdict]))
  for (const answer of answers) {
    if (answer.verdict !== null && !answer.verdict.ok) {
      return {
        answer: {
          outcome: 'blocked',
          changeset,
          failedEntry: answer.entry.id,
          verdict: answer.verdict,
        },
      }
    }
  }
  const definition = definitionWrite(site, generation.definition, at)
  if (definition === 'broken') return { answer: { outcome: 'conflict', changeset } }
  const broken = (
    await changesetReferrers(
      context,
      input.id,
      generation.items,
      definition === 'none' ? context : { ...context, site: definition.was },
    )
  ).find(({ verdict }) => !verdict.ok)
  if (broken !== undefined) {
    return {
      answer: {
        outcome: 'blocked',
        changeset,
        failedEntry: broken.entry.id,
        verdict: broken.verdict,
      },
    }
  }
  const lost =
    definition === 'none'
      ? undefined
      : (
          await stableReferrers(
            context,
            definition.was,
            definition.site,
            context.store.lookup(site, input.id),
            new Set(generation.items.map((item) => item.entry.id)),
            { changeset: input.id },
          )
        ).find(({ verdict }) => !verdict.ok)
  if (lost !== undefined) {
    return {
      answer: { outcome: 'blocked', changeset, failedEntry: lost.entry.id, verdict: lost.verdict },
    }
  }
  const outgoing = definition === 'none' ? context.site : definition.was
  const place = places(context)
  const ordered = generation.items.toSorted(
    (a, b) => depth(a) - depth(b) || (a.entry.id < b.entry.id ? -1 : 1),
  )
  const items: ActivationItem[] = []
  const replacedDrafts: string[] = []
  const trees = new Map<string, TreeScope>()
  for (const view of ordered) {
    const production = view.born
      ? null
      : await context.store.findEntryById(site, view.entry.id, 'head')
    if (!view.born && production === null) return { answer: { outcome: 'conflict', changeset } }
    if (view.blockMigration !== null && drifted(view, production)) {
      return { answer: { outcome: 'conflict', changeset } }
    }
    if (replaced(view, production)) replacedDrafts.push(view.entry.id)
    items.push(
      await itemOf(
        context,
        view,
        verdicts.get(view.entry.id) ?? null,
        production,
        outgoing,
        place,
        at,
      ),
    )
    const tree = treeOf(context.site, view.entry.collection, view.entry.locale)
    if (tree !== null) trees.set(`${tree.collection}\u0000${tree.locale}`, tree)
  }
  if (definition !== 'none') {
    await preparingHeld(
      context,
      JSON.parse(definition.before),
      JSON.parse(definition.write.definition),
    )
  }
  const written = definition === 'none' ? null : await withDeletions(context, definition)
  if (definition !== 'none' && written === null) {
    return { answer: { outcome: 'conflict', changeset } }
  }
  return {
    changeset,
    before: definition === 'none' ? null : definition.before,
    warnings: layout.warnings,
    write: {
      changeset: input.id,
      generation: changeset.generation,
      hash: generation.hash,
      review: last.id,
      baseSeq: approval.base.activationSeq,
      releaseId: newId('rel'),
      genesisId: newId('rel'),
      actor: actorOf(context),
      replacedDrafts,
      items,
      trees: [...trees.values()],
      definition: written,
      basis: { version: generation.definition.version },
    },
  }
}

function candidateOrConflict(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
): OperationContext | null {
  try {
    return inGeneration(context, changeset, held)
  } catch (error) {
    if (error instanceof HollwareError) return null
    throw error
  }
}

async function settle(
  context: OperationContext,
  prepared: { readonly write: Omit<ActivationWrite, 'job'>; readonly before: string | null },
): Promise<void> {
  notifyOf(context, prepared.write)
  const { definition } = prepared.write
  if (definition !== null && prepared.before !== null) {
    await mirrored(context, prepared.before, definition)
  }
}

function notifyOf(context: OperationContext, write: Omit<ActivationWrite, 'job'>): void {
  const events = write.items.flatMap((item) => [
    ...(item.event === null ? [] : [item.event.id]),
    ...(item.move?.write.events.map(({ event }) => event.id) ?? []),
  ])
  if (events.length > 0) context.notify?.(events)
}

export const activateChangeset: OperationHandler<'activate_changeset'> = async (input, context) => {
  personInTheLoop(context, 'activate a ChangeSet')
  const site = context.site.key
  if (input.publishAt === null) {
    return {
      outcome: 'cancelled',
      job: await context.store.cancelActivation(site, input.id, input.generation),
    }
  }
  const runAt =
    input.publishAt !== undefined && Date.parse(input.publishAt) > context.clock.now().getTime()
      ? new Date(input.publishAt).toISOString()
      : null
  const prepared = await prepare(
    context,
    { id: input.id, generation: input.generation },
    runAt ?? context.clock.now().toISOString(),
  )
  if ('answer' in prepared) return prepared.answer
  const { changeset, write } = prepared
  if (runAt !== null) {
    const job = await context.store.scheduleActivation(site, {
      id: newId('ajb'),
      runAt,
      changeset: input.id,
      actor: write.actor,
      intention: {
        generation: write.generation,
        hash: write.hash,
        review: write.review,
        baseSeq: write.baseSeq,
      },
    })
    return { outcome: 'scheduled', changeset, job }
  }
  const written = await context.store.activateChangeset(site, write)
  if (written.outcome !== 'activated') return { outcome: written.outcome, changeset }
  await settle(context, prepared)
  const activated = await context.store.findChangeset(site, input.id)
  return {
    outcome: 'activated',
    ...(activated === null ? {} : { changeset: activated }),
    release: written.release,
    replacedDrafts: [...written.replacedDrafts],
    ...prepared.warnings,
  }
}

async function candidateOrRefusal(
  context: OperationContext,
  changeset: string,
): Promise<{ readonly context: OperationContext } | { readonly refused: string }> {
  try {
    return { context: await inCandidate(context, changeset) }
  } catch (error) {
    if (error instanceof HollwareError) return { refused: error.code }
    throw error
  }
}

function refusedAsIs(error: unknown) {
  if (error instanceof HollwareError && error.code === 'conflict') {
    return { outcome: 'refused' as const }
  }
  throw error
}

export async function runScheduledActivation(
  context: OperationContext,
  job: DueActivation,
): Promise<{
  readonly release: string | null
  readonly failure: string | null
  readonly ran: boolean
  readonly warnings?: LayoutWarnings
  readonly unmirrored?: string
}> {
  const site = context.site.key
  const judgedBy = context.definitionVersion
  const candidate = await candidateOrRefusal(context, job.changeset)
  let failure: string
  if ('refused' in candidate) {
    failure = candidate.refused
  } else {
    const prepared = await prepare(
      candidate.context,
      { id: job.changeset, generation: job.intention.generation },
      context.clock.now().toISOString(),
    )
    if ('answer' in prepared) {
      failure = prepared.answer.reason ?? prepared.answer.outcome
    } else if (prepared.write.review !== job.intention.review) {
      failure = 'production_moved'
    } else {
      if (judgedBy !== undefined && prepared.write.basis?.version !== judgedBy) {
        throw definitionChanged('what was scheduled')
      }
      const written = await context.store
        .activateChangeset(site, { ...prepared.write, job: job.id })
        .catch(refusedAsIs)
      if (written.outcome === 'activated') {
        const unmirrored = await settle(context, prepared).then(
          () => null,
          (error: unknown) => String(error),
        )
        return {
          release: written.release.id,
          failure: null,
          ran: true,
          warnings: prepared.warnings,
          ...(unmirrored === null ? {} : { unmirrored }),
        }
      }
      if (written.outcome === 'conflict') {
        throw productionChanged(`the activation of ${job.changeset}`)
      }
      failure = written.outcome === 'refused' ? 'conflict' : written.outcome
    }
  }
  const ran = unlessMoved(await context.store.failActivation(site, job.id, failure, judgedBy))
  return { release: null, failure, ran }
}
