import { expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { referencingIn, referrers } from '../../src/db/reads.ts'
import { contentDb } from '../support/store.ts'

const content = contentDb()

async function plansOf(run: (db: ReturnType<typeof connect>) => Promise<unknown>) {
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
  await run(connect(recorded))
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

it.each([
  [
    'the text',
    (db: ReturnType<typeof connect>) => referrers(db, 'plans', ['notes'], ['ana'], 'ent_a', 20),
  ],
  [
    'a reference field',
    (db: ReturnType<typeof connect>) =>
      referencingIn(db, 'plans', [['notes', 'see', 'docs', null]], ['docs/en/ana'], 'ent_a', 20),
  ],
])(
  'pages the published entries that name a page by %s in the order of their ids, sorting none',
  async (_, run) => {
    const plans = await plansOf(run)

    expect([
      plans.filter(
        (detail) => detail.startsWith('SEARCH entries ') || detail.startsWith('SCAN entries'),
      ),
      plans.filter((detail) => detail.includes('TEMP B-TREE')),
    ]).toEqual([['SEARCH entries USING INDEX sqlite_autoindex_entries_1 (id>?)'], []])
  },
)
