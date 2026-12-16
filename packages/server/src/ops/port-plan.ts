import type { MergeConflict } from '@hollware/core'
import type { ChangesetEntryView, PortItem, PortSource } from '../ports.ts'
import { collectionOfEntry, requireCollection } from './collections.ts'
import { NO_CHOICES, placeAt, planMerge, sideOf, type Choices, type Side } from './rebase.ts'
import type { verdictView } from './answers.ts'
import type { OperationContext } from './types.ts'

export type PortPlan =
  | { readonly ok: false; readonly conflicts: readonly MergeConflict[] }
  | {
      readonly ok: true
      readonly item: PortItem
      readonly written: {
        readonly markdown: string
        readonly verdict: ReturnType<typeof verdictView>
      } | null
    }

async function oursOf(context: OperationContext, view: ChangesetEntryView): Promise<Side> {
  const published = view.entry.publishedRevision
  if (view.revised || published === null || published === view.revision.id) return view.revision
  return (await context.store.findRevision(context.site.key, published)) ?? view.revision
}

export async function planPort(
  context: OperationContext,
  changeset: string,
  view: ChangesetEntryView,
  source: PortSource,
  choices: Choices = NO_CHOICES,
): Promise<PortPlan> {
  const target = collectionOfEntry(context.site, view.entry)
  const from = requireCollection(context.site, source.collection)
  const place = placeAt(view.entry.slugPath)
  const ours = await oursOf(context, view)
  const sourceSide = (revision: Side | null) =>
    sideOf(context, from, source.entryId, revision, place)
  const merged = await planMerge(
    context,
    changeset,
    {
      collection: target,
      entry: view.entry,
      base: await sourceSide(source.base),
      ours: await sideOf(context, target, view.entry.id, ours, place),
      theirs: await sourceSide(source.revision),
      prior: ours,
      others: [source.revision],
      translatedFrom: view.revision.translatedFrom,
    },
    choices,
  )
  if (!merged.ok) return merged
  const item = {
    entryId: view.entry.id,
    expectedVersion: view.entry.version,
    translationGroup: merged.translationGroup,
    port: null,
  }
  if (merged.markdown === ours.markdown) {
    return { ok: true, item: { ...item, revision: null }, written: null }
  }
  return {
    ok: true,
    item: { ...item, revision: merged.revision },
    written: { markdown: merged.markdown, verdict: merged.verdict },
  }
}
