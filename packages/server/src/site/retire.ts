import type { D1Like } from '../db/d1.ts'

export const RETIRE_PAGE = 100

export const RETIRE_STATEMENTS = 50

export const RETIRED_IN_ORDER: readonly string[] = [
  'deliveries',
  'outbox',
  'review_agent_runs',
  'review_comments',
  'review_items',
  'reviews',
  'revision_tags',
  'entry_embeddings',
  'publications',
  'schedules',
  'unpublishes',
  'changeset_items',
  'changeset_reviews',
  'changesets',
  'activation_jobs',
  'activation_receipts',
  'production_changes',
  'releases',
  'redirects',
  'revisions',
  'entries',
  'entry_purges',
  'assets',
  'uploads',
  'anonymizations',
]

export async function sitesWithACopy(db: D1Like): Promise<string[]> {
  const held = RETIRED_IN_ORDER.map(
    (table) => `EXISTS (SELECT 1 FROM "${table}" WHERE site_id = sites.id)`,
  ).join(' OR ')
  const { results } = await db
    .prepare(`SELECT id FROM sites WHERE store = 'site' AND (${held}) ORDER BY id`)
    .all<{ id: string }>()
  return results.map((row) => row.id)
}

export async function retireCopy(
  db: D1Like,
  site: string,
  page = RETIRE_PAGE,
  statements = RETIRE_STATEMENTS,
): Promise<'retired' | 'partly' | 'not_moved'> {
  const store = await db
    .prepare('SELECT store FROM sites WHERE id = ?1')
    .bind(site)
    .first<string>('store')
  if (store !== 'site') return 'not_moved'
  const held = await db
    .prepare(
      `SELECT ${RETIRED_IN_ORDER.map((table, index) => `EXISTS (SELECT 1 FROM "${table}" WHERE site_id = ?1) AS t${String(index)}`).join(', ')}`,
    )
    .bind(site)
    .first<Record<string, number>>()
  let left = statements
  for (const [index, table] of RETIRED_IN_ORDER.entries()) {
    if (held?.[`t${String(index)}`] !== 1) continue
    for (;;) {
      if (left === 0) return 'partly'
      left -= 1
      const { meta } = await db
        .prepare(
          `DELETE FROM "${table}" WHERE rowid IN (SELECT rowid FROM "${table}" WHERE site_id = ?1 LIMIT ?2)`,
        )
        .bind(site, page)
        .run()
      if (meta.changes < page) break
    }
  }
  return 'retired'
}
