import { generationHash, HollwareError, type GenerationItem } from '@hollware/core'
import type {
  ChangesetEntryView,
  ContentStore,
  HeldDefinition,
  ProductionBase,
  StoredChangeset,
} from '../ports.ts'
import { hashedChanges } from './promotion.ts'
import type { Pinned } from './types.ts'
import { Transient } from '../ports.ts'

function generationItem(view: ChangesetEntryView): GenerationItem {
  const { entry } = view
  return {
    entry: entry.id,
    collection: entry.collection,
    locale: entry.locale,
    born: view.born,
    place:
      view.born || view.movedFrom !== null
        ? { slug: entry.slug, slugPath: entry.slugPath, parentId: entry.parentId }
        : null,
    unpublish: view.unpublish,
    markdown: view.revised ? view.revision.markdown : null,
  }
}

const READS = 3

export function movedSinceChecked(id: string): HollwareError {
  return new HollwareError(
    'conflict',
    `The ChangeSet ${id} changed between the check of this grant and its read.`,
    'Read it again: the grant is checked against the ChangeSet as it is then.',
  )
}

export async function unopened(
  store: ContentStore,
  site: string,
  id: string | null,
): Promise<HollwareError | null> {
  return id === null || (await store.findChangeset(site, id))?.status === 'open'
    ? null
    : new HollwareError(
        'insufficient_scope',
        `This token is bounded to the ChangeSet ${id}, which this site does not hold open: it is not here, or it was abandoned or activated. The token reaches nothing.`,
        'Open a ChangeSet, then create a new token bounded to it: hollware token create … --changeset <id>.',
      )
}

export async function generationOf(
  context: {
    readonly store: ContentStore
    readonly site: { readonly key: string }
    readonly pinned?: Pinned
  },
  id: string,
): Promise<{
  readonly changeset: StoredChangeset
  readonly items: readonly ChangesetEntryView[]
  readonly definition: HeldDefinition
  readonly hash: string
  readonly base: ProductionBase
} | null> {
  const site = context.site.key
  for (let read = 0; read < READS; read += 1) {
    const base = await context.store.productionBase(site)
    const changeset = await context.store.findChangeset(site, id)
    if (changeset === null) return null
    const items = await context.store.changesetItems(site, id)
    const definition = await context.store.changesetDefinition(site, id)
    const after = await context.store.findChangeset(site, id)
    if (after?.generation !== changeset.generation) continue
    const hash = await generationHash(items.map(generationItem), hashedChanges(definition))
    const { pinned } = context
    if (
      pinned !== undefined &&
      pinned.changeset === id &&
      (pinned.generation !== changeset.generation || pinned.hash !== hash)
    ) {
      throw movedSinceChecked(id)
    }
    return { changeset, items, definition, hash, base }
  }
  throw new Transient(
    'unavailable',
    `The ChangeSet ${id} changed while it was read, ${READS} times.`,
    'Read it again in a moment.',
  )
}

export function liveIn(view: ChangesetEntryView): boolean {
  return view.changed ? !view.unpublish : view.entry.status === 'published'
}
