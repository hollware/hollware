import { HollwareError } from '@hollware/core'
import { eventFor } from './event.ts'
import { actorOf } from './actor.ts'
import { collectionOfEntry } from './collections.ts'
import { entrySummary } from './answers.ts'
import { lookupFor, warningKey } from './changeset.ts'
import { liveIn } from './changesets.ts'
import { menusLinking } from './menu-read.ts'
import { notOpen } from './changeset-open.ts'
import {
  definitionChanged,
  productionBasis,
  productionChanged,
  withLiveDefinition,
} from './layout-basis.ts'
import { brokenReferrers, type Retiring } from './referrers.ts'
import { unexpectedAnswer } from './errors.ts'
import { childrenView, TREE_ATTEMPTS, treeOf } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export class Superseded extends HollwareError {
  constructor(entry: string) {
    super(
      'conflict',
      `The unpublication of the entry ${entry} was replaced or cancelled while it ran, so nothing was written.`,
      'Read the entry with get_entry for what is scheduled now.',
    )
  }
}

function referrersOf(context: OperationContext, entry: Omit<Retiring, 'unpublished'>) {
  return brokenReferrers(
    context,
    [{ ...entry, unpublished: true }],
    lookupFor(context.store.lookup(context.site.key), new Set(), new Set([entry.id])),
  )
}

export async function blockingReferrers(
  context: OperationContext,
  entry: Omit<Retiring, 'unpublished'>,
) {
  return (await referrersOf(context, entry)).filter(({ verdict }) => !verdict.ok)
}

export const unpublish: OperationHandler<'unpublish'> = async (input, context) => {
  if (input.changeset !== undefined) return unpublishIn(input.id, input.changeset, context)
  return unpublishNow(input, context, TREE_ATTEMPTS)
}

async function unpublishNow(
  input: Parameters<typeof unpublish>[0],
  context: OperationContext,
  attempts: number,
): ReturnType<OperationHandler<'unpublish'>> {
  const actor = actorOf(context)
  const basis = await productionBasis(context)
  const found = await context.store.findEntryById(context.site.key, input.id, 'head')
  if (found === null) return { outcome: 'not_found' }
  const { entry } = found
  if (entry.status === 'published') {
    const menus = menusLinking(context.site, entry.id)
    if (menus.length > 0) return { outcome: 'blocked', entry: entrySummary(found), menus }
    const referrers = await referrersOf(context, entry)
    const acknowledged = new Set(input.acknowledgeWarnings.map(warningKey))
    if (referrers.some(({ verdict }) => !verdict.ok)) {
      return { outcome: 'blocked', entry: entrySummary(found), referrers }
    }
    if (
      context.warningsAccepted !== true &&
      referrers.some(({ verdict }) =>
        verdict.warnings.some((warning) => !acknowledged.has(warningKey(warning))),
      )
    ) {
      return { outcome: 'needs_acknowledgement', entry: entrySummary(found), referrers }
    }
  }
  const event = eventFor({
    kind: 'entry.unpublished',
    site: context.site,
    collection: collectionOfEntry(context.site, entry),
    entry,
    slugPath: entry.slugPath,
    at: context.clock.now().toISOString(),
  })
  const written = await context.store.unpublish(context.site.key, {
    entryId: input.id,
    expectedVersion: entry.version,
    actor,
    event,
    tree: treeOf(context.site, entry.collection, entry.locale),
    basis,
    ...(context.due === undefined ? {} : { due: context.due }),
  })
  switch (written.outcome) {
    case 'unpublished':
      if (entry.status === 'published') context.notify?.([event.id])
      return { outcome: 'unpublished', entry: entrySummary(written.view) }
    case 'has_children':
      return {
        outcome: 'has_children',
        entry: entrySummary(written.view),
        children: await childrenView(context, written.view.entry, 'published'),
      }
    case 'not_found':
      return { outcome: 'not_found' }
    case 'definition_changed':
      if (attempts === 1) throw definitionChanged(`the unpublication of ${input.id}`)
      return unpublishNow(input, await withLiveDefinition(context), attempts - 1)
    case 'conflict':
    case 'production_changed':
      if (attempts === 1) throw productionChanged(`the unpublication of ${input.id}`)
      return unpublishNow(input, context, attempts - 1)
    case 'superseded':
      throw new Superseded(input.id)
    case 'taken':
    case 'too_large':
      throw unexpectedAnswer(context, 'unpublish', written)
  }
}

async function unpublishIn(
  id: string,
  changeset: string,
  context: OperationContext,
): ReturnType<OperationHandler<'unpublish'>> {
  const site = context.site.key
  const found = await context.store.findEntryByIdIn(site, changeset, id)
  if (found === null) return { outcome: 'not_found' }
  const children = (await context.store.childrenIn(site, changeset, id)).filter(liveIn)
  if (children.length > 0) {
    return {
      outcome: 'has_children',
      entry: entrySummary(found),
      children: children.map((child) => entrySummary(child)),
    }
  }
  const written = await context.store.unpublishIn(site, changeset, id)
  switch (written.outcome) {
    case 'unpublished':
      return { outcome: 'unpublished', entry: entrySummary(written.view) }
    case 'not_open':
      throw notOpen(changeset)
    case 'not_found':
    case 'conflict':
    case 'taken':
    case 'too_large':
      return { outcome: 'not_found' }
  }
}
