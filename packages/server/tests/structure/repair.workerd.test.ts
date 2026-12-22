import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import { createStructureStore, mirror } from '../../src/structure/store.ts'
import { siteDb } from '../../src/site/content.ts'
import { repairDefinition } from '../../src/structure/repair.ts'
import { seedSite } from '../support/sites.ts'

const AT = new Date('2026-12-15T05:00:00.000Z')
const BEFORE = '2026-12-15T04:00:00.000Z'
const versions = (stable: string, more: Readonly<Record<string, { key: string }>> = {}) => ({
  docs: {
    aliases: { stable },
    versions: { docs: { key: '1.x' }, 'docs@2': { key: '2.x' }, ...more },
  },
})
const LISTED = JSON.stringify({
  locales: ['en'],
  collections: { docs: {}, 'docs@2': {}, news: {} },
  contentVersions: versions('1.x', { 'docs@3': { key: '3.x' } }),
})
const LIVE = JSON.stringify({
  locales: ['en'],
  collections: { docs: {}, 'docs@2': {} },
  contentVersions: versions('2.x'),
})

async function behind(trashed: string | null = null) {
  const { site } = await seedSite(env.DB, `repair-${crypto.randomUUID().slice(0, 8)}`)
  const content = siteDb(env, site)
  await env.DB.prepare('UPDATE sites SET definition = ?2, version = 6 WHERE id = ?1')
    .bind(site, LISTED)
    .run()
  await content
    .prepare(
      'UPDATE sites SET definition = ?2, version = 7, deleted_at = ?3, updated_at = ?4 WHERE id = ?1',
    )
    .bind(site, LIVE, trashed, BEFORE)
    .run()
  const listed = () =>
    env.DB.prepare('SELECT version, definition, deleted_at FROM sites WHERE id = ?1')
      .bind(site)
      .first()
  const history = async () =>
    (
      await env.DB.prepare(
        'SELECT version, before, after, created_at FROM site_changes WHERE site_id = ?1',
      )
        .bind(site)
        .all()
    ).results
  const events = async () =>
    (
      await content
        .prepare("SELECT payload FROM outbox WHERE site_id = ?1 AND kind = 'site.changed'")
        .bind(site)
        .all<{ payload: string }>()
    ).results.map(({ payload }) => JSON.parse(payload).cacheTags)
  return { site, content, listed, history, events }
}

it.each(['trash', 'restore'] as const)(
  'refuses to %s the store of an earlier site',
  async (action) => {
    const deleted = action === 'trash' ? null : BEFORE
    const { site, content } = await behind(deleted)
    await env.DB.prepare("UPDATE sites SET created_at='2030-01-01' WHERE id=?1").bind(site).run()
    const store = createStructureStore(
      env.DB,
      () => AT,
      () => content,
    )
    await expect(store[action](site, { userId: 'other', meta: null })).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(
      await content.prepare('SELECT version,deleted_at FROM sites WHERE id=?1').bind(site).first(),
    ).toEqual({ version: 7, deleted_at: deleted })
  },
)

it('never repairs a recreated site from an older store with a higher version', async () => {
  const { site, content, listed, history, events } = await behind()
  await env.DB.prepare("UPDATE sites SET created_at = '2026-12-17' WHERE id = ?1").bind(site).run()
  expect(await repairDefinition(env.DB, content, site, AT)).toBe(false)
  expect([await listed(), await history(), await events()]).toEqual([
    { version: 6, definition: LISTED, deleted_at: null },
    [],
    [],
  ])
})

it('rejects a mirror already read before a site was recreated without recording it', async () => {
  const { site, listed, history } = await behind()
  const at = AT.toISOString()
  await expect(
    mirror(
      env.DB,
      site,
      null,
      at,
      { createdAt: 'another-creation', version: 7, definition: LIVE, deletedAt: null },
      { id: 'sit_replaced', at, before: LISTED, after: LIVE },
    ),
  ).rejects.toThrow('not recorded')
  expect([await listed(), await history()]).toEqual([
    { version: 6, definition: LISTED, deleted_at: null },
    [],
  ])
})

function failing(when: (query: string) => boolean): D1Database {
  return new Proxy(env.DB, {
    get: (db, name) => {
      if (name !== 'prepare') {
        const value: unknown = Reflect.get(db, name)
        return typeof value === 'function' ? value.bind(db) : value
      }
      return (query: string) => {
        if (when(query)) throw new Error('D1 is away')
        return db.prepare(query)
      }
    },
  })
}

it('takes the definition to D1 once, with the lists of every version and of what it dropped in its event', async () => {
  const { site, content, listed, history, events } = await behind()

  const repaired = await repairDefinition(env.DB, content, site, AT)
  const again = await repairDefinition(env.DB, content, site, AT)

  expect([repaired, again]).toEqual([true, false])
  expect(await listed()).toEqual({ version: 7, definition: LIVE, deleted_at: null })
  expect(await history()).toEqual([
    { version: 7, before: LISTED, after: LIVE, created_at: AT.toISOString() },
  ])
  expect(await events()).toEqual([
    [
      'site',
      'list:docs:en',
      'list:docs:*',
      'list:news:en',
      'list:news:*',
      'list:docs:en:1.x',
      'list:docs:*:1.x',
      'list:docs:en:2.x',
      'list:docs:*:2.x',
      'list:docs:en:3.x',
      'list:docs:*:3.x',
    ],
  ])
})

it('takes to D1 that a site was put in the trash, and says in its history that it left', async () => {
  const { site, content, listed, history } = await behind(BEFORE)

  expect(await repairDefinition(env.DB, content, site, AT)).toBe(true)
  expect(await listed()).toEqual({ version: 7, definition: LIVE, deleted_at: BEFORE })
  expect((await history()).map((change) => change['after'])).toEqual([null])
})

it('leaves to a copy that started meanwhile the definition it carries', async () => {
  const { site, content, listed, history } = await behind()
  await content
    .prepare(
      `INSERT INTO jobs (id, site_id, kind, source, target, mode, phase, done, state, created_at, updated_at)
       VALUES ('cvj_1', ?1, 'content_version_copy', 'docs', 'docs@2', 'published', 'entries', 0, 'running', ?2, ?2)`,
    )
    .bind(site, BEFORE)
    .run()

  expect(await repairDefinition(env.DB, content, site, AT)).toBe(false)
  expect([await listed(), await history()]).toEqual([
    { version: 6, definition: LISTED, deleted_at: null },
    [],
  ])
})

it('keeps its event when D1 took the definition but failed to say so, and when nobody can tell', async () => {
  const one = await behind()
  const two = await behind()
  let reads = 0

  await expect(
    repairDefinition(
      failing((query) => query.startsWith('SELECT id, version, before')),
      one.content,
      one.site,
      AT,
    ),
  ).rejects.toThrow('D1 is away')
  await expect(
    repairDefinition(
      failing(
        (query) =>
          query.startsWith('UPDATE') || (query.startsWith('SELECT version') && (reads += 1) > 1),
      ),
      two.content,
      two.site,
      AT,
    ),
  ).rejects.toThrow('D1 is away')

  expect((await one.events()).length).toBe(1)
  expect((await two.events()).length).toBe(1)
  expect((await one.listed())?.['version']).toBe(7)
})
