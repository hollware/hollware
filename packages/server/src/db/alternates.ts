import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'

import type { AlternatesQuery, LinkedPage, LinkedPagesQuery, PlacedPage } from '../ports.ts'
import type { Db } from './d1.ts'
import { changesetItems, entries } from './site-schema.ts'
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
  const item = alias(changesetItems, 'origin_item')
  const staged = query.changeset
  const path =
    staged === undefined
      ? source.slugPath
      : sql<string>`coalesce(${item.slugPath},${source.slugPath})`
  const rows = db
    .select({
      collection: source.collection,
      locale: source.locale,
      slugPath: path,
      to:
        staged === undefined
          ? entries.slugPath
          : sql<string>`coalesce(${changesetItems.slugPath},${entries.slugPath})`,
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
  const matching = and(
    eq(source.siteId, site),
    oneOf(
      source.collection,
      query.pages.map((page) => page.collection),
    ),
    oneOf(
      path,
      query.pages.map((page) => page.slugPath),
    ),
    eq(entries.collection, query.collection),
  )
  const visible = (page: typeof entries | typeof source) =>
    and(
      query.publishing?.length
        ? sql`(${page.status}='published' or ${oneOf(page.id, query.publishing)})`
        : sql`${page.status}='published'`,
      query.retiring?.length ? sql`not ${oneOf(page.id, query.retiring)}` : undefined,
      isNull(page.changesetId),
      isNull(page.deletedAt),
    )
  const found =
    staged === undefined
      ? await rows.where(and(matching, visible(source), visible(entries)))
      : await rows
          .leftJoin(
            item,
            and(
              eq(item.siteId, source.siteId),
              eq(item.entryId, source.id),
              eq(item.changesetId, staged),
            ),
          )
          .leftJoin(
            changesetItems,
            and(
              eq(changesetItems.siteId, entries.siteId),
              eq(changesetItems.entryId, entries.id),
              eq(changesetItems.changesetId, staged),
            ),
          )
          .where(
            and(
              matching,
              sql`coalesce(${source.changesetId},${staged})=${staged} and not coalesce(${item.unpublish},0) and (${item.revisionId} is not null or ${source.status}='published')`,
              sql`coalesce(${entries.changesetId},${staged})=${staged} and not coalesce(${changesetItems.unpublish},0) and (${changesetItems.revisionId} is not null or ${entries.status}='published')`,
              isNull(entries.deletedAt),
              isNull(source.deletedAt),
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
