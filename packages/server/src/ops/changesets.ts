import { changesetReferrers } from './referrers.ts'
import {
  generationHash,
  HollwareError,
  PREVIEW_QUERY_PARAM,
  type GenerationItem,
} from '@hollware/core'
import { actorOf } from './actor.ts'
import { itemsAnswer } from './changeset-items.ts'
import type {
  ChangesetEntryView,
  ProductionBase,
  StoredChangeset,
  StoredChangesetReview,
} from '../ports.ts'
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
    base: generation.base,
    review: await context.store.pendingChangesetReview(context.site.key, input.id),
    approval: approvalOf(
      await context.store.lastChangesetDecision(context.site.key, input.id),
      generation,
    ),
    scheduled: await context.store.scheduledActivation(context.site.key, input.id),
    items: await itemsAnswer(context, input.id, generation.items),
    referrers: await changesetReferrers(context, input.id, generation.items),
  }
}

export function approvalOf(
  last: StoredChangesetReview | null,
  now: {
    readonly changeset: StoredChangeset
    readonly hash: string
    readonly base: ProductionBase
  },
) {
  if (last?.status !== 'approved') return null
  const { base, decision, decidedBy, decidedAt } = last
  if (base === null || decision === null || decidedBy === null || decidedAt === null) return null
  const reason =
    last.generation !== now.changeset.generation || last.hash !== now.hash
      ? ('changed' as const)
      : base.activationSeq !== now.base.activationSeq
        ? ('production_moved' as const)
        : null
  return {
    review: last.id,
    status: reason === null ? ('valid' as const) : ('void' as const),
    reason,
    generation: last.generation,
    hash: last.hash,
    base,
    decision,
    decidedBy,
    decidedAt,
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
  readonly base: ProductionBase
} | null> {
  const site = context.site.key
  for (let read = 0; read < READS; read += 1) {
    const base = await context.store.productionBase(site)
    const changeset = await context.store.findChangeset(site, id)
    if (changeset === null) return null
    const items = await context.store.changesetItems(site, id)
    const after = await context.store.findChangeset(site, id)
    if (after?.generation !== changeset.generation) continue
    return {
      changeset,
      items,
      hash: await generationHash(items.map(generationItem)),
      base,
    }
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

export const previewChangeset: OperationHandler<'preview_changeset'> = async (input, context) => {
  const site = context.site.key
  const changeset = await context.store.findChangeset(site, input.id)
  if (changeset === null) return { outcome: 'not_found' }
  if (changeset.status !== 'open') return { outcome: 'not_open', changeset }
  if (context.site.url === null) {
    throw new HollwareError(
      'invalid_input',
      `The site ${site} has no url, so a preview has no page to open.`,
      'Give the site its url with update_site, then ask for the preview again.',
    )
  }
  if (context.previews === undefined || context.previews === null) {
    throw new HollwareError(
      'unavailable',
      'This Hollware cannot make preview links: it has no HOLLWARE_SECRET of 32 characters or more.',
      'Set the Worker secret HOLLWARE_SECRET (`hollware deploy` makes one), then ask again.',
    )
  }
  const page = new URL(input.path, context.site.url)
  if (page.origin !== new URL(context.site.url).origin) {
    throw new HollwareError(
      'invalid_input',
      `The path ${input.path} leads off the site, to ${page.origin}.`,
      'Pass the path of a page of the site, such as /blog/summer/.',
    )
  }
  const minted = await context.previews.mint({
    site,
    target: { changeset: changeset.id, generation: changeset.generation },
    origin: page.origin,
    createdBy: actorOf(context).userId,
  })
  page.searchParams.set(PREVIEW_QUERY_PARAM, minted.ticket)
  return { outcome: 'ok', url: page.href, expiresAt: minted.expiresAt, changeset }
}
