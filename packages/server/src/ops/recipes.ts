import {
  boundFields,
  canonicalJson,
  layoutOf,
  layoutRecipeName,
  layoutViolation,
  newId,
  RECIPE_LIMITS,
  storedLayout,
  storedRecipe,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { ChangesetDefinition, HeldDefinition } from '../ports.ts'
import { unmendedProblems, compileCandidate } from './candidate.ts'
import { requireOpen } from './changeset-open.ts'
import { applied, nextRevision, pendingAt, recordPending, valueAt } from './promotion.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Problem = { path: string; message: string; fix: string }

type Path = readonly string[]

export function definitionOf(held: ChangesetDefinition): unknown {
  return held.definition === null ? null : JSON.parse(held.definition)
}

export function heldValue(held: HeldDefinition, path: Path): unknown {
  const pending = pendingAt(held, path)
  const text = pending === undefined ? valueAt(definitionOf(held), path) : pending.value
  return text === null ? null : JSON.parse(text)
}

export async function heldAt(context: OperationContext, changeset: string) {
  await requireOpen(context, changeset)
  return context.store.changesetDefinition(context.site.key, changeset)
}

export function issuesOf(at: string, issues: readonly { path: PropertyKey[]; message: string }[]) {
  return issues.map((issue) => ({
    path: `${at}${issue.path.map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`)).join('')}`,
    message: issue.message,
    fix: 'Change it as the message says, then set it again.',
  }))
}

export function conflict(currentRevision: number) {
  return { outcome: 'conflict' as const, currentRevision }
}

function revisionIn(value: unknown): number {
  const revision: unknown = Reflect.get(Object(value), 'revision')
  return typeof revision === 'number' ? revision : 0
}

export function candidateProblems(
  context: OperationContext,
  held: HeldDefinition,
  path: Path,
  value: unknown,
): Problem[] {
  const base = applied(definitionOf(held), held.changes)
  const next = applied(base, [{ path, value: value === null ? null : canonicalJson(value) }])
  return [...unmendedProblems(context.site.key, base, next)]
}

export async function record(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
  path: Path,
  value: unknown,
) {
  const changes = [{ path, value: value === null ? null : canonicalJson(value) }]
  if ((await recordPending(context, changeset, held, changes)) === 'recorded') return null
  return conflict(revisionIn(heldValue(await heldAt(context, changeset), path)))
}

export function localeProblems(
  site: ResolvedSite,
  at: string,
  texts: Readonly<Record<string, string>>,
) {
  return Object.keys(texts)
    .filter((locale) => !site.locales.includes(locale))
    .map((locale) => ({
      path: `${at}.${locale}`,
      message: `names ${JSON.stringify(locale)}, which is no locale of the site`,
      fix: `Write it in the locales of the site: ${site.locales.join(', ')}.`,
    }))
}

function boundsProblems(held: HeldDefinition, path: Path, value: unknown, at: string) {
  const next = applied(definitionOf(held), [...held.changes, { path, value: canonicalJson(value) }])
  const recipes = valueAt(next, ['recipes']) ?? '{}'
  const problems: Problem[] = []
  if (Object.keys(JSON.parse(recipes)).length > RECIPE_LIMITS.recipes) {
    problems.push({
      path: at,
      message: `would make the site's recipes more than ${RECIPE_LIMITS.recipes}`,
      fix: 'Delete a recipe with delete_recipe first.',
    })
  }
  if (new TextEncoder().encode(recipes).length > RECIPE_LIMITS.bytes) {
    problems.push({
      path: at,
      message: `would make the site's recipes weigh more than ${RECIPE_LIMITS.bytes} bytes`,
      fix: 'Keep fewer nodes or shorter texts.',
    })
  }
  return problems
}

