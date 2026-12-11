import { eventFor } from './event.ts'
import { actorOf } from './actor.ts'
import { collectionOfEntry } from './collections.ts'
import { entrySummary } from './answers.ts'
import { liveIn, notOpen } from './changesets.ts'
import { unexpectedAnswer } from './errors.ts'
import { childrenView, treeOf } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export const unpublish: OperationHandler<'unpublish'> = async (input, context) => {
  if (input.changeset !== undefined) return unpublishIn(input.id, input.changeset, context)
  const actor = actorOf(context)
  const found = await context.store.findEntryById(context.site.key, input.id, 'head')
  if (found === null) return { outcome: 'not_found' }
  const { entry } = found
  const event = eventFor({
    kind: 'entry.unpublished',
    site: context.site,
    collection: collectionOfEntry(context.site, entry),
    entry: {
      id: entry.id,
      collection: entry.collection,
      locale: entry.locale,
      slug: entry.slug,
      translationGroup: entry.translationGroup,
    },
    slugPath: entry.slugPath,
    at: context.clock.now().toISOString(),
  })
  const written = await context.store.unpublish(context.site.key, {
    entryId: input.id,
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
