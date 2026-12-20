import {
  COMARK_VERSION,
  hashedSections,
  PIPELINE_VERSION,
  type HashedSection,
  type ResolvedSite,
} from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import { blocksAgain } from './blocks.ts'
import { isTyped } from '../ops/draft.ts'
import { processFor } from '../ops/markdown-for.ts'

export const REPARSE_BATCH = 20

interface Stale {
  readonly id: string
  readonly markdown: string
  readonly document: string
  readonly collection: string
}

interface Range {
  readonly mdStart: number
  readonly mdEnd: number
}

function sectionsAgain(
  db: D1Like,
  site: string,
  revisionId: string,
  stored: readonly Range[],
  next: readonly HashedSection[],
  now: string,
): D1PreparedStatement[] {
  const rangesOf = (sections: readonly Range[]) =>
    JSON.stringify(sections.map(({ mdStart, mdEnd }) => [mdStart, mdEnd]))
  if (rangesOf(stored) !== rangesOf(next)) {
    return [
      db
        .prepare('DELETE FROM revision_sections WHERE site_id = ?1 AND revision_id = ?2')
        .bind(site, revisionId),
      db
        .prepare(
          'UPDATE revisions SET schema_version = NULL, updated_at = ?1 WHERE id = ?2 AND site_id = ?3',
        )
        .bind(now, revisionId, site),
    ]
  }
  return next.map((section, position) =>
    db
      .prepare(
        `UPDATE revision_sections SET node_start = ?1, node_end = ?2, updated_at = ?3
          WHERE site_id = ?4 AND revision_id = ?5 AND position = ?6`,
      )
      .bind(section.nodeStart, section.nodeEnd, now, site, revisionId, position),
  )
}

export async function reparseRevisions(
  db: D1Like,
  site: ResolvedSite,
  now: string,
  log: (entry: object) => void,
  limit = REPARSE_BATCH,
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT r.id AS id, r.markdown AS markdown, r.document AS document, e.collection AS collection
         FROM revisions AS r JOIN entries AS e ON e.id = r.entry_id AND e.site_id = r.site_id
        WHERE r.site_id = ?1 AND (r.pipeline_version != ?2 OR r.comark_version != ?3)
        LIMIT ?4`,
    )
    .bind(site.key, PIPELINE_VERSION, COMARK_VERSION, limit)
    .all<Stale>()
  for (const stale of results) {
    const collection = site.collections.get(stale.collection)
    const processed =
      collection === undefined ? null : await processFor(site, collection, stale.markdown)
    if (collection === undefined || processed === null || !processed.ok) {
      log({ kind: 'reparse', site: site.key, revisionId: stale.id, outcome: 'kept' })
      await db
        .prepare(
          'UPDATE revisions SET pipeline_version = ?1, comark_version = ?2, updated_at = ?3 WHERE id = ?4 AND site_id = ?5',
        )
        .bind(PIPELINE_VERSION, COMARK_VERSION, now, stale.id, site.key)
        .run()
      continue
    }
    const { value } = processed
    const { results: stored } = await db
      .prepare(
        `SELECT md_start AS mdStart, md_end AS mdEnd FROM revision_sections
          WHERE site_id = ?1 AND revision_id = ?2 ORDER BY position`,
      )
      .bind(site.key, stale.id)
      .all<Range>()
    const next = await hashedSections(stale.markdown, value, collection.body.split)
    const blocks = isTyped(collection)
      ? await blocksAgain(db, {
          site: site.key,
          revisionId: stale.id,
          collection,
          before: stale.document,
          processed: value,
          now,
        })
      : []
    await db.batch([
      db
        .prepare(
          `UPDATE revisions SET frontmatter = ?1, document = ?2, word_count = ?3, pipeline_version = ?4,
           comark_version = ?5, updated_at = ?6, code_words = ?9 WHERE id = ?7 AND site_id = ?8`,
        )
        .bind(
          JSON.stringify(value.frontmatter),
          JSON.stringify(value.document),
          value.extracted.words,
          value.pipelineVersion,
          value.comarkVersion,
          now,
          stale.id,
          site.key,
          value.extracted.codeWords,
        ),
      ...sectionsAgain(db, site.key, stale.id, stored, next, now),
      ...blocks,
    ])
  }
  return results.length
}
