import {
  defineCollection,
  defineConfig,
  makePreviewSession,
  resolveConfig,
  siteDefinitionData,
  type ResolvedSite,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { allHandlers } from '../../src/ops/index.ts'
import type { Principal } from '../../src/auth/types.ts'
import { createPreviewRpc, createRpc } from '../../src/rpc/index.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { fixedClock } from '../db/support.ts'
import { START } from '../ops/world.ts'
import { agent, contextFor, newTenant, warmUpComark } from '../ops/support.ts'
import { seedSite } from '../support/sites.ts'
import { routed, storeOf } from '../support/store.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = z.looseObject({ title: z.string().min(1) })

const docs = defineCollection({ schema: page, routes: { en: '/docs/:contentVersion/:slug/' } })

const notes = defineCollection({ schema: page, routes: { en: '/notes/:slug/' } })

function siteOf(key: string): ResolvedSite {
  const site = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          locales: ['en'],
          defaultLocale: 'en',
          collections: { notes, docs, 'docs@2': docs },
          contentVersions: {
            docs: {
              urlStrategy: 'clean',
              next: 3,
              aliases: { stable: '1.x' },
              versions: { docs: { key: '1.x', order: 1 }, 'docs@2': { key: '2.x', order: 2 } },
            },
          },
        },
      },
    }),
  ).sites.get(key)
  if (site === undefined) throw new Error(`resolveConfig lost the site ${key}`)
  return site
}

const FIRST = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
const SECOND = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VB'
const THIRD = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VC'

type Link = { entry: string; collection: string; contentVersion?: string }

async function newWorld(label: string) {
  const owner = await newTenant(env.DB, label)
  const tenant = { ...owner, site: siteOf(owner.key) }
  const time = fixedClock(START)
  const writer = agent(contextFor(tenant, storeOf(env.DB, time.clock), { clock: time.clock }))
  const publish = async (collection: string, slug: string) => {
    const created = await writer.createDraft({
      collection,
      locale: 'en',
      slug,
      markdown: `---\ntitle: The ${slug}\n---\n\nThe ${slug}, in ${collection}.\n`,
    })
    if (created.entry === undefined) throw new Error(`${slug}: ${JSON.stringify(created)}`)
    const published = await writer.publish({ id: created.entry.id, version: created.entry.version })
    if (published.outcome !== 'published') throw new Error(`${slug}: ${published.outcome}`)
    return created.entry.id
  }
  const samePage = async (key: string, ...ids: string[]) => {
    for (const id of ids) {
      await routed(env.DB, owner.key)
        .prepare('UPDATE entries SET page_key = ?1 WHERE id = ?2 AND site_id = ?3')
        .bind(key, id, owner.key)
        .run()
    }
  }
  const reader = (links: readonly [string, Link][]) => {
    const menu = {
      revision: 1,
      label: { en: 'Main' },
      items: links.map(([id, link]) => ({ id, depth: 0, label: {}, link })),
    }
    const sites = new Map([[owner.key, { ...tenant.site, menus: { main: menu } }]])
    const deps = { sites, handlers, clock: time.clock, log: () => {} }
    return createRpc(deps, { DB: env.DB, SITES: env.SITES })
  }
  return { key: owner.key, writer, publish, samePage, reader }
}

describe('getMenu over RPC', () => {
  it('answers the path a linked entry has now: move_entry moves it in the menu, which does not change', async () => {
    const world = await newWorld('rpc-menu-move')
    const intro = await world.publish('notes', 'intro')
    const rpc = world.reader([[FIRST, { entry: intro, collection: 'notes' }]])

    const before = await rpc.getMenu(world.key, 'main')
    const moved = await world.writer.moveEntry({ id: intro, version: 2, slug: 'start' })
    const after = await rpc.getMenu(world.key, 'main', { locale: 'en' })

    const item = (slugPath: string) => ({
      id: FIRST,
      label: 'The intro',
      href: `/notes/${slugPath}/`,
      external: false,
      entry: { id: intro, collection: 'notes', locale: 'en', slugPath },
      children: [],
    })
    const answer = (slugPath: string) => ({
      outcome: 'ok',
      name: 'main',
      locale: 'en',
      revision: 1,
      label: 'Main',
      items: [item(slugPath)],
      tags: ['site', `entry:${intro}`],
    })
    expect(moved.outcome).toBe('moved')
    expect([before, after]).toEqual([answer('intro'), answer('start')])
  })

  it('serves a link in the stable version, in the version read, and in the version it is pinned to', async () => {
    const world = await newWorld('rpc-menu-versions')
    const one = await world.publish('docs', 'guide')
    const two = await world.publish('docs@2', 'guide')
    const fresh = await world.publish('docs@2', 'fresh')
    await world.samePage(one, one, two)
    const rpc = world.reader([
      [FIRST, { entry: two, collection: 'docs' }],
      [SECOND, { entry: fresh, collection: 'docs' }],
      [THIRD, { entry: two, collection: 'docs', contentVersion: '1.x' }],
    ])

    const stable = await rpc.getMenu(world.key, 'main')
    const second = await rpc.getMenu(world.key, 'main', { contentVersion: '2.x' })

    const item = (id: string, entry: string, href: string, contentVersion: string) => ({
      id,
      label: `The ${href.split('/').at(-2)}`,
      href,
      external: false,
      entry: {
        id: entry,
        collection: 'docs',
        contentVersion,
        locale: 'en',
        slugPath: href.split('/').at(-2),
      },
      children: [],
    })
    expect([
      stable.outcome === 'ok' && stable.items,
      second.outcome === 'ok' && second.items,
    ]).toEqual([
      [item(FIRST, one, '/docs/guide/', '1.x'), item(THIRD, one, '/docs/guide/', '1.x')],
      [
        item(FIRST, two, '/docs/2.x/guide/', '2.x'),
        item(SECOND, fresh, '/docs/2.x/fresh/', '2.x'),
        item(THIRD, one, '/docs/guide/', '1.x'),
      ],
    ])
    expect(stable.outcome === 'ok' && stable.tags).toEqual([
      'site',
      `entry:${two}`,
      `entry:${fresh}`,
      `entry:${one}`,
    ])
  })

  it('answers not_found for a menu the site has not', async () => {
    const world = await newWorld('rpc-menu-none')
    const rpc = world.reader([])

    expect(await rpc.getMenu(world.key, 'footer')).toEqual({ outcome: 'not_found' })
  })
})

