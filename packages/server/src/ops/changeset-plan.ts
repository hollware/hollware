import type { ActivationItem, ChangesetEntryView, StoredEntry } from '../ports.ts'
import { collectionOfEntry } from './collections.ts'
import { plannedPaths } from './move-plan.ts'
import { definitionWrite, withDeletions } from './promotion.ts'
import { changesetReferrers, stableReferrers } from './referrers.ts'
import type { OperationContext } from './types.ts'
import { writePlan, type PlannedMove, type WritePlan } from './write-plan.ts'

export async function moveOf(
  context: OperationContext,
  view: ChangesetEntryView,
  before: StoredEntry,
  at: string,
) {
  const descendants = await context.store.descendantsOf(context.site.key, {
    collection: before.collection,
    locale: before.locale,
    slugPath: before.slugPath,
  })
  return {
    descendants,
    planned: plannedPaths({
      site: context.site,
      collection: collectionOfEntry(context.site, view.entry),
      entry: before,
      slug: view.entry.slug,
      slugPath: view.entry.slugPath,
      descendants,
      at,
    }),
  }
}

export function movesIn(items: readonly ActivationItem[]): PlannedMove[] {
  return items.flatMap(({ collection, locale, move }) =>
    move === null
      ? []
      : [
          {
            collection,
            locale,
            slug: move.write.slug === move.from.slug ? null : move.write.slug,
            paths: move.write,
          },
        ],
  )
}

export async function changesetPlan(
  context: OperationContext,
  changeset: string,
  generation: {
    readonly definition: Parameters<typeof definitionWrite>[1]
    readonly items: readonly ChangesetEntryView[]
  },
  at: string,
): Promise<WritePlan | null> {
  const made = definitionWrite(context.site.key, generation.definition, at)
  if (made === 'broken') return null
  const moves: PlannedMove[] = []
  for (const view of generation.items) {
    if (view.born || view.movedFrom === null) continue
    const production = await context.store.findEntryById(context.site.key, view.entry.id, 'head')
    if (production === null) continue
    const { planned } = await moveOf(context, view, production.entry, at)
    moves.push({
      collection: view.entry.collection,
      locale: view.entry.locale,
      slug: view.entry.slug === production.entry.slug ? null : view.entry.slug,
      paths: planned,
    })
  }
  const definition = made === 'none' ? null : await withDeletions(context, made, changeset, moves)
  if (made !== 'none' && definition === null) return null
  return writePlan({
    was: made === 'none' ? context.site : made.was,
    site: context.site,
    view: { changeset },
    items: generation.items,
    moves,
    definition,
  })
}

export async function plannedReferrers(
  context: OperationContext,
  changeset: string,
  generation: Parameters<typeof changesetPlan>[2],
) {
  const plan = await changesetPlan(
    context,
    changeset,
    generation,
    context.clock.now().toISOString(),
  )
  if (plan === null) return []
  const seen = new Set<string>()
  return [
    ...(await changesetReferrers(context, changeset, plan)),
    ...(plan.was === plan.site
      ? []
      : await stableReferrers(context, plan, context.store.lookup(context.site.key, changeset))),
  ].filter(({ entry }) => !seen.has(entry.id) && seen.add(entry.id) !== undefined)
}
