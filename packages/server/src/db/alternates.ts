import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'

import type { AlternatesQuery, LinkedPage, LinkedPagesQuery, PlacedPage } from '../ports.ts'
import type { Db } from './d1.ts'
import { entries } from './site-schema.ts'
import { oneOf, within } from './lists.ts'

export async function alternatesOf(
  db: Db,
  site: string,
  query: AlternatesQuery,
): Promise<readonly PlacedPage[]> {
  const source = alias(entries, 'source')
  const page = query.page
  const named =
    'entryId' in page
      ? eq(source.id, page.entryId)
      : and(
          eq(source.locale, query.locale),
          oneOf(source.collection, query.collections),
          'slugPath' in page ? eq(source.slugPath, page.slugPath) : eq(source.slug, page.slug),
          sql`${source.status} = 'published'`,
          isNull(source.changesetId),
        )
  const keys = db
    .select({ key: source.pageKey })
    .from(source)
    .where(and(eq(source.siteId, site), named))
  return db
    .select({ collection: entries.collection, slugPath: entries.slugPath })
    .from(entries)
    .where(
      and(
        eq(entries.siteId, site),
        within(entries.pageKey, keys),
        eq(entries.locale, query.locale),
        oneOf(entries.collection, query.collections),
        sql`${entries.status} = 'published'`,
        isNull(entries.changesetId),
      ),
    )
    .orderBy(asc(entries.collection), asc(entries.slugPath))
}

export async function linkedPages(
  db: Db,
  site: string,
  query: LinkedPagesQuery,
): Promise<readonly LinkedPage[]> {
  if (query.pages.length === 0) return []
  const source = alias(entries, 'source')
  const found = await db
    .select({
      collection: source.collection,
      locale: source.locale,
      slugPath: source.slugPath,
      to: entries.slugPath,
    })
    .from(source)
    .innerJoin(
      entries,
      and(
        eq(entries.siteId, source.siteId),
        eq(entries.pageKey, source.pageKey),
        eq(entries.locale, source.locale),
      ),
    )
    .where(
      and(
        eq(source.siteId, site),
        oneOf(
          source.collection,
          query.pages.map((page) => page.collection),
        ),
        oneOf(
          source.slugPath,
          query.pages.map((page) => page.slugPath),
        ),
        sql`${source.status} = 'published'`,
        isNull(source.changesetId),
        eq(entries.collection, query.collection),
        sql`${entries.status} = 'published'`,
        isNull(entries.changesetId),
      ),
    )
  return found.filter((one) =>
    query.pages.some(
      (page) =>
        page.collection === one.collection &&
        page.locale === one.locale &&
        page.slugPath === one.slugPath,
    ),
  )
}