const SECRET = 'm'.repeat(32)
const ORIGIN = 'https://menus.example'

async function previewWorld() {
  const key = `rpc-menus-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  const definition = siteDefinitionData.parse({
    locales: ['en'],
    defaultLocale: 'en',
    collections: {
      docs: {
        schema: { type: 'object', properties: { title: { type: 'string' } } },
        routes: { en: '/docs/:slug/' },
      },
    },
  })
  await routed(env.DB, key)
    .prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(definition), key)
    .run()
  const time = fixedClock(START)
  const registry = createSiteRegistry({ now: () => time.clock.now(), log: () => undefined })
  await registry.refresh(env.DB, { force: true })
  const site = registry.sites.get(key)
  if (site === undefined) throw new Error(`no site ${key}`)
  const principal: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: ['content:read', 'content:write', 'content:publish'],
  }
  const store = storeOf(env.DB, time.clock)
  const writer = agent({
    ...contextFor({ key, site, userId: seeded.userId, tokenId: seeded.tokenId }, store, {
      clock: time.clock,
      principal,
    }),
  })
  const preview = async (changeset: string) => {
    const generation = (await writer.getChangeset({ id: changeset })).changeset?.generation ?? -1
    const { session } = await makePreviewSession({
      secret: SECRET,
      site: key,
      target: { changeset, generation },
      origin: ORIGIN,
      now: time.clock.now(),
    })
    const deps = { sites: registry.sites, handlers, clock: time.clock, log: () => {} }
    const rpcEnv = { DB: env.DB, SITES: env.SITES, HOLLWARE_SECRET: SECRET }
    return createPreviewRpc(deps, rpcEnv).getMenu({ site: key, session, origin: ORIGIN }, 'main')
  }
  return { key, writer, store, preview, registry, time }
}

describe('getMenu in the preview of a ChangeSet', () => {
  it('reads the menu the ChangeSet sets, linking a page born in it, where the published site has none', async () => {
    const { writer, preview, key, registry, time } = await previewWorld()
    const changeset = (await writer.createChangeset({ title: 'Menus' })).changeset.id
    const born = await writer.createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'returns',
      markdown: '---\ntitle: Returns\n---\n\nWithin 30 days.\n',
      changeset,
    })
    const set = await writer.setMenu({
      changeset,
      name: 'main',
      revision: 0,
      label: { en: 'Main' },
      items: [{ depth: 0, link: { entry: born.entry?.id ?? '' } }],
    })
    const inside = await preview(changeset)
    const deps = { sites: registry.sites, handlers, clock: time.clock, log: () => {} }
    const outside = await createRpc(deps, {
      DB: env.DB,
      SITES: env.SITES,
      HOLLWARE_SECRET: SECRET,
    }).getMenu(key, 'main')

    const item = inside.outcome === 'ok' ? inside.items[0]?.id : undefined
    expect(set).toEqual({ outcome: 'recorded', revision: 1 })
    expect(inside).toEqual({
      outcome: 'ok',
      name: 'main',
      locale: 'en',
      revision: 1,
      label: 'Main',
      items: [
        {
          id: item,
          label: 'Returns',
          href: '/docs/returns/',
          external: false,
          entry: { id: born.entry?.id, collection: 'docs', locale: 'en', slugPath: 'returns' },
          children: [],
        },
      ],
      tags: ['site', `entry:${born.entry?.id}`],
    })
    expect(outside).toEqual({ outcome: 'not_found' })
  })

  it('answers conflict, and never the published site, for a ChangeSet whose definition does not hold', async () => {
    const { writer, store, preview, key } = await previewWorld()
    const changeset = (await writer.createChangeset({ title: 'Menus' })).changeset.id
    await writer.setMenu({ changeset, name: 'main', revision: 0, items: [] })
    await store.recordDefinitionChanges(key, changeset, [
      { path: ['defaultLocale'], value: '"fr"', base: '["en"]', expected: 0 },
    ])

    await expect(preview(changeset)).rejects.toMatchObject({
      code: 'conflict',
      message: `The ChangeSet ${changeset} would leave a site whose definition does not hold: sites.${key}.defaultLocale is "fr", which is not one of the locales ("en").`,
    })
  })
})
