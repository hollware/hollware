import { actorOf } from './actor.ts'
import { entrySummary } from './answers.ts'
import { menusLinking } from './menu-read.ts'
import type { OperationContext, OperationHandler } from './types.ts'
import { blockingReferrers, unpublish } from './unpublish.ts'

export async function unpublishAccepting(context: OperationContext, id: string) {
  const first = await unpublish({ id, acknowledgeWarnings: [] }, context)
  if (first.outcome !== 'needs_acknowledgement') return first
  const acknowledgeWarnings = (first.referrers ?? []).flatMap(({ verdict }) =>
    verdict.warnings.map(({ contract, path }) => ({ contract, path })),
  )
  return unpublish({ id, acknowledgeWarnings }, context)
}

export const scheduleUnpublish: OperationHandler<'schedule_unpublish'> = async (input, context) => {
  const site = context.site.key
  const found = await context.store.findEntryById(site, input.id, 'head')
  if (found === null) return { outcome: 'not_found' }
  if (input.unpublishAt === null) {
    await context.store.cancelUnpublish(site, input.id)
    return { outcome: 'cancelled', entry: entrySummary(found), unpublishAt: null }
  }
  if (found.entry.status !== 'published')
    return { outcome: 'not_published', entry: entrySummary(found) }
  const at = new Date(input.unpublishAt)
  if (at.getTime() <= context.clock.now().getTime()) {
    const now = await unpublishAccepting(context, input.id)
    switch (now.outcome) {
      case 'unpublished':
        return { outcome: 'unpublished', ...(now.entry === undefined ? {} : { entry: now.entry }) }
      case 'has_children':
        return {
          outcome: 'has_children',
          ...(now.entry === undefined ? {} : { entry: now.entry }),
          ...(now.children === undefined ? {} : { children: now.children }),
        }
      case 'blocked':
      case 'needs_acknowledgement':
        return {
          outcome: 'blocked',
          ...(now.entry === undefined ? {} : { entry: now.entry }),
          referrers: now.referrers ?? [],
          ...(now.menus === undefined ? {} : { menus: now.menus }),
        }
      case 'not_found':
        return { outcome: 'not_found' }
    }
  }
  const menus = menusLinking(context.site, input.id)
  if (menus.length > 0) {
    return { outcome: 'blocked', entry: entrySummary(found), referrers: [], menus }
  }
  const referrers = await blockingReferrers(context, found.entry)
  if (referrers.length > 0) return { outcome: 'blocked', entry: entrySummary(found), referrers }
  const written = await context.store.scheduleUnpublish(site, {
    entryId: input.id,
    at: at.toISOString(),
    actor: actorOf(context),
  })
  if (written !== 'scheduled') return { outcome: written }
  return { outcome: 'scheduled', entry: entrySummary(found), unpublishAt: at.toISOString() }
}
