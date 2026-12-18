import { newId, type ResolvedSite } from '@hollware/core'
import type { RollbackPlan, StoredReleaseRecord, TreeScope } from '../ports.ts'
import { actorOf, personInTheLoop } from './actor.ts'
import { eventFor } from './event.ts'
import { preparingHeld } from './preparing.ts'
import { definitionWrite, mirrored } from './promotion.ts'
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

export function restoredEntries(
  planned: RollbackPlan['entries'],
  at: string,
  live: ResolvedSite,
  next: ResolvedSite,
) {
  const trees = new Map<string, TreeScope>()
  const entries = planned.map(({ id, collection, locale, before, now, groups }) => {
    const tree = treeOf(live, collection, locale)
    if (tree !== null) trees.set(`${collection}\u0000${locale}`, tree)
    const published = before.publishedRev !== now.publishedRev
    const moved = before.publishedRev !== null && before.slugPath !== now.slugPath
    const site = before.publishedRev === null ? live : next
    const resolved = site.collections.get(collection)
    const event =
      !(published || moved) || resolved === undefined
        ? null
        : eventFor({
            kind: before.publishedRev === null ? 'entry.unpublished' : 'entry.published',
            site,
            collection: resolved,
            entry: {
              id,
              collection,
              locale,
              slug: before.publishedRev === null ? now.slug : before.slug,
              translationGroup: groups.before,
              publishedGroup: groups.now,
            },
            slugPath: before.publishedRev === null ? now.slugPath : before.slugPath,
            at,
          })
    return { id, before, published, event }
  })
  return { entries, trees: [...trees.values()] }
}

export const rollbackRelease: OperationHandler<'rollback_release'> = async (input, context) => {
  personInTheLoop(context, 'roll back a release')
  const site = context.site.key
  const releaseId = newId('rel')
  const target = await context.store.findRelease(site, input.id)
  if (target === null) return { outcome: 'not_found' }
  const plan = await context.store.rollbackPlan(site, target.release)
  if (plan.base.activationSeq !== input.seen.activationSeq) return { outcome: 'conflict' }
  const at = context.clock.now().toISOString()
  const { checkedRollback, liveSite } = await import('./rollback-check.ts')
  const changes = await checkedRollback(context, input.id, plan)
  const definition = definitionWrite(
    site,
    { version: plan.definition.version, definition: plan.definition.definition, changes },
    at,
  )
  if (definition === 'broken') return { outcome: 'conflict' }
  const restores = definition === 'none' ? null : definition
  if (restores !== null) {
    await preparingHeld(context, JSON.parse(restores.before), JSON.parse(restores.write.definition))
  }
  if (plan.entries.length === 0 && plan.redirects.length === 0 && restores === null) {
    return { outcome: 'unchanged' }
  }
  const live = liveSite(context, plan.definition.definition)
  const { entries, trees } = restoredEntries(plan.entries, at, live, restores?.site ?? live)
  const written = await context.store.rollbackRelease(site, {
    target: input.id,
    releaseId,
    base: plan.base,
    actor: actorOf(context),
    entries,
    redirects: plan.redirects,
    trees,
    definition: restores === null ? null : { ...restores.write, promotions: [], fresh: true },
    basis: { version: plan.definition.version },
  })
  if (written.outcome !== 'rolled_back') return { outcome: written.outcome }
  const events = entries.flatMap(({ event }) => (event === null ? [] : [event.id]))
  if (events.length > 0) context.notify?.(events)
  if (restores !== null) await mirrored(context, restores.before, restores.write)
  const found = await context.store.findRelease(site, written.release.id)
  if (found === null) throw new Error(`The rollback ${written.release.id} is not there`)
  return {
    outcome: 'rolled_back',
    release: shown(found.release, await currentOf(context)),
    restored: entries.filter(({ event }) => event !== null).map(({ id }) => id),
  }
}
