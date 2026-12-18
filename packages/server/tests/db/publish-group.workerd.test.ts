import { describe, expect, it } from 'vitest'

import type { D1Like } from '../../src/db/d1.ts'
import type { PublishWrite } from '../../src/ports.ts'
import { seedSite, type SeededEntry, type SeededSite } from '../support/sites.ts'
import { fixedClock, VERDICT } from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const NOW = '2026-10-14T10:00:00.000Z'

async function seeded() {
  const site = await seedSite(content, `group-${crypto.randomUUID()}`)
  const [english, , draft] = site.entries
  if (english === undefined || draft === undefined) throw new Error('seedSite changed')
  return { site, english, draft, store: sqlStore(content, { clock: fixedClock(NOW).clock }) }
}

function write(site: SeededSite, entry: SeededEntry, expectedVersion = 1): PublishWrite {
  return {
    entryId: entry.id,
    expectedVersion,
    verdict: { ...VERDICT, phase: 'publish' },
    acknowledged: [],
    actor: { kind: 'token', userId: site.userId, tokenId: site.tokenId, meta: null },
    sortKey: NOW,
  }
}

async function state(site: string) {
  const entries = await content
    .prepare('SELECT slug, status, version FROM entries WHERE site_id = ?1 ORDER BY slug')
    .bind(site)
    .all()
  const publications = await content
    .prepare('SELECT count(*) AS n FROM publications WHERE site_id = ?1')
    .bind(site)
    .first<{ n: number }>()
  return { entries: entries.results, publications: publications?.n }
}

const BEFORE = [
  { slug: 'cache-en-el-borde', status: 'published', version: 1 },
  { slug: 'edge-caching-basics', status: 'published', version: 1 },
  { slug: 'from-draft-to-published', status: 'draft', version: 1 },
]

describe('publishGroup', () => {
  it('publishes every entry of the group at its next version, in one step', async () => {
    const { site, english, draft, store } = await seeded()

    const answer = await store.publishGroup(site.site, [write(site, draft), write(site, english)])

    expect(answer.outcome).toBe('published')
    expect(answer).toMatchObject({
      first: { entry: { slug: 'from-draft-to-published', status: 'published', version: 2 } },
    })
    expect(await state(site.site)).toEqual({
      entries: [
        { slug: 'cache-en-el-borde', status: 'published', version: 1 },
        { slug: 'edge-caching-basics', status: 'published', version: 2 },
        { slug: 'from-draft-to-published', status: 'published', version: 2 },
      ],
      publications: 4,
    })
  })

  it('publishes none when one member moved past its version, and names it', async () => {
    const { site, english, draft, store } = await seeded()

    const answer = await store.publishGroup(site.site, [
      write(site, draft),
      write(site, english, 0),
    ])

    expect(answer).toMatchObject({ outcome: 'conflict', entryId: english.id, currentVersion: 1 })
    expect(await state(site.site)).toEqual({ entries: BEFORE, publications: 2 })
  })

  it('publishes none when one member does not exist, and names it', async () => {
    const { site, draft, store } = await seeded()
    const missing = { ...draft, id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' }

    const answer = await store.publishGroup(site.site, [write(site, draft), write(site, missing)])

    expect(answer).toEqual({ outcome: 'not_found', entryId: missing.id })
    expect(await state(site.site)).toEqual({ entries: BEFORE, publications: 2 })
  })

  it('publishes none while one counts on another path of an entry than the site serves', async () => {
    const { site, english, draft, store } = await seeded()
    const counting = (last: string, first: string) =>
      store.publishGroup(site.site, [
        { ...write(site, draft), targets: [{ id: english.id, slugPath: first }] },
        { ...write(site, english), targets: [{ id: english.id, slugPath: last }] },
      ])

    expect((await counting(english.slug, 'before')).outcome).toBe('tree_changed')
    expect(await state(site.site)).toEqual({ entries: BEFORE, publications: 2 })
    expect((await counting(english.slug, english.slug)).outcome).toBe('published')
  })

  it('asks for what it counts on in values the database takes, and for all of it', async () => {
    const { site, english, draft } = await seeded()
    const sizes: number[] = []
    const measured: D1Like = {
      batch: (statements) => content.batch(statements),
      prepare: (query) => {
        const statement = content.prepare(query)
        return new Proxy(statement, {
          get: (one, name) => {
            const value: unknown = Reflect.get(one, name)
            if (name !== 'bind') return typeof value === 'function' ? value.bind(one) : value
            return (...values: unknown[]) => {
              sizes.push(...values.map((each) => String(each).length))
              return one.bind(...values)
            }
          },
        })
      },
    }
    const targets = Array.from({ length: 12_000 }, (_, at) => ({
      id: english.id,
      slugPath: `${'a'.repeat(190)}-${at}`,
    }))

    const answer = await sqlStore(measured, { clock: fixedClock(NOW).clock }).publishGroup(
      site.site,
      [{ ...write(site, draft), targets }],
    )

    expect(answer.outcome).toBe('tree_changed')
    expect(sizes.filter((size) => size > 2_000_000)).toEqual([])
    expect(sizes.filter((size) => size > 100_000).length).toBeGreaterThan(1)
  })
})
