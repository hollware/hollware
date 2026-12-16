import { eq, sql } from 'drizzle-orm'

import type { LayoutNamesQuery, LayoutNameRow, LayoutScope, View } from '../ports.ts'
import type { Db } from './d1.ts'
import { chosenRecipe, SCOPES, scopeChunks, scopeMatch } from './layout-scopes.ts'
import { summaryQuery } from './reads.ts'
import { entries, revisions } from './site-schema.ts'

function frontmatterOf(text: string): Readonly<Record<string, unknown>> {
  return Object(JSON.parse(text))
}

async function scoped(
  db: Db,
  site: string,
  query: {
    readonly scopes: readonly LayoutScope[]
    readonly held: boolean
    readonly limit: number
  },
  view: View,
): Promise<readonly LayoutNameRow[]> {
  const byName = new Map(query.scopes.map((scope) => [scope.collection, scope]))
  const [head = '', tail = ''] = scopeMatch(
    '"revisions"."frontmatter"',
    '"entries"."collection"',
    query.held,
  ).split(SCOPES)
  const found: LayoutNameRow[] = []
  for (const chunk of scopeChunks(query.scopes)) {
    const rows = await summaryQuery(db, view, [
      eq(entries.siteId, site),
      sql`${sql.raw(head)}${chunk}${sql.raw(tail)}`,
    ]).limit(query.limit - found.length)
    for (const row of rows) {
      const scope = byName.get(row.entry.collection)
      if (scope === undefined) continue
      const frontmatter = frontmatterOf(row.revision.frontmatter)
      found.push({
        id: row.entry.id,
        collection: row.entry.collection,
        recipe: chosenRecipe(frontmatter, scope) ?? '',
        was: scope.was === null ? null : chosenRecipe(frontmatter, scope.was),
      })
    }
    if (found.length >= query.limit) break
  }
  return found
}

export async function layoutNames(
  db: Db,
  site: string,
  query: LayoutNamesQuery,
  view: View,
): Promise<readonly LayoutNameRow[]> {
  if ('scopes' in query) return query.scopes.length === 0 ? [] : scoped(db, site, query, view)
  if (query.collections.length === 0) return []
  const field = `$."${query.field}"`
  const named = sql<string>`json_extract(${revisions.frontmatter}, ${field})`
  const rows = await summaryQuery(db, view, [
    eq(entries.siteId, site),
    sql`${entries.collection} in (select value from json_each(${JSON.stringify(query.collections)}))`,
    sql`json_type(${revisions.frontmatter}, ${field}) = 'text'`,
    sql`${named} <> ''`,
    'named' in query
      ? eq(named, query.named)
      : sql`${named} not in (select value from json_each(${JSON.stringify(query.except)}))`,
  ]).limit(query.limit)
  return rows.map((row) => ({
    id: row.entry.id,
    collection: row.entry.collection,
    recipe: String(Reflect.get(Object(JSON.parse(row.revision.frontmatter)), query.field)),
  }))
}