export const setRecipe: OperationHandler<'set_recipe'> = async (input, context) => {
  const site = context.site
  const path = ['recipes', input.name]
  const held = await heldAt(context, input.changeset)
  const current = storedRecipe.safeParse(heldValue(held, path))
  const recipe = current.success ? current.data : null
  const revision = recipe?.revision ?? 0
  if (input.revision !== revision) return conflict(revision)
  const at = `sites.${site.key}.recipes.${input.name}`
  const ids = new Set(recipe?.nodes.map((node) => node.id))
  const problems: Problem[] = localeProblems(site, `${at}.label`, input.label ?? {})
  const nodes = input.nodes.map((node, index) => {
    const where = `${at}.nodes[${index}]`
    if (node.id !== undefined && !ids.has(node.id)) {
      problems.push({
        path: `${where}.id`,
        message: `is ${node.id}, which is no node of the recipe`,
        fix: 'Keep the id get_recipe answered, or leave it out for a new node.',
      })
    }
    if (node.bind !== undefined && 'text' in node.bind) {
      problems.push(...localeProblems(site, `${where}.bind.text`, node.bind.text))
    }
    return {
      id: node.id ?? newId('rcn'),
      depth: node.depth,
      kind: node.kind,
      props: node.props ?? {},
      ...(node.bind === undefined ? {} : { bind: node.bind }),
    }
  })
  if (problems.length > 0) return { outcome: 'invalid', problems }
  const next = await nextRevision(context, path)
  const parsed = storedRecipe.safeParse({ revision: next, label: input.label ?? {}, nodes })
  if (!parsed.success) return { outcome: 'invalid', problems: issuesOf(at, parsed.error.issues) }
  const value = parsed.data
  const unchanged =
    recipe !== null &&
    canonicalJson({ ...recipe, revision }) === canonicalJson({ ...value, revision })
  if (unchanged) return { outcome: 'unchanged', revision }
  const bounds = [
    ...boundsProblems(held, path, value, at),
    ...candidateProblems(context, held, path, value),
  ]
  if (bounds.length > 0) return { outcome: 'invalid', problems: bounds }
  return (
    (await record(context, input.changeset, held, path, value)) ?? {
      outcome: 'recorded',
      revision: value.revision,
    }
  )
}

function layoutsIn(held: HeldDefinition) {
  const all = valueAt(applied(definitionOf(held), held.changes), ['layouts'])
  return Object.entries<unknown>(all === null ? {} : JSON.parse(all)).flatMap(([name, raw]) => {
    const parsed = storedLayout.safeParse(raw)
    return parsed.success ? [{ collection: name, layout: parsed.data }] : []
  })
}

function reach(context: OperationContext, held: HeldDefinition) {
  const next = applied(definitionOf(held), held.changes)
  const made = compileCandidate(context.site.key, next)
  const site = 'site' in made ? made.site : context.site
  const layouts: Record<string, unknown> = JSON.parse(valueAt(next, ['layouts']) ?? '{}')
  const recipes: Record<string, unknown> = JSON.parse(valueAt(next, ['recipes']) ?? '{}')
  const byField = new Map<string, ResolvedCollection[]>()
  for (const collection of site.collections.values()) {
    if (collection.edition?.state === 'deleted') continue
    const field = layoutOf(layouts, collection.name, collection.edition?.family)?.field ?? null
    if (field !== null) byField.set(field, [...(byField.get(field) ?? []), collection])
  }
  return { byField, recipes }
}

async function namingEntries(
  context: OperationContext,
  changeset: string,
  byField: ReadonlyMap<string, readonly ResolvedCollection[]>,
  query: { readonly named: string } | { readonly except: readonly string[] },
  limit: number,
) {
  const found = []
  for (const [field, collections] of byField) {
    const rows = await context.store.layoutNames(
      context.site.key,
      { collections: collections.map(({ name }) => name), field, limit, ...query },
      { changeset },
    )
    found.push(...rows)
    if (found.length >= limit) break
  }
  return found.slice(0, limit)
}

export const deleteRecipe: OperationHandler<'delete_recipe'> = async (input, context) => {
  const path = ['recipes', input.name]
  const held = await heldAt(context, input.changeset)
  const current = storedRecipe.safeParse(heldValue(held, path))
  if (!current.success) return { outcome: 'not_found' }
  const revision = current.data.revision
  if (input.revision !== revision) return conflict(revision)
  const collections = layoutsIn(held)
    .filter(({ layout }) => layout.default === input.name)
    .map(({ collection }) => collection)
  const { byField } = reach(context, held)
  const entries = await namingEntries(context, input.changeset, byField, { named: input.name }, 100)
  if (collections.length > 0 || entries.length > 0) {
    return { outcome: 'blocked', usedBy: { collections, entries: entries.map((row) => row.id) } }
  }
  return (await record(context, input.changeset, held, path, null)) ?? { outcome: 'recorded' }
}

