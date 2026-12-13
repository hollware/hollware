import { newId, type ResolvedSite } from '@hollware/core'

import type { D1Like } from '../db/d1.ts'

export const FIELD_INDEX_PAGE = 500

export function indexedFieldsOf(site: ResolvedSite): string {
  return JSON.stringify(
    [...site.collections.values()].flatMap((collection) =>
      Object.entries(collection.fields).flatMap(([field, meta]) =>
        meta.index === false ? [] : [[collection.name, field]],
      ),
    ),
  )
}

const UNDECLARED =
  "(collection, field) NOT IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))"

interface IndexedField {
  readonly collection: string
  readonly field: string
  readonly filled_to: string | null
}

async function declare(content: D1Like, site: string, declared: string, now: string) {
  await content.batch([
    content
      .prepare(`DELETE FROM field_index WHERE site_id = ?1 AND ${UNDECLARED}`)
      .bind(site, declared),
    content
      .prepare(`DELETE FROM indexed_fields WHERE site_id = ?1 AND ${UNDECLARED}`)
      .bind(site, declared),
  ])
  const { results: known } = await content
    .prepare('SELECT collection, field FROM indexed_fields WHERE site_id = ?1')
    .bind(site)
    .all<{ collection: string; field: string }>()
  const added = (JSON.parse(declared) as [string, string][]).filter(
    ([collection, field]) =>
      !known.some((row) => row.collection === collection && row.field === field),
  )
  if (added.length === 0) return
  await content.batch(
    added.map(([collection, field]) =>
      content
        .prepare(
          `INSERT INTO indexed_fields (id, site_id, collection, field, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
        )
        .bind(newId('ixf'), site, collection, field, now),
    ),
  )
}

async function fill(
  content: D1Like,
  site: string,
  indexed: IndexedField,
  now: string,
  limit: number,
): Promise<void> {
  const { results: page } = await content
    .prepare(
      `SELECT id FROM entries WHERE site_id = ?1 AND collection = ?2 AND published_rev IS NOT NULL
        AND id > ?3 ORDER BY id LIMIT ?4`,
    )
    .bind(site, indexed.collection, indexed.filled_to ?? '', limit)
    .all<{ id: string }>()
  const ids = JSON.stringify(page.map((row) => row.id))
  const field = [site, indexed.collection, indexed.field] as const
  const ofPage =
    'site_id = ?1 AND collection = ?2 AND field = ?3 AND entry_id IN (SELECT value FROM json_each(?4))'
  await content.batch([
    content.prepare(`DELETE FROM field_index WHERE ${ofPage}`).bind(...field, ids),
    content
      .prepare(
        `INSERT INTO field_index (id, site_id, collection, locale, entry_id, field, value_text,
          value_number, created_at, updated_at)
          SELECT 'fvl_' || upper(hex(randomblob(13))), site_id, collection, locale, entry_id, field,
            value_text, value_number, ?5, ?5
          FROM field_values WHERE ${ofPage}`,
      )
      .bind(...field, ids, now),
    content
      .prepare(
        `UPDATE indexed_fields SET filled_to = ?4, ready_at = ?5, updated_at = ?6
          WHERE site_id = ?1 AND collection = ?2 AND field = ?3`,
      )
      .bind(...field, page.at(-1)?.id ?? indexed.filled_to, page.length < limit ? now : null, now),
  ])
}

export async function fillFieldIndex(
  content: D1Like,
  site: ResolvedSite,
  now: string,
  limit = FIELD_INDEX_PAGE,
): Promise<number> {
  await declare(content, site.key, indexedFieldsOf(site), now)
  const { results: filling } = await content
    .prepare(
      'SELECT collection, field, filled_to FROM indexed_fields WHERE site_id = ?1 AND ready_at IS NULL',
    )
    .bind(site.key)
    .all<IndexedField>()
  for (const indexed of filling) await fill(content, site.key, indexed, now, limit)
  return filling.length
}
