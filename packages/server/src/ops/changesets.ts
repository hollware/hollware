import { actorOf } from './actor.ts'
import { cursorOf, parseCursor } from './assets.ts'
import type { OperationHandler } from './types.ts'

export const createChangeset: OperationHandler<'create_changeset'> = async (input, context) => ({
  outcome: 'created',
  changeset: await context.store.createChangeset(context.site.key, {
    title: input.title,
    actor: actorOf(context),
  }),
})

export const getChangeset: OperationHandler<'get_changeset'> = async (input, context) => {
  const changeset = await context.store.findChangeset(context.site.key, input.id)
  return changeset === null ? { outcome: 'not_found' } : { outcome: 'ok', changeset }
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
