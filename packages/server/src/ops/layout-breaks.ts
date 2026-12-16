import {
  boundFields,
  layoutOf,
  layoutViolation,
  storedRecipe,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { LayoutBreak, LayoutNameRow, View } from '../ports.ts'
import type { OperationContext } from './types.ts'

export interface BrokenEntry {
  readonly entry: string
  readonly collection: string
  readonly recipe: string
  readonly field: string | null
  readonly violation: Violation
}

export interface Breaks {
  readonly added: readonly LayoutBreak[]
  readonly held: readonly LayoutBreak[]
}

function recipesOf(site: ResolvedSite): Map<string, readonly string[]> {
  return new Map(
    Object.entries(site.recipes).flatMap(([name, raw]) => {
      const parsed = storedRecipe.safeParse(raw)
      return parsed.success ? [[name, boundFields(parsed.data)] as const] : []
    }),
  )
}

function served(site: ResolvedSite | null, name: string): ResolvedCollection | null {
  const collection = site?.collections.get(name)
  return collection === undefined || collection.edition?.state === 'deleted' ? null : collection
}

function selectorOf(site: ResolvedSite | null, collection: ResolvedCollection | null) {
  if (site === null || collection === null) return null
  return layoutOf(site.layouts, collection.name, collection.edition?.family)?.field ?? null
}

function missingIn(collection: ResolvedCollection, bound: readonly string[]): string[] {
  return bound.filter((field) => !Object.hasOwn(collection.fields, field))
}

export function layoutBreaks(before: ResolvedSite | null, after: ResolvedSite): Breaks {
  const added: LayoutBreak[] = []
  const held: LayoutBreak[] = []
  const recipes = recipesOf(after)
  const had = before === null ? new Map<string, readonly string[]>() : recipesOf(before)
  for (const collection of after.collections.values()) {
    const field = selectorOf(after, served(after, collection.name))
    if (field === null) continue
    const was = served(before, collection.name)
    const same = was !== null && selectorOf(before, was) === field
    for (const [recipe, bound] of recipes) {
      const old = had.get(recipe)
      for (const missing of missingIn(collection, bound)) {
        const kept = same && old !== undefined && missingIn(was, old).includes(missing)
        ;(kept ? held : added).push({ collection: collection.name, field, recipe, missing })
      }
    }
    const names = [...recipes.keys()]
    if (!same) {
      added.push({ collection: collection.name, field, except: names })
      continue
    }
    for (const recipe of had.keys()) {
      if (!recipes.has(recipe)) {
        added.push({ collection: collection.name, field, recipe, missing: null })
      }
    }
    held.push({
      collection: collection.name,
      field,
      except: [...new Set([...names, ...had.keys()])],
    })
  }
  return { added, held }
}

function violationOf(found: LayoutBreak, row: LayoutNameRow): Violation {
  if (!('missing' in found) || found.missing === null) {
    return layoutViolation(row.recipe, found.field)
  }
  return {
    ...layoutViolation(row.recipe, found.field),
    message: `The recipe ${JSON.stringify(row.recipe)} binds ${JSON.stringify(found.missing)}, which is no field of the collection.`,
    fix: 'Name a recipe that binds fields of the collection.',
    params: { recipe: row.recipe, field: found.missing },
  }
}

function matching(breaks: readonly LayoutBreak[], row: LayoutNameRow): LayoutBreak | undefined {
  return breaks.find(
    (one) =>
      one.collection === row.collection &&
      ('recipe' in one ? one.recipe === row.recipe : !one.except.includes(row.recipe)),
  )
}

export async function entriesBreaking(
  context: OperationContext,
  breaks: readonly LayoutBreak[],
  view: View,
  limit: number,
): Promise<BrokenEntry[]> {
  const fields = [...new Set(breaks.map(({ field }) => field))]
  const found: BrokenEntry[] = []
  for (const field of fields) {
    const named = breaks.filter((one) => one.field === field && 'recipe' in one)
    const open = breaks.filter((one) => one.field === field && 'except' in one)
    const queries = [
      ...(named.length === 0
        ? []
        : [
            {
              collections: [...new Set(named.map(({ collection }) => collection))],
              pairs: named.flatMap((one) =>
                'recipe' in one ? [[one.collection, one.recipe] as const] : [],
              ),
            },
          ]),
      ...[...new Set(open.map((one) => ('except' in one ? JSON.stringify(one.except) : '')))].map(
        (except) => ({
          collections: open
            .filter((one) => 'except' in one && JSON.stringify(one.except) === except)
            .map(({ collection }) => collection),
          except: JSON.parse(except) as string[],
        }),
      ),
    ]
    for (const query of queries) {
      const rows = await context.store.layoutNames(
        context.site.key,
        { ...query, field, limit: limit - found.length },
        view,
      )
      for (const row of rows) {
        const one = matching(breaks, row)
        if (one === undefined) continue
        found.push({
          entry: row.id,
          collection: row.collection,
          recipe: row.recipe,
          field: 'missing' in one ? one.missing : null,
          violation: violationOf(one, row),
        })
      }
      if (found.length >= limit) return found
    }
  }
  return found
}

export const HELD_LISTED = 20

export async function layoutDelta(
  context: OperationContext,
  breaks: Breaks,
  view: View,
): Promise<{
  readonly broken: BrokenEntry | null
  readonly held: readonly BrokenEntry[]
}> {
  const [broken] = await entriesBreaking(context, breaks.added, view, 1)
  if (broken !== undefined) return { broken, held: [] }
  return { broken: null, held: await entriesBreaking(context, breaks.held, view, HELD_LISTED) }
}

export function heldView(held: readonly BrokenEntry[]) {
  return held.map(({ entry, collection, recipe, field }) => ({ entry, collection, recipe, field }))
}
