import { newId } from '@hollware/core'
import type { StoredReleaseRecord, TreeScope } from '../ports.ts'
import { actorOf, personInTheLoop } from './actor.ts'
import { eventFor } from './event.ts'
import { treeOf } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

function shown(record: StoredReleaseRecord, current: string | null) {
  return { ...record, current: record.id === current }
}

async function currentOf(context: OperationContext) {
  return (await context.store.productionBase(context.site.key)).releaseId
}

export const listReleases: OperationHandler<'list_releases'> = async (input, context) => {
  const rows = await context.store.listReleases(context.site.key, {
    limit: input.limit + 1,
    cursor: input.cursor === undefined ? null : Number(input.cursor),
  })
  const base = await context.store.productionBase(context.site.key)
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    outcome: 'ok',
    releases: page.map((record) => shown(record, base.releaseId)),
    base,
    nextCursor: rows.length > input.limit && last !== undefined ? String(last.seq) : null,
  }
}

export const getRelease: OperationHandler<'get_release'> = async (input, context) => {
  const found = await context.store.findRelease(context.site.key, input.id)
  if (found === null) return { outcome: 'not_found' }
  const offset = input.cursor === undefined ? 0 : Number(input.cursor)
  const next = offset + input.limit
  return {
    outcome: 'ok',
    release: shown(found.release, await currentOf(context)),
    total: found.changes.length,
    nextCursor: next < found.changes.length ? String(next) : null,
    changes: found.changes.slice(offset, next).map(({ subject, id, entryId, path, entry }) => ({
      subject,
      id,
      entryId,
      path,
      entry,
    })),
  }
}

export const rollbackRelease: OperationHandler<'rollback_release'> = async (input, context) => {
  personInTheLoop(context, 'roll back a release')
  const site = context.site.key
  const releaseId = newId('rel')
  const key = input.idempotencyKey ?? releaseId
  const answered = async (
    release: { readonly id: string },
    restored: string[],
    replayed: boolean,
  ) => {
    const found = await context.store.findRelease(site, release.id)
    if (found === null) throw new Error(`The rollback ${release.id} is not there`)
    return {
      outcome: 'rolled_back' as const,
      release: shown(found.release, await currentOf(context)),
      restored,
      replayed,
    }
  }
  const replay = async () => {
    if (input.idempotencyKey === undefined) return null
    const prior = await context.store.rollbackOf(site, key)
    if (prior === null) return null
    if (prior.targetId !== input.id) return { outcome: 'conflict' as const }
    return answered(prior, [], true)
  }
  const early = await replay()
  if (early !== null) return early
  const target = await context.store.findRelease(site, input.id)
  if (target === null) return { outcome: 'not_found' }
  const plan = await context.store.rollbackPlan(site, target.release)
  if (plan.base.activationSeq !== input.seen.activationSeq) {
    return (await replay()) ?? { outcome: 'conflict' }
  }
  if (plan.entries.length === 0 && plan.redirects.length === 0) return { outcome: 'unchanged' }
  const at = context.clock.now().toISOString()
  const trees = new Map<string, TreeScope>()
  const entries = plan.entries.map(({ id, collection, locale, before, now }) => {
    const tree = treeOf(context.site, collection, locale)
    if (tree !== null) trees.set(`${collection}\u0000${locale}`, tree)
    const published = before.publishedRev !== now.publishedRev
    const moved = before.publishedRev !== null && before.slugPath !== now.slugPath
    const resolved = context.site.collections.get(collection)
    const event =
      !(published || moved) || resolved === undefined
        ? null
        : eventFor({
            kind: before.publishedRev === null ? 'entry.unpublished' : 'entry.published',
            site: context.site,
            collection: resolved,
            entry: {
              id,
              collection,
              locale,
              slug: before.slug,
              translationGroup: now.translationGroup,
            },
            slugPath: before.publishedRev === null ? now.slugPath : before.slugPath,
            at,
          })
    return { id, before, published, event }
  })
  const written = await context.store.rollbackRelease(site, {
    target: input.id,
    key,
    releaseId,
    base: plan.base,
    actor: actorOf(context),
    entries,
    redirects: plan.redirects,
    trees: [...trees.values()],
  })
  if (written.outcome !== 'rolled_back') return { outcome: written.outcome }
  const events = entries.flatMap(({ event }) => (event === null ? [] : [event.id]))
  if (events.length > 0 && !written.replayed) context.notify?.(events)
  return answered(
    written.release,
    entries.filter(({ event }) => event !== null).map(({ id }) => id),
    written.replayed,
  )
}
