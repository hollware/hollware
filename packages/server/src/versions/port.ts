import { and, eq, isNull, sql } from 'drizzle-orm'

import type { Db } from '../db/d1.ts'
import { seenIn } from '../db/reads.ts'
import { entries, revisions } from '../db/site-schema.ts'
import type { PortRevision, PortSource } from '../ports.ts'
import { oneOf } from '../db/lists.ts'

function revisionOf(row: {
  readonly id: string
  readonly markdown: string
  readonly frontmatter: string
}): PortRevision {
  const frontmatter: Readonly<Record<string, unknown>> = JSON.parse(row.frontmatter)
  return { id: row.id, markdown: row.markdown, frontmatter }
}

export async function portSource(
  db: Db,
  site: string,
  revision: string,
  changeset: string,
): Promise<PortSource | null> {
  const [found] = await db
    .select({
      id: revisions.id,
      markdown: revisions.markdown,
      frontmatter: revisions.frontmatter,
      line: revisions.changesetId,
      createdAt: revisions.createdAt,
      order: sql<number>`${revisions}.rowid`,
      entryId: entries.id,
      collection: entries.collection,
      locale: entries.locale,
      pageKey: entries.pageKey,
    })
    .from(revisions)
    .innerJoin(
      entries,
      and(eq(entries.siteId, revisions.siteId), eq(entries.id, revisions.entryId)),
    )
    .where(
      and(
        eq(revisions.siteId, site),
        eq(revisions.id, revision),
        isNull(entries.deletedAt),
        seenIn(changeset),
        sql`(${revisions.changesetId} is null or ${revisions.changesetId} = ${changeset})`,
      ),
    )
    .limit(1)
  if (found === undefined) return null
  const [before] = await db
    .select({ id: revisions.id, markdown: revisions.markdown, frontmatter: revisions.frontmatter })
    .from(revisions)
    .where(
      and(
        eq(revisions.siteId, site),
        eq(revisions.entryId, found.entryId),
        sql`(${revisions.changesetId} is null or ${revisions.changesetId} is ${found.line})`,
        sql`(${revisions.createdAt} < ${found.createdAt} or (${revisions.createdAt} = ${found.createdAt} and ${revisions}.rowid < ${found.order}))`,
      ),
    )
    .orderBy(sql`${revisions.createdAt} desc`, sql`${revisions}.rowid desc`)
    .limit(1)
  return {
    entryId: found.entryId,
    collection: found.collection,
    locale: found.locale,
    pageKey: found.pageKey ?? found.entryId,
    revision: revisionOf(found),
    base: before === undefined ? null : revisionOf(before),
  }
}

export async function pagesOf(
  db: Db,
  site: string,
  changeset: string,
  page: {
    readonly pageKey: string
    readonly locale: string
    readonly collections: readonly string[]
  },
): Promise<ReadonlyMap<string, string>> {
  if (page.collections.length === 0) return new Map()
  const rows = await db
    .select({ collection: entries.collection, id: entries.id })
    .from(entries)
    .where(
      and(
        eq(entries.siteId, site),
        eq(entries.pageKey, page.pageKey),
        eq(entries.locale, page.locale),
        oneOf(entries.collection, page.collections),
        isNull(entries.deletedAt),
        seenIn(changeset),
      ),
    )
    .orderBy(entries.collection, entries.id)
  const found = new Map<string, string>()
  for (const row of rows) if (!found.has(row.collection)) found.set(row.collection, row.id)
  return found
}
