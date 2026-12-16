import { eq, sql } from 'drizzle-orm'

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
    sql`${entries.collection} in (select value from json_each(${JSON.stringify(query.collections)}))`,
    sql`json_type(${revisions.frontmatter}, ${field}) = 'text'`,
    sql`${named} <> ''`,
    'named' in query
      ? eq(named, query.named)
      : 'pairs' in query
        ? sql`(${entries.collection}, ${named}) in (select json_extract(value, '$[0]'), json_extract(value, '$[1]') from json_each(${JSON.stringify(query.pairs)}))`
        : sql`${named} not in (select value from json_each(${JSON.stringify(query.except)}))`,
  ]).limit(query.limit)
  return rows.map((row) => ({
    id: row.entry.id,
    collection: row.entry.collection,
    recipe: String(Reflect.get(Object(JSON.parse(row.revision.frontmatter)), query.field)),
  }))
}
