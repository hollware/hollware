import type { D1Like } from '../db/d1.ts'
import type { SiteRow } from './object.ts'
import { SITE_TABLES } from './tables.ts'

export const MOVE_PAGE = 100

const COPIED = SITE_TABLES.filter((table) => table !== 'sites' && table !== 'entries_fts')

const COUNTED = [...COPIED, 'entries_fts']

export interface MoveTarget {
  readonly content: D1Like
  readonly putSite: (row: SiteRow) => Promise<void>
}

interface SiteRecord extends Record<string, unknown> {
  readonly id: string
  readonly definition: string | null
  readonly version: number
  readonly deleted_at: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly store: string
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`

async function columnsOf(content: D1Like, table: string): Promise<string[]> {
  const { results } = await content
    .prepare('SELECT name FROM pragma_table_info(?1)')
    .bind(table)
    .all<{ name: string }>()
  return results.map((row) => row.name)
}

async function copyTable(db: D1Like, content: D1Like, site: string, table: string, page: number) {
  const columns = await columnsOf(content, table)
  const listed = columns.map(quote).join(', ')
  const values = columns.map((_, index) => `?${index + 1}`).join(', ')
  const id = columns.indexOf('id') + 1
  const insert = `INSERT INTO ${quote(table)} (${listed}) SELECT ${values}
    WHERE NOT EXISTS (SELECT 1 FROM ${quote(table)} WHERE id = ?${id})`
  let after = ''
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT ${listed} FROM ${quote(table)} WHERE site_id = ?1 AND id > ?2 ORDER BY id LIMIT ?3`,
      )
      .bind(site, after, page)
      .all<Record<string, unknown>>()
    if (results.length === 0) return
    await content.batch(
      results.map((row) => content.prepare(insert).bind(...columns.map((name) => row[name]))),
    )
    after = String(results[results.length - 1]?.['id'])
  }
}

async function dropEchoes(db: D1Like, content: D1Like, site: string, page: number) {
  let after = ''
  for (;;) {
    const { results } = await content
      .prepare('SELECT id FROM outbox WHERE site_id = ?1 AND id > ?2 ORDER BY id LIMIT ?3')
      .bind(site, after, page)
      .all<{ id: string }>()
    if (results.length === 0) return
    const ids = JSON.stringify(results.map((row) => row.id))
    const { results: echoes } = await db
      .prepare(
        'SELECT value AS id FROM json_each(?1) WHERE value NOT IN (SELECT id FROM outbox WHERE site_id = ?2)',
      )
      .bind(ids, site)
      .all<{ id: string }>()
    await content
      .prepare('DELETE FROM outbox WHERE site_id = ?1 AND id IN (SELECT value FROM json_each(?2))')
      .bind(site, JSON.stringify(echoes.map((row) => row.id)))
      .run()
    after = String(results[results.length - 1]?.id)
  }
}

async function counts(db: D1Like, site: string): Promise<number[]> {
  const results = await db.batch<{ n: number }>(
    COUNTED.map((table) =>
      db.prepare(`SELECT count(*) AS n FROM ${quote(table)} WHERE site_id = ?1`).bind(site),
    ),
  )
  return results.map((result) => result.results[0]?.n ?? 0)
}

export async function moveSite(
  db: D1Like,
  target: MoveTarget,
  site: string,
  page = MOVE_PAGE,
): Promise<'moved' | 'not_moving'> {
  const row = await db.prepare('SELECT * FROM sites WHERE id = ?1').bind(site).first<SiteRecord>()
  if (row === null || row.store !== 'moving') return 'not_moving'
  const { content } = target
  await target.putSite({
    id: row.id,
    definition: row.definition,
    version: row.version,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
  await content.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(site).run()
  for (const table of COPIED) await copyTable(db, content, site, table, page)
  await dropEchoes(db, content, site, page)
  const generations = await db
    .prepare(
      'SELECT json_group_array(json_array(id, generation)) AS g FROM changesets WHERE site_id = ?1',
    )
    .bind(site)
    .first<string>('g')
  await content
    .prepare(
      "UPDATE changesets SET generation = json_extract(j.value, '$[1]') FROM json_each(?2) AS j WHERE changesets.site_id = ?1 AND changesets.id = json_extract(j.value, '$[0]')",
    )
    .bind(site, generations)
    .run()
  await content.prepare('UPDATE entries SET published_rev = published_rev').run()
  const kept = (await columnsOf(content, 'sites')).filter(
    (name) => name !== 'id' && name !== 'store',
  )
  await content
    .prepare(
      `UPDATE sites SET ${kept.map((name, index) => `${quote(name)} = ?${index + 2}`).join(', ')}, store = 'd1' WHERE id = ?1`,
    )
    .bind(site, ...kept.map((name) => row[name]))
    .run()
  const [held, copied] = await Promise.all([counts(db, site), counts(content, site)])
  COUNTED.forEach((table, index) => {
    if (held[index] !== copied[index]) {
      throw new Error(
        `The move of the site ${site} holds ${String(copied[index])} of the ${String(held[index])} rows of ${table}`,
      )
    }
  })
  await db.prepare("UPDATE sites SET store = 'site' WHERE id = ?1").bind(site).run()
  return 'moved'
}
