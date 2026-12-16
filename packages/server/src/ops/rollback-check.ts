import { canonicalJson, HollwareError, type ResolvedSite, type Violation } from '@hollware/core'
import type { DefinitionChange, RollbackPlan } from '../ports.ts'
import { addedProblems, assessCandidate, invalidCandidate, isGovernedPath } from './candidate.ts'
import { menuLinksOf } from './menus.ts'
import { applied, revisionOf, valueAt } from './promotion.ts'
import type { OperationContext } from './types.ts'

function unrevised(value: unknown): string {
  return canonicalJson({ ...Object(value), revision: 0 })
}

async function restamped(
  context: OperationContext,
  current: unknown,
  change: DefinitionChange,
): Promise<DefinitionChange> {
  if (change.value === null || !isGovernedPath(change.path)) return change
  const value: unknown = JSON.parse(change.value)
  if (revisionOf(value) === null) return change
  const live = valueAt(current, change.path)
  if (live !== null && unrevised(JSON.parse(live)) === unrevised(value)) {
    return { path: change.path, value: live }
  }
  const revision = (await context.store.definitionCeiling(context.site.key, change.path)) + 1
  return { path: change.path, value: canonicalJson({ ...Object(value), revision }) }
}

async function brokenLinks(context: OperationContext, plan: RollbackPlan, next: unknown) {
  const links = menuLinksOf(next)
  if (links.length === 0) return []
  const ids = [...new Set(links.map((link) => link.entry))]
  const live = new Set(
    (await context.store.findSummaries(context.site.key, ids, 'published')).map(
      (view) => view.entry.id,
    ),
  )
  const restored = new Map(
    plan.entries.map((entry) => [entry.id, entry.before.publishedRev !== null]),
  )
  return links.filter((link) => !(restored.get(link.entry) ?? live.has(link.entry)))
}

const READS_AT_ONCE = 10

async function frontmatterOf(context: OperationContext, revision: string | null) {
  if (revision === null) return null
  return (await context.store.findRevision(context.site.key, revision))?.frontmatter ?? null
}

async function servedViolations(
  context: OperationContext,
  site: ResolvedSite,
  name: string,
  revision: string | null,
): Promise<Violation[]> {
  const { servedIn } = await import('./layout-breaks.ts')
  const collection = servedIn(site, name)
  if (collection === null) return []
  const frontmatter = await frontmatterOf(context, revision)
  if (frontmatter === null) return []
  const { layoutViolations } = await import('./recipes.ts')
  return layoutViolations(site, collection, frontmatter)
}

async function restoredBreak(
  context: OperationContext,
  live: ResolvedSite,
  after: ResolvedSite,
  entry: RollbackPlan['entries'][number],
) {
  if (entry.before.publishedRev === entry.now.publishedRev && live === after) return null
  const restored = await servedViolations(
    context,
    after,
    entry.collection,
    entry.before.publishedRev,
  )
  if (restored.length === 0) return null
  const held = await servedViolations(
    context,
    live,
    entry.collection,
    entry.now.trashed ? null : entry.now.publishedRev,
  )
  const { addedViolations } = await import('./layout-breaks.ts')
  const [violation] = addedViolations(held, restored)
  return violation === undefined ? null : { id: entry.id, violation }
}

export async function layoutsHeld(
  context: OperationContext,
  planned: RollbackPlan['entries'],
  live: ResolvedSite,
  after: ResolvedSite,
): Promise<void> {
  const { layoutScopes, entriesBreaking } = await import('./layout-breaks.ts')
  const scopes = layoutScopes(live, after)
  const moving = new Set(planned.map(({ id }) => id))
  const [kept] = (
    await entriesBreaking(context, { before: live, after }, scopes, 'published', {
      limit: moving.size + 1,
      held: false,
    })
  ).filter(({ entry }) => !moving.has(entry))
  if (kept !== undefined) {
    throw new HollwareError(
      'conflict',
      `The entry ${kept.entry} would stay published with a layout that does not hold: ${kept.violation.message}`,
      'Name another recipe in the entry and publish it first.',
    )
  }
  for (let start = 0; start < planned.length; start += READS_AT_ONCE) {
    const found = await Promise.all(
      planned
        .slice(start, start + READS_AT_ONCE)
        .map((entry) => restoredBreak(context, live, after, entry)),
    )
    const broken = found.find((one) => one !== null)
    if (broken !== undefined && broken !== null) {
      throw new HollwareError(
        'conflict',
        `The entry ${broken.id} would go back to a revision whose layout does not hold: ${broken.violation.message}`,
        broken.violation.fix,
      )
    }
  }
}

export function liveSite(context: OperationContext, definition: string | null): ResolvedSite {
  if (definition === null) return context.site
  return assessCandidate(context.site.key, JSON.parse(definition)).site ?? context.site
}

export async function checkedRollback(
  context: OperationContext,
  release: string,
  plan: RollbackPlan,
): Promise<DefinitionChange[]> {
  const { definition } = plan.definition
  const live = liveSite(context, definition)
  if (definition === null) {
    await layoutsHeld(context, plan.entries, live, live)
    return [...plan.definition.before]
  }
  const current: unknown = JSON.parse(definition)
  const changes = await Promise.all(
    plan.definition.before.map((change) => restamped(context, current, change)),
  )
  const next = applied(current, changes)
  const made = assessCandidate(context.site.key, next)
  const added = addedProblems(assessCandidate(context.site.key, current).problems, made.problems)
  if (added.length > 0 || made.site === null) {
    throw invalidCandidate(`The rollback to ${release}`, added.length > 0 ? added : made.problems)
  }
  await layoutsHeld(context, plan.entries, live, made.site)
  const broken = await brokenLinks(context, plan, next)
  if (broken.length > 0) {
    const named = broken.map((link) => `${link.menu} (${link.item}) to ${link.entry}`).join(', ')
    throw new HollwareError(
      'conflict',
      `The rollback to ${release} would leave menus linking entries it takes off the site: ${named}.`,
      'Take those links out of the menus with set_menu in a ChangeSet that goes live first, or roll back to a later release.',
    )
  }
  return changes
}
