import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import type { SiteStore } from '../../src/site/object.ts'
import { migrateSite } from '../../src/site/migrate.ts'

const T = '2026-12-10T10:00:00.000Z'

function siteRow(id: string) {
  return { id, definition: null, version: 0, deletedAt: null, createdAt: T, updatedAt: T }
}

it('answers only about the site it holds', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-held'))
  const asked = (site: string) =>
    runInDurableObject(stub, (store: SiteStore) =>
      store.call('findEntryById', [site, 'ent_none', 'draft'], T),
    )
  const held = (site: string) =>
    runInDurableObject(stub, (store: SiteStore) => store.putSite(siteRow(site)))

  await expect(asked('object-held')).rejects.toThrow(
    'The store of the site none is asked about object-held',
  )
  await held('object-held')
  await expect(held('object-other')).rejects.toThrow(
    'The store of the site object-held is asked to hold the site object-other',
  )
  await expect(asked('object-other')).rejects.toThrow(
    'The store of the site object-held is asked about object-other',
  )
  await expect(asked('object-held')).resolves.toBeNull()
})

it('runs statements only once it holds a site', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-run'))
  const run = () =>
    runInDurableObject(stub, (store: SiteStore) =>
      store.run([{ query: 'SELECT count(*) AS n FROM entries', params: [] }]),
    )

  await expect(run()).rejects.toThrow('The store of no site is asked to run statements')
  await runInDurableObject(stub, (store: SiteStore) => store.putSite(siteRow('object-run')))
  await expect(run()).resolves.toMatchObject([{ columns: ['n'], rows: [[0]] }])
})

it('builds the schema of a site once, however often it starts', async () => {
  const stub = env.SITES.get(env.SITES.idFromName('object-schema'))
  const versions = await runInDurableObject(stub, async (_: SiteStore, state) => {
    await migrateSite(state.storage)
    await migrateSite(state.storage)
    return state.storage.sql.exec('SELECT version FROM site_schema').toArray()
  })
  expect(versions).toEqual([
    { version: 1 },
    { version: 2 },
    { version: 3 },
    { version: 4 },
    { version: 5 },
    { version: 6 },
    { version: 7 },
    { version: 8 },
    { version: 9 },
    { version: 10 },
    { version: 11 },
    { version: 12 },
    { version: 13 },
    { version: 14 },
    { version: 15 },
    { version: 16 },
  ])
})
