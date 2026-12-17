import { eq, or } from 'drizzle-orm'

import type { EntrySummaryView, MenuTargetRow, MenuTargetsQuery, View } from '../ports.ts'
import { chunk } from './chunks.ts'
import type { Db } from './d1.ts'
import {
  byPlace,
  groupOf,
  pageKey,
  pagesOf,
  stagedFirst,
  summaryQuery,
  toEntrySummaryView,
} from './reads.ts'
import { entries } from './site-schema.ts'
import { oneOf } from './lists.ts'

const LINKS = 25

async function sourcesOf(db: Db, site: string, ids: readonly string[], view: View) {
  return new Map((await pagesOf(db, site, ids, view)).map((page) => [page.id, page]))
}

export async function menuTargets(
  db: Db,
  site: string,
  query: MenuTargetsQuery,
  view: View,
): Promise<readonly MenuTargetRow[]> {
  const found: MenuTargetRow[] = []
  for (const links of chunk(query.links, LINKS)) {
    const sources = await sourcesOf(
      db,
      site,
      links.map((link) => link.entry),
      view,
    )
    const known = [...sources.values()]
    if (known.length === 0) continue
    const groups = known.flatMap((source) => (source.group === null ? [] : [source.group]))
    const rows = await summaryQuery(db, view, [
      eq(entries.siteId, site),
      oneOf(
        entries.collection,
        links.map((link) => link.collection),
      ),
      eq(entries.locale, query.locale),
      or(
        oneOf(
          pageKey,
          known.map((source) => source.pageKey),
        ),
        oneOf(groupOf(view), groups),
      ),
    ]).orderBy(...stagedFirst(view))
    const read: EntrySummaryView[] = rows.map(toEntrySummaryView)
    const candidates = view === 'published' ? read.toSorted(byPlace) : read
    const keys = await sourcesOf(
      db,
      site,
      candidates.map((candidate) => candidate.entry.id),
      view,
    )
    for (const link of links) {
      const source = sources.get(link.entry)
      if (source === undefined) continue
      const target = candidates.find(
        ({ entry }) =>
          entry.collection === link.collection &&
          (source.locale === query.locale
            ? keys.get(entry.id)?.pageKey === source.pageKey
            : source.group !== null && entry.translationGroup === source.group),
      )
      found.push({
        ...link,
        from: { collection: source.collection, locale: source.locale },
        target: target ?? null,
      })
    }
  }
  return found
}
