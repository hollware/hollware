import type { D1Like } from '../db/d1.ts'
import type { RouteReach, RouteScope } from '../ports.ts'

const UNDER = `site_id = ?1 AND collection = ?2 AND locale = ?3 AND status = 'published' AND deleted_at IS NULL
  AND (?4 = '' OR slug_path = ?4 OR (slug_path > ?4 || '/' AND slug_path < ?4 || '0'))`

export async function publishedUnder(
  db: D1Like,
  site: string,
  { collection, locale, prefix }: RouteReach,
): Promise<readonly string[]> {
  const { results } = await db
    .prepare(`SELECT slug_path FROM entries WHERE ${UNDER} ORDER BY slug_path`)
    .bind(site, collection, locale, prefix)
    .all<{ slug_path: string }>()
  return results.map((row) => row.slug_path)
}

export function routeGuards(
  db: D1Like,
  site: string,
  scopes: readonly RouteScope[],
): D1PreparedStatement[] {
  return scopes.map(({ collection, locale, prefix, known }) =>
    db
      .prepare(
        `SELECT json('hollware: a page was published where a new route answers') FROM sites WHERE id = ?1 AND EXISTS (
          SELECT 1 FROM entries WHERE ${UNDER} AND slug_path NOT IN (SELECT value FROM json_each(?5)))`,
      )
      .bind(site, collection, locale, prefix, JSON.stringify(known)),
  )
}
