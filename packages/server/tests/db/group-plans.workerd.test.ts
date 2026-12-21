import { expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { holderOfGroup, listTranslations, waitingQuery } from '../../src/db/reads.ts'
import { translationStates } from '../../src/db/translation-states.ts'
import { groupsHeld } from '../../src/db/writes.ts'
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

const wholeTables = (plans: readonly string[]) =>
  plans.filter((detail) =>
    /^SCAN (entries|revisions|changeset_items|schedules|e|r|s|v|i|ci|w|h|g|m|o|c)\b/.test(detail),
  )

const BY_PLACE =
  'SEARCH entries USING INDEX entries_translation (site_id=? AND collection=? AND translation_group=? AND locale=?)'

it.each([
  [null, [BY_PLACE]],
  ['chs_a', [BY_PLACE, 'SEARCH entries USING INDEX entries_id_site (id=? AND site_id=?)']],
])(
  'reads who holds a translation group in the ChangeSet %s by the place of the group',
  async (changeset, expected) => {
    const plans = await plansOf((db) =>
      holderOfGroup(db, 'plans', changeset, {
        collection: 'pages',
        locale: 'en',
        translationGroup: 'a',
        except: null,
      }),
    )

    expect(plans.filter((detail) => detail.startsWith('SEARCH entries '))).toEqual(expected)
    expect(wholeTables(plans)).toEqual([])
  },
)

it.each(['published', { changeset: 'chs_a' }] as const)(
  'reads no whole table to tell which translations are behind %o',
  async (against) => {
    const plans = await plansOf((db) => translationStates(db, 'plans', ['rev_a'], against))

    expect(
      plans.filter((detail) => /^SEARCH s USING INDEX entries_\w*translation/.test(detail)),
    ).toEqual([
      'SEARCH s USING INDEX entries_published_translation (site_id=? AND collection=? AND published_translation_group=? AND locale=?)',
    ])
    expect(wholeTables(plans)).toEqual([])
  },
)

const W = 'SEARCH w USING INDEX schedules_group (site_id=?)'
const K = 'SEARCH k USING AUTOMATIC COVERING INDEX (grp=? AND collection=? AND locale=?)'
const O =
  'SEARCH o USING COVERING INDEX changeset_items_entry (site_id=? AND changeset_id=? AND entry_id=?)'
const G = 'SEARCH g USING INDEX schedules_group (site_id=? AND group_id=?)'

it.each([
  [
    'published',
    [W, K, 'SEARCH c USING COVERING INDEX schedules_group (site_id=? AND group_id=?)', G, K],
  ],
  [
    { changeset: 'chs_a' },
    [W, K, O, 'SEARCH c USING INDEX schedules_group (site_id=? AND group_id=?)', O, G, K],
  ],
] as const)(
  'judges the schedules of a group only once it is one asked for, %o',
  async (against, expected) => {
    const plans = await plansOf((db) => translationStates(db, 'plans', ['rev_a'], against))

    expect(plans.filter((detail) => /^SEARCH [wkcgo] /.test(detail))).toEqual(expected)
  },
)

it('finds the pages of a group in a ChangeSet by the group, and by what the ChangeSet writes', async () => {
  const plans = await plansOf((db) =>
    listTranslations(db, 'plans', 'pages', 'a', { changeset: 'chs_a' }),
  )

  expect(plans.filter((detail) => /^(SEARCH|SCAN) (entries|e) /.test(detail))).toEqual([
    'SEARCH entries USING INDEX entries_id_site (id=? AND site_id=?)',
    'SEARCH e USING INDEX entries_translation (site_id=? AND collection=? AND translation_group=?)',
    'SEARCH e USING INDEX entries_published_translation (site_id=? AND collection=? AND published_translation_group=?)',
  ])
  expect(wholeTables(plans)).toEqual([])
})

it.each([
  [
    {},
    [
      'SEARCH w USING INDEX schedules_group (site_id=?)',
      'SEARCH s USING INDEX entries_id_site (id=? AND site_id=?)',
      'SEARCH v USING INDEX revisions_id_site (id=? AND site_id=?)',
      'SEARCH c USING COVERING INDEX schedules_group (site_id=? AND group_id=?)',
      'SEARCH g USING INDEX schedules_group (site_id=? AND group_id=?)',
    ],
  ],
  [
    { changeset: 'chs_a' },
    [
      'SEARCH w USING INDEX schedules_group (site_id=?)',
      'SEARCH s USING INDEX entries_id_site (id=? AND site_id=?)',
      'SEARCH v USING INDEX revisions_id_site (id=? AND site_id=?)',
      'SEARCH o USING COVERING INDEX changeset_items_entry (site_id=? AND changeset_id=? AND entry_id=?)',
      'SEARCH c USING INDEX schedules_group (site_id=? AND group_id=?)',
      'SEARCH o USING COVERING INDEX changeset_items_entry (site_id=? AND changeset_id=? AND entry_id=?)',
      'SEARCH g USING INDEX schedules_group (site_id=? AND group_id=?)',
    ],
  ],
])(
  'finds what waits for its time in a group from the schedules of the site, judging only the schedules of its group, in the ChangeSet %o',
  async (changeset, expected) => {
    const plans = await plansOf(async (db) => waitingQuery(db, 'plans', 'pages', 'a', changeset))

    expect(plans.filter((detail) => /^(SEARCH|SCAN) [wsvgoc] /.test(detail))).toEqual(expected)
    expect(wholeTables(plans)).toEqual([])
  },
)

it('finds by the place of the group the other page it publishes in a locale', async () => {
  const plans = await plansOf(async (db) => groupsHeld(db, 'plans', ['ent_a']))

  expect(plans.filter((detail) => /^(SEARCH|SCAN) (other|entries) /.test(detail))).toEqual([
    'SEARCH entries USING INDEX entries_id_site (id=? AND site_id=?)',
    'SEARCH other USING INDEX entries_published_translation (site_id=? AND collection=? AND published_translation_group=? AND locale=?)',
  ])
})
