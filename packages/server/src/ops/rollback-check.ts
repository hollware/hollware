import { canonicalJson, HollwareError } from '@hollware/core'
import type { DefinitionChange, RollbackPlan } from '../ports.ts'
import { compileCandidate, invalidCandidate, isGovernedPath } from './candidate.ts'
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

export async function checkedRollback(
  context: OperationContext,
  release: string,
  plan: RollbackPlan,
): Promise<DefinitionChange[]> {
  const { definition } = plan.definition
  if (definition === null) return [...plan.definition.before]
  const current: unknown = JSON.parse(definition)
  const changes = await Promise.all(
    plan.definition.before.map((change) => restamped(context, current, change)),
  )
  const next = applied(current, changes)
  const made = compileCandidate(context.site.key, next)
  if ('problems' in made) throw invalidCandidate(`The rollback to ${release}`, made.problems)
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
