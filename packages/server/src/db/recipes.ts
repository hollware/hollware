import { eq, sql } from 'drizzle-orm'

import type { LayoutBreak, LayoutNamesQuery, LayoutNameRow, View } from '../ports.ts'
import { connect, type D1Like, type Db } from './d1.ts'
import { guardOf } from './writes.ts'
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

export function layoutGuard(db: Db, site: string, breaks: readonly LayoutBreak[]) {
  if (breaks.length === 0) return []
  const field = sql`'$."' || json_extract("b"."value", '$.field') || '"'`
  const named = sql`json_extract("r"."frontmatter", ${field})`
  return [
    guardOf(
      db,
      site,
      sql`exists (select 1 from "entries" as "e" join "revisions" as "r" on "r"."id" = "e"."published_rev" and "r"."site_id" = "e"."site_id" join json_each(${JSON.stringify(breaks)}) as "b" where "e"."site_id" = ${site} and "e"."status" = 'published' and "e"."deleted_at" is null and "e"."collection" = json_extract("b"."value", '$.collection') and json_type("r"."frontmatter", ${field}) = 'text' and case when json_type("b"."value", '$.recipe') = 'text' then ${named} = json_extract("b"."value", '$.recipe') else ${named} <> '' and ${named} not in (select "value" from json_each("b"."value", '$.except')) end)`,
    ),
  ]
}

export function layoutGuardStatements(
  content: D1Like,
  site: string,
  breaks: readonly LayoutBreak[],
): D1PreparedStatement[] {
  return layoutGuard(connect(content), site, breaks).map((statement) => {
    const { sql: text, params } = statement.toSQL()
    return content.prepare(text).bind(...params)
  })
}
