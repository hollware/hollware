import { HollwareError } from '@hollware/core'
import { actorOf } from './actor.ts'
import { entrySummary } from './answers.ts'
import type { ChangesetEntryView } from '../ports.ts'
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
  const changeset = await context.store.findChangeset(context.site.key, input.id)
  if (changeset === null) return { outcome: 'not_found' }
  const items = await context.store.changesetItems(context.site.key, input.id)
  return {
    outcome: 'ok',
    changeset,
    items: items.map((item) => ({
      entry: entrySummary(item),
      revision: item.revision.id,
      born: item.born,
    })),
  }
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
