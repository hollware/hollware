import { eq, inArray, notInArray, type SQL } from 'drizzle-orm'

import type { EntrySummaryView, ListQuery } from '../ports.ts'
import type { Db } from './d1.ts'
import {
  changesetOf,
  columnsOf,
  pageOf,
  translationKeyOf,
  translationKeysIn,
  underPaths,
  type SummaryRow,
} from './reads.ts'
import { entries } from './site-schema.ts'

function untranslatedIn(db: Db, site: string, query: ListQuery, locales: readonly string[]): SQL {
  return notInArray(
    translationKeyOf(query.view),
    translationKeysIn(db, query.view, [
      eq(entries.siteId, site),
      eq(entries.collection, query.collection),
      inArray(entries.locale, [...locales]),
      underPaths(query.paths, entries.slugPath),
      changesetOf(query.view) === null
        ? undefined
        : underPaths(query.paths, columnsOf(query.view).slugPath),
    ]),
  )
}

function keyOf(query: ListQuery, row: SummaryRow): string | number {
  return (query.view === 'head' ? row.entry.updatedAt : row.sortKey) ?? ''
}

function compare(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export async function pageFallingBack(
  db: Db,
  site: string,
  query: ListQuery,
  order: string,
  rowsOf: (query: ListQuery, conditions: SQL[]) => Promise<readonly SummaryRow[]>,
): Promise<{ readonly entries: readonly EntrySummaryView[]; readonly nextCursor: string | null }> {
  const chain = [query.locale ?? '', ...(query.fallbacks ?? [])]
  const pages = await Promise.all(
    chain.map((locale, at) =>
      rowsOf(
        { ...query, locale },
        at === 0 ? [] : [untranslatedIn(db, site, query, chain.slice(0, at))],
      ),
    ),
  )
  const direction = query.orderBy?.ascending === true ? 1 : -1
  const rows = pages
    .flat()
    .sort(
      (a, b) =>
        direction * (compare(keyOf(query, a), keyOf(query, b)) || compare(a.entry.id, b.entry.id)),
    )
  return pageOf(query, rows, order)
}
