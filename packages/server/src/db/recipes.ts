import { eq, inArray, notInArray, sql } from 'drizzle-orm'

import type { LayoutNamesQuery, LayoutNameRow, View } from '../ports.ts'
import type { Db } from './d1.ts'
import { summaryQuery } from './reads.ts'
import { entries, revisions } from './site-schema.ts'

export async function layoutNames(
  db: Db,
  site: string,
  query: LayoutNamesQuery,
  view: View,
): Promise<readonly LayoutNameRow[]> {
  if (query.collections.length === 0) return []
  const field = `$."${query.field}"`
  const named = sql<string>`json_extract(${revisions.frontmatter}, ${field})`
  const rows = await summaryQuery(db, view, [
    eq(entries.siteId, site),
    inArray(entries.collection, [...query.collections]),
    sql`json_type(${revisions.frontmatter}, ${field}) = 'text'`,
    sql`${named} <> ''`,
    'named' in query ? eq(named, query.named) : notInArray(named, [...query.except, '']),
  ]).limit(query.limit)
  return rows.map((row) => ({
    id: row.entry.id,
    collection: row.entry.collection,
    recipe: String(Reflect.get(Object(JSON.parse(row.revision.frontmatter)), query.field)),
  }))
}
