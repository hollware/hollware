import { expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { writeDefinition } from '../../src/db/definitions.ts'
import { linksTo, recordLinks } from '../../src/db/links.ts'
import { referencingIn } from '../../src/db/reads.ts'
import { contentDb } from '../support/store.ts'

const content = contentDb()

async function plansOf(
  run: (db: ReturnType<typeof connect>, raw: typeof content) => Promise<unknown>,
) {
  const asked: { sql: string; params: unknown[] }[] = []
  const recorded = new Proxy(content, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name)
      if (name !== 'prepare') return typeof value === 'function' ? value.bind(target) : value
      return (sql: string) => {
        const statement = content.prepare(sql)
        return new Proxy(statement, {
          get: (held, method) => {
            const called: unknown = Reflect.get(held, method)
            if (method !== 'bind') return typeof called === 'function' ? called.bind(held) : called
            return (...params: unknown[]) => {
              asked.push({ sql, params })
              return held.bind(...params)
            }
          },
        })
      }
    },
  })
  await run(connect(recorded), recorded)
  const plans: string[] = []
  for (const { sql, params } of asked) {
    const { results } = await content
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ detail: string }>()
    plans.push(...results.map(({ detail }) => detail))
  }
  return plans
}

it('pages the published entries that name a page in a reference field in the order of their ids, sorting none', async () => {
  const plans = await plansOf((db) =>
    referencingIn(db, 'plans', [['notes', 'see', 'docs', null]], ['docs/en/ana'], 'ent_a', 20),
  )

  expect([
    plans.filter(
      (detail) => detail.startsWith('SEARCH entries ') || detail.startsWith('SCAN entries'),
    ),
    plans.filter((detail) => detail.includes('TEMP B-TREE')),
  ]).toEqual([['SEARCH entries USING INDEX sqlite_autoindex_entries_1 (id>?)'], []])
})

it('reads the links that reach a page by the index of their targets, and each linking entry by its id', async () => {
  const plans = await plansOf((_, raw) =>
    linksTo(raw, 'plans', {
      routes: 'r',
      keys: ['docs/en/ana'],
      to: ['ent_a'],
      after: '',
      limit: 20,
    }),
  )

  expect(plans.filter((detail) => / (l|e) /.test(detail))).toEqual([
    'SEARCH l USING INDEX published_links_target (site_id=? AND target=?)',
    'SEARCH e USING INDEX entries_id_site (id=? AND site_id=?)',
  ])
})

it('replaces the links of each entry it fills and forgets its old ones of other routes by the index of its entries, scanning no other link', async () => {
  const plans = await plansOf((_, raw) =>
    recordLinks(
      raw,
      'plans',
      'r',
      [
        {
          id: 'ent_a',
          revision: 'rev_a',
          pipeline: 'p',
          links: [{ target: 'docs/en/ana', href: '/docs/ana/' }],
        },
      ],
      '2026-12-19T00:00:00.000Z',
    ),
  )

  expect(plans.filter((detail) => /published_links/.test(detail))).toEqual([
    'SEARCH published_links USING INDEX published_links_entry (site_id=? AND entry_id=?)',
    'SEARCH published_links USING COVERING INDEX published_links_entry (site_id=? AND entry_id=?)',
  ])
})

it('points the redirects of a deleted version at the pages that answer them by the index of their entries', async () => {
  const at = '2026-12-19T00:00:00.000Z'
  await content
    .prepare(
      "INSERT OR IGNORE INTO sites (id, definition, created_at, updated_at) VALUES ('plans', '{}', ?1, ?1)",
    )
    .bind(at)
    .run()
  const plans = await plansOf((db) =>
    writeDefinition(db, { now: () => new Date(at) }, 'plans', {
      expected: 1,
      definition: '{}',
      changes: [],
      promotions: [],
      deletions: [],
      redirects: [],
      retargets: [{ from: 'ent_a', to: 'ent_b' }],
      event: { id: 'evt_a', payload: '{}' },
    }),
  )

  expect(plans.filter((detail) => /\bredirects\b/.test(detail))).toEqual([
    'SEARCH redirects USING COVERING INDEX redirects_entry (site_id=? AND entry_id=?)',
  ])
})
