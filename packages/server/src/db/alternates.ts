import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'

import type { AlternatesQuery, PlacedPage } from '../ports.ts'
import type { Db } from './d1.ts'
import { entries } from './site-schema.ts'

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
          inArray(source.collection, [...query.collections]),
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
        inArray(entries.pageKey, keys),
        eq(entries.locale, query.locale),
        inArray(entries.collection, [...query.collections]),
        sql`${entries.status} = 'published'`,
        isNull(entries.changesetId),
      ),
    )
    .orderBy(asc(entries.collection), asc(entries.slugPath))
}
