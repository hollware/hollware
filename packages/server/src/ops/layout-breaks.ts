import {
  boundFields,
  layoutOf,
  layoutViolation,
  storedRecipe,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { LayoutNameRow, LayoutScope, View } from '../ports.ts'
import { recipeViolations } from './recipes.ts'
import type { OperationContext } from './types.ts'

export interface BrokenEntry {
  readonly entry: string
  readonly collection: string
  readonly recipe: string
  readonly field: string | null
  readonly violation: Violation
}

type Bound = ReadonlyMap<string, readonly string[]>

type Selection = { readonly field: string | null; readonly default: string | null }

function boundOf(site: ResolvedSite): Bound {
  return new Map(
    Object.entries(site.recipes).flatMap(([name, raw]) => {
      const parsed = storedRecipe.safeParse(raw)
      return parsed.success ? [[name, boundFields(parsed.data)] as const] : []
    }),
  )
}

function readable(collection: ResolvedCollection): boolean {
  const edition = collection.edition
  return edition === null || (edition.state === 'ready' && edition.visibility !== 'private')
}

export function servedIn(site: ResolvedSite | null, name: string): ResolvedCollection | null {
  const collection = site?.collections.get(name)
  return collection === undefined || !readable(collection) ? null : collection
}

function selectionOf(site: ResolvedSite, collection: ResolvedCollection): Selection {
  const layout = layoutOf(site.layouts, collection.name, collection.edition?.family)
  return { field: layout?.field ?? null, default: layout?.default ?? null }
}

function missingIn(collection: ResolvedCollection, bound: readonly string[]): string[] {
  return bound.filter((field) => !Object.hasOwn(collection.fields, field))
}

function sameBound(one: Bound, other: Bound): boolean {
  if (one.size !== other.size) return false
  for (const [name, bound] of one) {
    const was = other.get(name)
    if (was === undefined || was.length !== bound.length) return false
    if (bound.some((field, index) => was[index] !== field)) return false
  }
  return true
}

function sameKeys(
  one: Readonly<Record<string, unknown>>,
  other: Readonly<Record<string, unknown>>,
) {
  const keys = Object.keys(one)
  return keys.length === Object.keys(other).length && keys.every((key) => Object.hasOwn(other, key))
}

function holding(collection: ResolvedCollection, recipes: Bound): string[] {
  return [...recipes].flatMap(([name, bound]) =>
    missingIn(collection, bound).length === 0 ? [name] : [],
  )
}

export function layoutScopes(before: ResolvedSite | null, after: ResolvedSite): LayoutScope[] {
  if (before === after) return []
  const recipes = boundOf(after)
  const had: Bound = before === null ? new Map() : boundOf(before)
  const kept = sameBound(recipes, had)
  const scopes: LayoutScope[] = []
  for (const collection of after.collections.values()) {
    if (!readable(collection)) continue
    const now = selectionOf(after, collection)
    if (now.field === null && now.default === null) continue
    const was = before === null ? null : servedIn(before, collection.name)
    const then = was === null || before === null ? null : selectionOf(before, was)
    const same = then !== null && then.field === now.field && then.default === now.default
    if (same && kept && was !== null && sameKeys(was.fields, collection.fields)) continue
    const ok: string[] = []
    const fresh: string[] = []
    for (const [name, bound] of recipes) {
      const missing = missingIn(collection, bound)
      if (missing.length === 0) {
        ok.push(name)
        continue
      }
      if (was === null) continue
      const old = had.get(name)
      const gone = old === undefined ? null : new Set(missingIn(was, old))
      if (gone === null || missing.some((field) => !gone.has(field))) fresh.push(name)
    }
    if (was !== null) fresh.push(...[...had.keys()].filter((name) => !recipes.has(name)))
    if (same && fresh.length === 0 && was !== null) {
      const before = new Set(holding(was, had))
      if (ok.length === before.size && ok.every((name) => before.has(name))) continue
    }
    scopes.push({ collection: collection.name, ...now, was: then, ok, fresh })
  }
  return scopes
}

function identityOf(violation: Violation): string {
  const params = Object(violation.params)
  return JSON.stringify([
    Reflect.get(params, 'recipe') ?? null,
    Reflect.get(params, 'field') ?? null,
  ])
}

export function addedViolations(
  before: readonly Violation[],
  after: readonly Violation[],
): Violation[] {
  const held = new Map<string, number>()
  for (const one of before) held.set(identityOf(one), (held.get(identityOf(one)) ?? 0) + 1)
  return after.filter((one) => {
    const left = held.get(identityOf(one)) ?? 0
    if (left === 0) return true
    held.set(identityOf(one), left - 1)
    return false
  })
}

function fieldOf(violation: Violation): string | null {
  const field: unknown = Reflect.get(Object(violation.params), 'field')
  return typeof field === 'string' ? field : null
}

function brokenOf(
  before: ResolvedSite | null,
  after: ResolvedSite,
  scope: LayoutScope,
  row: LayoutNameRow,
  held: boolean,
): BrokenEntry | null {
  const collection = after.collections.get(row.collection)
  if (collection === undefined) return null
  const now = recipeViolations(after, collection, row.recipe, scope.field)
  const was = servedIn(before, row.collection)
  const then =
    before === null ||
    was === null ||
    scope.was === null ||
    row.was === null ||
    row.was === undefined
      ? []
      : recipeViolations(before, was, row.was, scope.was.field)
  const violation = held
    ? now[0]
    : (addedViolations(then, now)[0] ?? now[0] ?? layoutViolation(row.recipe, scope.field))
  if (violation === undefined) return null
  return {
    entry: row.id,
    collection: row.collection,
    recipe: row.recipe,
    field: fieldOf(violation),
    violation,
  }
}

export async function entriesBreaking(
  context: OperationContext,
  change: { readonly before: ResolvedSite | null; readonly after: ResolvedSite },
  scopes: readonly LayoutScope[],
  view: View,
  query: { readonly limit: number; readonly held: boolean },
): Promise<BrokenEntry[]> {
  if (scopes.length === 0) return []
  const byName = new Map(scopes.map((scope) => [scope.collection, scope]))
  const rows = await context.store.layoutNames(context.site.key, { scopes, ...query }, view)
  return rows.flatMap((row) => {
    const scope = byName.get(row.collection)
    const one =
      scope === undefined ? null : brokenOf(change.before, change.after, scope, row, query.held)
    return one === null ? [] : [one]
  })
}

export const HELD_LISTED = 20

export interface LayoutDelta {
  readonly scopes: readonly LayoutScope[]
  readonly broken: BrokenEntry | null
  readonly held: readonly BrokenEntry[]
  readonly truncated: boolean
}

export async function layoutDelta(
  context: OperationContext,
  change: { readonly before: ResolvedSite | null; readonly after: ResolvedSite },
  view: View,
): Promise<LayoutDelta> {
  const scopes = layoutScopes(change.before, change.after)
  const [broken] = await entriesBreaking(context, change, scopes, view, { limit: 1, held: false })
  if (broken !== undefined) return { scopes, broken, held: [], truncated: false }
  const held = await entriesBreaking(context, change, scopes, view, {
    limit: HELD_LISTED + 1,
    held: true,
  })
  return {
    scopes,
    broken: null,
    held: held.slice(0, HELD_LISTED),
    truncated: held.length > HELD_LISTED,
  }
}

export function layoutWarningsOf(site: ResolvedSite, delta: LayoutDelta) {
  if (delta.held.length === 0) return {}
  return {
    layoutWarnings: delta.held.map(({ entry, collection, recipe, field }) => {
      const edition = site.collections.get(collection)?.edition ?? null
      return {
        entry,
        collection: edition === null ? collection : edition.family,
        ...(edition === null ? {} : { contentVersion: edition.key }),
        recipe,
        field,
      }
    }),
    ...(delta.truncated ? { layoutWarningsTruncated: true as const } : {}),
  }
}

export type LayoutWarnings = ReturnType<typeof layoutWarningsOf>
