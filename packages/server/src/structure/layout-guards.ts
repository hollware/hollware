import type { D1Like } from '../db/d1.ts'
import { SCOPES, scopeChunks, scopeMatch } from '../db/layout-scopes.ts'
import type { LayoutScope } from '../ports.ts'

export function layoutGuards(
  db: D1Like,
  site: string,
  scopes: readonly LayoutScope[],
): D1PreparedStatement[] {
  const match = scopeMatch('r.frontmatter', 'e.collection', false).replace(SCOPES, '?2')
  return scopeChunks(scopes).map((chunk) =>
    db
      .prepare(
        `SELECT json('hollware: a published entry names a recipe its collection cannot lay out') FROM sites WHERE id = ?1 AND EXISTS (
          SELECT 1 FROM entries AS e JOIN revisions AS r ON r.id = e.published_rev AND r.site_id = e.site_id
          WHERE e.site_id = ?1 AND e.status = 'published' AND e.deleted_at IS NULL AND ${match})`,
      )
      .bind(site, chunk),
  )
}