export const getRecipe: OperationHandler<'get_recipe'> = async (input, context) => {
  const path = ['recipes', input.name]
  if (input.changeset === undefined) {
    const parsed = storedRecipe.safeParse(context.site.recipes[input.name])
    if (!parsed.success) return { outcome: 'not_found' }
    const defaultFor = Object.keys(context.site.layouts).filter(
      (collection) => layoutOf(context.site.layouts, collection)?.default === input.name,
    )
    return { outcome: 'ok', recipe: parsed.data, defaultFor }
  }
  const held = await heldAt(context, input.changeset)
  const parsed = storedRecipe.safeParse(
    JSON.parse(valueAt(applied(definitionOf(held), held.changes), path) ?? 'null'),
  )
  if (!parsed.success) return { outcome: 'not_found' }
  const defaultFor = layoutsIn(held)
    .filter(({ layout }) => layout.default === input.name)
    .map(({ collection }) => collection)
  return { outcome: 'ok', recipe: parsed.data, defaultFor }
}

export const setLayout: OperationHandler<'set_layout'> = async (input, context) => {
  const path = ['layouts', input.collection]
  const held = await heldAt(context, input.changeset)
  const current = storedLayout.safeParse(heldValue(held, path))
  const layout = current.success ? current.data : null
  const revision = layout?.revision ?? 0
  if (input.revision !== revision) return conflict(revision)
  const none = input.default === null && input.field === null
  if (layout === null && none) return { outcome: 'unchanged', revision }
  if (layout !== null && layout.default === input.default && layout.field === input.field) {
    return { outcome: 'unchanged', revision }
  }
  const value = none
    ? null
    : {
        revision: await nextRevision(context, path),
        default: input.default,
        field: input.field,
      }
  const problems = candidateProblems(context, held, path, value)
  if (problems.length > 0) return { outcome: 'invalid', problems }
  return (
    (await record(context, input.changeset, held, path, value)) ?? {
      outcome: 'recorded',
      ...(value === null ? {} : { revision: value.revision }),
    }
  )
}

function unbound(name: string, layoutField: string | null, field: string): Violation {
  return {
    ...layoutViolation(name, layoutField),
    message: `The recipe ${JSON.stringify(name)} binds ${JSON.stringify(field)}, which is no field of the collection.`,
    fix: 'Name a recipe that binds fields of the collection.',
    params: { recipe: name, field },
  }
}

export async function brokenLayouts(
  context: OperationContext,
  changeset: string,
  held: HeldDefinition,
): Promise<{ readonly failedEntry: string; readonly violation: Violation } | null> {
  const { byField, recipes } = reach(context, held)
  const names = Object.keys(recipes)
  const [row] = await namingEntries(context, changeset, byField, { except: names }, 1)
  if (row !== undefined)
    return { failedEntry: row.id, violation: layoutViolation(row.recipe, null) }
  const parsed = Object.entries(recipes).flatMap(([name, raw]) => {
    const recipe = storedRecipe.safeParse(raw)
    return recipe.success ? [{ name, bound: boundFields(recipe.data) }] : []
  })
  for (const [field, collections] of byField) {
    const pairs = collections.flatMap((collection) =>
      parsed
        .filter(({ bound }) => bound.some((one) => !Object.hasOwn(collection.fields, one)))
        .map(({ name }) => [collection.name, name] as const),
    )
    if (pairs.length === 0) continue
    const [found] = await context.store.layoutNames(
      context.site.key,
      { collections: [...new Set(pairs.map(([name]) => name))], field, pairs, limit: 1 },
      { changeset },
    )
    if (found === undefined) continue
    const fields = collections.find(({ name }) => name === found.collection)?.fields ?? {}
    const missing = parsed
      .find(({ name }) => name === found.recipe)
      ?.bound.find((one) => !Object.hasOwn(fields, one))
    if (missing !== undefined) {
      return { failedEntry: found.id, violation: unbound(found.recipe, field, missing) }
    }
  }
  return null
}

export function layoutViolations(
  site: ResolvedSite,
  collection: ResolvedCollection,
  frontmatter: Readonly<Record<string, unknown>>,
): Violation[] {
  const layout = layoutOf(site.layouts, collection.name, collection.edition?.family)
  const name = layoutRecipeName(layout, frontmatter)
  if (layout === null || name === null) return []
  const parsed = storedRecipe.safeParse(site.recipes[name])
  if (!parsed.success) return [layoutViolation(name, layout.field)]
  return boundFields(parsed.data)
    .filter((field) => !Object.hasOwn(collection.fields, field))
    .map((field) => unbound(name, layout.field, field))
}
