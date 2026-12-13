import { beforeAll, describe, expect, it } from 'vitest'

import { listOperations } from '../../src/db/operations.ts'
import { contentDb } from '../support/store.ts'
import { recordStatements, seedOwner, siteKey } from './support.ts'

const content = contentDb()

let site = ''

beforeAll(async () => {
  site = siteKey('operation-plans')
  await seedOwner(content, site)
  await content
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO operations (id, site_id, key, name, args_hash, state, actor_kind, actor_user_id,
        run, created_at, updated_at)
      SELECT printf('opn_%026d', n.i), ?1, printf('key-%d', n.i), 'create_draft', 'h', 'running',
        'token', 'usr_a', CASE WHEN n.i % 3 = 0 THEN 'run-' || (n.i % 4) END,
        '2026-12-13T10:00:00.000Z', '2026-12-13T10:00:00.000Z'
      FROM n`,
    )
    .bind(site)
    .run()
  await content.prepare('ANALYZE').run()
})

async function planOf(query: {
  readonly run: string | null
  readonly cursor: string | null
}): Promise<{ readonly found: number; readonly plan: string[] }> {
  const { db, prepared } = recordStatements(content)
  const found = await listOperations(db, site, { limit: 20, name: null, ...query })
  const [statement] = prepared
  const params = [site, query.cursor, null, 20, ...(query.run === null ? [] : [query.run])]
  const { results } = await content
    .prepare(`EXPLAIN QUERY PLAN ${statement ?? ''}`)
    .bind(...params)
    .all<{ detail: string }>()
  return { found: found.length, plan: results.map((row) => row.detail) }
}

describe('the plan of the receipts of a run', () => {
  it.each([
    ['first page', null],
    ['page after a cursor', 'opn_00000000000000000000000150'],
  ])('reads the %s from the index of runs, in order, with no sort', async (_, cursor) => {
    const { found, plan } = await planOf({ run: 'run-1', cursor })

    expect(found).toBeGreaterThan(0)
    expect(plan).toEqual([
      expect.stringMatching(
        /^SEARCH operations USING INDEX operations_run \(site_id=\? AND run=\?/,
      ),
    ])
  })
})
