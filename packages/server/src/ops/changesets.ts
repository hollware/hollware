import { generationHash, HollwareError, type GenerationItem } from '@hollware/core'
import { actorOf } from './actor.ts'
import { entrySummary } from './answers.ts'
import type { ChangesetEntryView, StoredChangeset } from '../ports.ts'
import { cursorOf, parseCursor } from './assets.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export const createChangeset: OperationHandler<'create_changeset'> = async (input, context) => ({
  outcome: 'created',
  changeset: await context.store.createChangeset(context.site.key, {
    title: input.title,
    actor: actorOf(context),
  }),
})

export const getChangeset: OperationHandler<'get_changeset'> = async (input, context) => {
  const generation = await generationOf(context, input.id)
  if (generation === null) return { outcome: 'not_found' }
  return {
    outcome: 'ok',
    changeset: generation.changeset,
    hash: generation.hash,
    items: generation.items.map((item) => ({
      entry: entrySummary(item),
      revision: item.revision.id,
      born: item.born,
    })),
  }
}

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

export async function generationOf(
  context: OperationContext,
  id: string,
): Promise<{
  readonly changeset: StoredChangeset
  readonly items: readonly ChangesetEntryView[]
  readonly hash: string
} | null> {
  const site = context.site.key
  for (let read = 0; read < READS; read += 1) {
    const changeset = await context.store.findChangeset(site, id)
    if (changeset === null) return null
    const items = await context.store.changesetItems(site, id)
    const after = await context.store.findChangeset(site, id)
    if (after?.generation !== changeset.generation) continue
    return { changeset, items, hash: await generationHash(items.map(generationItem)) }
  }
  throw new HollwareError(
    'unavailable',
    `The ChangeSet ${id} changed while it was read, ${READS} times.`,
    'Read it again in a moment.',
  )
}

export async function requireOpen(context: OperationContext, id: string): Promise<void> {
  const changeset = await context.store.findChangeset(context.site.key, id)
  if (changeset?.status === 'open') return
  throw notOpen(id)
}

export function liveIn(view: ChangesetEntryView): boolean {
  return view.changed ? !view.unpublish : view.entry.status === 'published'
}

export function notOpen(id: string): HollwareError {
  return new HollwareError(
    'invalid_input',
    `The ChangeSet ${id} is not open in this site.`,
    'Write in an open ChangeSet: list_changesets lists them, and create_changeset opens one.',
  )
}

export const listChangesets: OperationHandler<'list_changesets'> = async (input, context) => {
  const rows = await context.store.listChangesets(context.site.key, {
    status: input.status,
    limit: input.limit + 1,
    cursor: parseCursor(input.cursor),
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    outcome: 'ok',
    changesets: page,
    nextCursor: rows.length > input.limit && last !== undefined ? cursorOf(last) : null,
  }
}

export const abandonChangeset: OperationHandler<'abandon_changeset'> = async (input, context) => {
  const site = context.site.key
  const abandoned = await context.store.abandonChangeset(site, input.id)
  if (abandoned !== null) return { outcome: 'abandoned', changeset: abandoned }
  const changeset = await context.store.findChangeset(site, input.id)
  return changeset === null ? { outcome: 'not_found' } : { outcome: 'not_open', changeset }
}
