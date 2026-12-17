import { HollwareError } from '@hollware/core'
import { eventFor } from './event.ts'
import { actorOf } from './actor.ts'
import { collectionOfEntry } from './collections.ts'
import { entrySummary } from './answers.ts'
import { lookupFor, warningKey } from './changeset.ts'
import { liveIn } from './changesets.ts'
import { menusLinking } from './menu-read.ts'
import { notOpen } from './changeset-open.ts'
import { brokenReferrers, type Retiring } from './referrers.ts'
import { unexpectedAnswer } from './errors.ts'
import { childrenView, TREE_ATTEMPTS, treeOf } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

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

export const unpublish: OperationHandler<'unpublish'> = async (input, context) =>
  input.changeset === undefined
    ? unpublishAttempt(input, context, TREE_ATTEMPTS)
    : unpublishIn(input.id, input.changeset, context)

async function unpublishAttempt(
  input: Parameters<OperationHandler<'unpublish'>>[0],
  context: OperationContext,
  attempts: number,
): ReturnType<OperationHandler<'unpublish'>> {
  const actor = actorOf(context)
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
    case 'conflict':
      if (attempts > 1) return unpublishAttempt(input, context, attempts - 1)
      throw new HollwareError(
        'conflict',
        `The entry ${entry.id} kept changing while it was being unpublished, so it was left as it is.`,
        'Try again in a moment.',
      )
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
