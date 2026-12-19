import { newId } from '@hollware/core'
import type { D1Like } from './d1.ts'

const PURGED = 'EXISTS (SELECT 1 FROM entry_purges WHERE site_id = ?1 AND entry_id = ?2)'

const CHILDREN = [
  `DELETE FROM review_comments WHERE site_id = ?1 AND (entry_id = ?2 OR review_id IN (SELECT id FROM reviews WHERE site_id = ?1 AND entry_id = ?2)) AND ${PURGED}`,
  `DELETE FROM review_items WHERE site_id = ?1 AND (entry_id = ?2 OR review_id IN (SELECT id FROM reviews WHERE site_id = ?1 AND entry_id = ?2)) AND ${PURGED}`,
  `DELETE FROM review_agent_runs WHERE site_id = ?1 AND review_id IN (SELECT id FROM reviews WHERE site_id = ?1 AND entry_id = ?2) AND ${PURGED}`,
  `DELETE FROM reviews WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM deliveries WHERE site_id = ?1 AND event_id IN (SELECT id FROM outbox WHERE site_id = ?1 AND entry_id = ?2) AND ${PURGED}`,
  `DELETE FROM outbox WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM schedules WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM unpublishes WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM redirects WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM production_changes WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM entry_embeddings WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM publications WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM operations WHERE site_id = ?1 AND instr(result, ?2) > 0 AND ${PURGED}`,
  `UPDATE changeset_items SET parent_id = NULL WHERE site_id = ?1 AND parent_id = ?2 AND ${PURGED}`,
  `DELETE FROM changeset_items WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM published_links WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM revision_blocks WHERE site_id = ?1 AND revision_id IN (SELECT id FROM revisions WHERE site_id = ?1 AND entry_id = ?2) AND ${PURGED}`,
  `DELETE FROM revision_sections WHERE site_id = ?1 AND revision_id IN (SELECT id FROM revisions WHERE site_id = ?1 AND entry_id = ?2) AND ${PURGED}`,
  `DELETE FROM revision_assets WHERE site_id = ?1 AND revision_id IN (SELECT id FROM revisions WHERE site_id = ?1 AND entry_id = ?2) AND ${PURGED}`,
  `DELETE FROM revision_tags WHERE site_id = ?1 AND revision_id IN (SELECT id FROM revisions WHERE site_id = ?1 AND entry_id = ?2) AND ${PURGED}`,
  `DELETE FROM revisions WHERE site_id = ?1 AND entry_id = ?2 AND ${PURGED}`,
  `DELETE FROM entries WHERE site_id = ?1 AND id = ?2 AND ${PURGED}`,
]

export async function purgeEntry(
  db: D1Like,
  people: D1Like,
  input: {
    readonly site: string
    readonly entryId: string
    readonly purgedBy: string
    readonly now: string
  },
): Promise<'purged' | 'not_found' | 'not_in_trash' | 'has_children'> {
  const found = await db
    .prepare(
      "SELECT deleted_at, (EXISTS (SELECT 1 FROM entries AS c WHERE c.site_id = ?1 AND c.parent_id = ?2) OR EXISTS (SELECT 1 FROM changeset_items AS i JOIN changesets AS c ON c.site_id = ?1 AND c.id = i.changeset_id WHERE i.site_id = ?1 AND i.parent_id = ?2 AND c.status = 'open')) AS has_children FROM entries WHERE site_id = ?1 AND id = ?2",
    )
    .bind(input.site, input.entryId)
    .first<{ deleted_at: string | null; has_children: number }>()
  if (found === null) return 'not_found'
  if (found.has_children === 1) return 'has_children'
  const { results: reviews } = await db
    .prepare('SELECT id FROM reviews WHERE site_id = ?1 AND entry_id = ?2')
    .bind(input.site, input.entryId)
    .all<{ id: string }>()
  const [recorded] = await db.batch([
    db
      .prepare(
        'INSERT INTO entry_purges (id, site_id, entry_id, purged_by, created_at, updated_at) SELECT ?3, ?1, ?2, ?4, ?5, ?5 WHERE EXISTS (SELECT 1 FROM entries WHERE site_id = ?1 AND id = ?2 AND deleted_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM entries WHERE site_id = ?1 AND parent_id = ?2)',
      )
      .bind(input.site, input.entryId, newId('prg'), input.purgedBy, input.now),
    ...CHILDREN.map((statement) => db.prepare(statement).bind(input.site, input.entryId)),
  ])
  if ((recorded?.meta.changes ?? 0) !== 1) return 'not_in_trash'
  if (reviews.length > 0) {
    await people
      .prepare(
        'DELETE FROM agent_grants WHERE site_id = ?1 AND review_id IN (SELECT value FROM json_each(?2))',
      )
      .bind(input.site, JSON.stringify(reviews.map((review) => review.id)))
      .run()
  }
  return 'purged'
}
