import { collectionSchemaVersion, fieldHashes, type ResolvedSite } from '@hollware/core'
import { and, eq, isNull } from 'drizzle-orm'

import { connect, type D1Like } from '../db/d1.ts'
import { entries, revisions } from '../db/site-schema.ts'
import { insertSections } from '../db/statements.ts'
import { firstSections } from '../ops/sections.ts'

export const BACKFILL_BATCH = 20

export async function backfillSections(
  content: D1Like,
  site: ResolvedSite,
  now: string,
  limit = BACKFILL_BATCH,
): Promise<number> {
  const db = connect(content)
  const page = await db
    .select({
      id: revisions.id,
      entryId: revisions.entryId,
      markdown: revisions.markdown,
      frontmatter: revisions.frontmatter,
      collection: entries.collection,
    })
    .from(revisions)
    .innerJoin(
      entries,
      and(eq(entries.id, revisions.entryId), eq(entries.siteId, revisions.siteId)),
    )
    .where(and(eq(revisions.siteId, site.key), isNull(revisions.schemaVersion)))
    .limit(limit)
  for (const revision of page) {
    const collection = site.collections.get(revision.collection)
    const sections =
      collection === undefined
        ? []
        : await firstSections(site, collection, revision.entryId, revision.markdown)
    await db.batch([
      db
        .update(revisions)
        .set({
          schemaVersion: collection === undefined ? '' : await collectionSchemaVersion(collection),
          fieldHashes: JSON.stringify(await fieldHashes(JSON.parse(revision.frontmatter))),
          updatedAt: now,
        })
        .where(and(eq(revisions.id, revision.id), eq(revisions.siteId, site.key))),
      ...insertSections(db, { site: site.key, revisionId: revision.id, sections, now }),
    ])
  }
  return page.length
}
