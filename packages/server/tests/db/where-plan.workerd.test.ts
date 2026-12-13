import { beforeAll, describe, expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { indexedListQuery } from '../../src/db/indexed.ts'
import type { ListQuery } from '../../src/ports.ts'
import { contentDb, sqlStore } from '../support/store.ts'
import { recordStatements, seedOwner, siteKey } from './support.ts'

const content = contentDb()

const PRODUCTS = 600

let site = ''

beforeAll(async () => {
  site = siteKey('where-plans')
  await seedOwner(content, site)
  await content
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
      INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version,
        head_rev, published_rev, published_at, published_sort_key, created_at, updated_at)
      SELECT printf('ent_p%05d', n.i), ?1, 'products', CASE WHEN n.i % 2 = 0 THEN 'en' ELSE 'es' END,
        'p-' || n.i, 'p-' || n.i, 'published', 1, 'rev_' || n.i, 'rev_' || n.i,
        '2026-12-01T00:00:00.000Z', printf('k%05d', n.i), '2026-12-01T00:00:00.000Z',
        '2026-12-01T00:00:00.000Z'
      FROM n`,
    )
    .bind(site, PRODUCTS)
    .run()
  await content
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
      INSERT INTO field_index (id, site_id, collection, locale, entry_id, field, value_text,
        value_number, created_at, updated_at)
      SELECT printf('fvl_c%05d', n.i), ?1, 'products', 'es', printf('ent_p%05d', n.i), 'category',
        'c' || (n.i % 30), NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
      FROM n
      UNION ALL
      SELECT printf('fvl_p%05d', n.i), ?1, 'products', 'es', printf('ent_p%05d', n.i), 'price', NULL,
        n.i, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
      FROM n`,
    )
    .bind(site, PRODUCTS)
    .run()
  await content
    .prepare(
      `INSERT INTO indexed_fields (id, site_id, collection, field, ready_at, created_at, updated_at)
        VALUES ('ixf_c', ?1, 'products', 'category', ?2, ?2, ?2),
          ('ixf_p', ?1, 'products', 'price', ?2, ?2, ?2)`,
    )
    .bind(site, '2026-12-01T00:00:00.000Z')
    .run()
  await content.prepare('ANALYZE').run()
})

const BY_CATEGORY: ListQuery = {
  collection: 'products',
  view: 'published',
  limit: 20,
  where: [
    {
      field: 'category',
      column: 'text',
      present: null,
      compare: [{ op: 'eq', value: 'c7' }],
    },
  ],
}

const BY_PRICE: ListQuery = {
  collection: 'products',
  view: 'published',
  limit: 20,
  orderBy: { field: 'price', column: 'number', ascending: false },
}

async function planOf(query: ListQuery): Promise<string[]> {
  const { sql, params } = indexedListQuery(connect(content), site, query, null).toSQL()
  const { results } = await content
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...params)
    .all<{ detail: string }>()
  return results.map((row) => row.detail)
}

describe('the plan of a listing by indexed fields', () => {
  it('finds the entries of a value in the index of the field, then each entry by its id', async () => {
    const plan = await planOf(BY_CATEGORY)

    expect(plan.slice(0, 3)).toEqual([
      'SEARCH entries USING INDEX entries_id_site (id=? AND site_id=?)',
      'LIST SUBQUERY 2',
      'SEARCH field_index USING COVERING INDEX field_index_text (site_id=? AND collection=? AND field=? AND value_text=?)',
    ])
  })

  it('reads the entries in the order of the index of the field, with no sort', async () => {
    const plan = await planOf(BY_PRICE)

    expect(plan.slice(0, 2)).toEqual([
      'SEARCH o USING COVERING INDEX field_index_number (site_id=? AND collection=? AND field=? AND value_number>?)',
      'SEARCH entries USING INDEX entries_id_site (id=? AND site_id=?)',
    ])
    expect(plan).not.toContain('USE TEMP B-TREE FOR ORDER BY')
  })

  it('is the statement listEntries sends, after it checks the fields are ready', async () => {
    const { sql } = indexedListQuery(connect(content), site, BY_CATEGORY, null).toSQL()
    const { db, prepared } = recordStatements(content)

    await sqlStore(db).listEntries(site, BY_CATEGORY)

    expect(prepared).toHaveLength(2)
    expect(prepared.at(-1)).toBe(sql)
  })
})
