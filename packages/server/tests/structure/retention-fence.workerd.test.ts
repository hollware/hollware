import { siteDefinitionData } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import { siteDb } from '../../src/site/content.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedOwner, siteKey } from '../db/support.ts'

const NOW = '2026-12-18T10:00:00.000Z'

function definition(retentionDays: number, title = 'Title') {
  return siteDefinitionData.parse({
    locales: ['en'],
    defaultLocale: 'en',
    collections: {
      posts: {
        schema: { type: 'object', properties: { title: { type: 'string', description: title } } },
        routes: { en: '/posts/:slug/' },
      },
    },
    audit: { ipAddresses: 'off', retentionDays },
  })
}

async function siteKeeping(name: string, retentionDays: number) {
  const owner = await seedOwner(env.DB, siteKey(name))
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(definition(retentionDays)), owner.site)
    .run()
  return owner
}

const fencedAt = async (site: string) =>
  env.DB.prepare('SELECT retention_fenced_at FROM sites WHERE id = ?1')
    .bind(site)
    .first<string | null>('retention_fenced_at')

const away = (method: 'batch' | 'prepare') => (site: string) =>
  new Proxy(siteDb(env, site), {
    get: (db, name) => {
      if (name === method) {
        return (query: string) => {
          if (method === 'prepare' && query.startsWith('SELECT')) return db.prepare(query)
          throw new Error('the store of the site is away')
        }
      }
      const value: unknown = Reflect.get(db, name)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })

it('fences the purge of the activity in D1 before the store of the site takes a new retention', async () => {
  const owner = await siteKeeping('fence-first', 30)

  const written = await createStructureStore(env.DB, () => new Date(NOW), away('batch'))
    .write({
      site: owner.site,
      expected: 1,
      definition: definition(365),
      actor: { userId: owner.actor.userId, meta: null },
    })
    .then(
      () => 'written',
      (error: unknown) => String(error),
    )

  expect([written, await fencedAt(owner.site)]).toEqual([
    'Error: the store of the site is away',
    NOW,
  ])
})

it('fences nothing when the retention stays as it was', async () => {
  const owner = await siteKeeping('fence-none', 30)

  const written = await createStructureStore(
    env.DB,
    () => new Date(NOW),
    (site) => siteDb(env, site),
  ).write({
    site: owner.site,
    expected: 1,
    definition: definition(30, 'Another title'),
    actor: { userId: owner.actor.userId, meta: null },
  })

  expect([written, await fencedAt(owner.site)]).toEqual(['written', null])
})

it('fences the purge of the activity in D1 before the store of the site goes to the trash', async () => {
  const owner = await siteKeeping('fence-trash', 30)

  const trashed = await createStructureStore(env.DB, () => new Date(NOW), away('prepare'))
    .trash(owner.site, { userId: owner.actor.userId, meta: null })
    .then(
      () => 'trashed',
      (error: unknown) => String(error),
    )

  expect([trashed, await fencedAt(owner.site)]).toEqual([
    'Error: the store of the site is away',
    NOW,
  ])
})

it('writes no definition once the site published something since the write was judged', async () => {
  const owner = await siteKeeping('judged-seq', 30)
  const store = createStructureStore(
    env.DB,
    () => new Date(NOW),
    (site) => siteDb(env, site),
  )
  const write = (seq: number) =>
    store.write({
      site: owner.site,
      expected: 1,
      definition: definition(30, 'Another title'),
      actor: { userId: owner.actor.userId, meta: null },
      seq,
    })

  expect([await write(1), await write(-1), await write(0)]).toEqual([
    'conflict',
    'conflict',
    'written',
  ])
})
