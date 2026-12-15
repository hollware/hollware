import { and, eq, inArray, or, sql } from 'drizzle-orm'

import type { EntrySummaryView, MenuTargetRow, MenuTargetsQuery, View } from '../ports.ts'
import { chunk } from './chunks.ts'
import type { Db } from './d1.ts'
import { groupOf, summaryQuery, toEntrySummaryView } from './reads.ts'
import { entries } from './site-schema.ts'

const LINKS = 25

const pageKey = sql<string>`coalesce(${entries.pageKey}, ${entries.id})`

interface Source {
  readonly locale: string
  readonly pageKey: string
  readonly group: string | null
}

async function sourcesOf(db: Db, site: string, ids: readonly string[], view: View) {
  const rows = await db
    .select({ id: entries.id, locale: entries.locale, pageKey, group: groupOf(view) })
    .from(entries)
    .where(and(eq(entries.siteId, site), inArray(entries.id, [...ids])))
  return new Map<string, Source>(rows.map(({ id, ...source }) => [id, source]))
}

async function keysOf(db: Db, site: string, ids: readonly string[]) {
  const keys = new Map<string, string>()
  for (const some of chunk(ids, 80)) {
    const rows = await db
      .select({ id: entries.id, pageKey })
      .from(entries)
      .where(and(eq(entries.siteId, site), inArray(entries.id, some)))
    for (const row of rows) keys.set(row.id, row.pageKey)
  }
  return keys
}

export async function menuTargets(
  db: Db,
  site: string,
  query: MenuTargetsQuery,
  view: View,
): Promise<readonly MenuTargetRow[]> {
  const found: MenuTargetRow[] = []
  for (const links of chunk(query.links, LINKS)) {
    const sources = await sourcesOf(db, site, [...new Set(links.map((link) => link.entry))], view)
    const known = [...sources.values()]
    if (known.length === 0) continue
    const groups = known.flatMap((source) => (source.group === null ? [] : [source.group]))
    const rows = await summaryQuery(db, view, [
      eq(entries.siteId, site),
      inArray(entries.collection, [...new Set(links.map((link) => link.collection))]),
      eq(entries.locale, query.locale),
      or(
        inArray(pageKey, [...new Set(known.map((source) => source.pageKey))]),
        inArray(groupOf(view), [...new Set(groups)]),
      ),
    ])
    const candidates: EntrySummaryView[] = rows.map(toEntrySummaryView)
    const keys = await keysOf(
      db,
      site,
      candidates.map((candidate) => candidate.entry.id),
    )
    for (const link of links) {
      const source = sources.get(link.entry)
      if (source === undefined) continue
      const target = candidates.find(
        ({ entry }) =>
          entry.collection === link.collection &&
          (source.locale === query.locale
            ? keys.get(entry.id) === source.pageKey
            : source.group !== null && entry.translationGroup === source.group),
      )
      if (target !== undefined) found.push({ ...link, target })
    }
  }
  return found
}
