import { OPERATIONS, siteDefinitionData } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { handlers } from '../../src/ops/index.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedSite } from '../support/sites.ts'
import { routed, storeOf } from '../support/store.ts'
import { agent, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-15T12:00:00.000Z')

const DEFINITION = {
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/docs/:slug/' },
    },
  },
}

const ID = /^mni_[0-9A-HJKMNP-TV-Z]{26}$/

const LIVE = {
  revision: 1,
  label: {},
  items: [
    { id: 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VW', depth: 0, label: { en: 'Home' }, link: { path: '/' } },
  ],
}

const UPDATE_SITE = OPERATIONS.find((operation) => operation.name === 'update_site')
const GET_STRUCTURE = OPERATIONS.find((operation) => operation.name === 'get_structure')

async function setUp() {
  const key = `menus-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  const define = async (definition: unknown) => {
    await routed(env.DB, key)
      .prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
      .bind(JSON.stringify(siteDefinitionData.parse(definition)), key)
      .run()
    await registry.refresh(env.DB, { force: true })
  }
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await define(DEFINITION)
  const store = storeOf(env.DB, { now: () => NOW })
  const principal: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
  }
  const context = (): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal,
      view: 'head',
      store,
      clock: { now: () => NOW },
      client: { name: 'test-agent' },
      requestId: 'req',
      structure: {
        store: createStructureStore(
          env.DB,
          () => NOW,
          (site) => siteDb(env, site),
        ),
        changed: () => registry.refresh(env.DB, { force: true }),
      },
    }
  }
  const writer = () => agent(context())
  const draft = async (slug: string, changeset?: string) => {
    const created = await writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug,
      markdown: `---\ntitle: The ${slug}\n---\n\nThe page ${slug}.\n`,
      ...(changeset === undefined ? {} : { changeset }),
    })
    if (created.entry === undefined) throw new Error(JSON.stringify(created))
    return created.entry
  }
  const published = async (slug: string) => {
    const entry = await draft(slug)
    const answer = await writer().publish({ id: entry.id, version: entry.version })
    if (answer.outcome !== 'published') throw new Error(JSON.stringify(answer))
    return entry.id
  }
  const opened = async () => (await writer().createChangeset({ title: 'Menus' })).changeset.id
  return { key, define, context, writer, draft, published, opened }
}

describe('set_menu, delete_menu and get_menu in a ChangeSet', () => {
  it('records a new menu at revision 1 with an mni_ id for each item, which only its ChangeSet reads', async () => {
    const world = await setUp()
    const changeset = await world.opened()

    const set = await world.writer().setMenu({
      changeset,
      name: 'main',
      revision: 0,
      items: [{ depth: 0, label: { en: 'About' }, link: { path: '/about/' } }],
    })
    const outside = await world.writer().getMenu({ name: 'main' })
    const inside = await world.writer().getMenu({ name: 'main', changeset })

    expect(set).toEqual({ outcome: 'recorded', revision: 1 })
    expect(outside).toEqual({ outcome: 'not_found' })
    const id = inside.menu?.items[0]?.id ?? ''
    expect(id).toMatch(ID)
    expect(inside).toEqual({
      outcome: 'ok',
      menu: {
        revision: 1,
        label: {},
        items: [{ id, depth: 0, label: { en: 'About' }, link: { path: '/about/' } }],
      },
      resolved: [{ id, depth: 0, label: 'About', href: '/about/', external: false }],
      unresolved: [],
    })
  })

  it('answers conflict to a revision the menu moved from, and unchanged to the same items', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    const items = [{ depth: 0, label: { en: 'About' }, link: { path: '/about/' } }]
    await world.writer().setMenu({ changeset, name: 'main', revision: 0, items })
    const read = await world.writer().getMenu({ name: 'main', changeset })
    const kept = items.map((item, index) => ({ ...item, id: read.menu?.items[index]?.id }))

    const stale = await world.writer().setMenu({ changeset, name: 'main', revision: 0, items })
    const same = await world.writer().setMenu({ changeset, name: 'main', revision: 1, items: kept })

    expect(stale).toEqual({ outcome: 'conflict', currentRevision: 1 })
    expect(same).toEqual({ outcome: 'unchanged', revision: 1 })
  })

  it('links to an entry by its id, at the path the ChangeSet moves it to', async () => {
    const world = await setUp()
    const intro = await world.published('intro')
    const changeset = await world.opened()
    const moved = await world
      .writer()
      .moveEntry({ id: intro, version: 2, slug: 'start', changeset })
    if (moved.outcome !== 'moved') throw new Error(JSON.stringify(moved))

    await world.writer().setMenu({
      changeset,
      name: 'main',
      revision: 0,
      items: [{ depth: 0, link: { entry: intro } }],
    })
    const inside = await world.writer().getMenu({ name: 'main', changeset })

    const id = inside.menu?.items[0]?.id ?? ''
    expect([inside.menu?.items[0]?.link, inside.resolved, inside.unresolved]).toEqual([
      { entry: intro, collection: 'docs' },
      [
        {
          id,
          depth: 0,
          label: 'The intro',
          href: '/docs/start/',
          external: false,
          entry: { id: intro, collection: 'docs', locale: 'en', slugPath: 'start' },
        },
      ],
      [],
    ])
  })

  it('links only to an entry the ChangeSet publishes, one born in it included', async () => {
    const world = await setUp()
    const unpublished = await world.draft('unpublished')
    const changeset = await world.opened()
    const born = await world.draft('born', changeset)

    const refused = await world.writer().setMenu({
      changeset,
      name: 'main',
      revision: 0,
      items: [{ depth: 0, link: { entry: unpublished.id } }],
    })
    const linked = await world.writer().setMenu({
      changeset,
      name: 'main',
      revision: 0,
      items: [{ depth: 0, link: { entry: born.id } }],
    })

    expect(refused).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${world.key}.menus.main.items[0].link.entry`,
          message: `is ${unpublished.id}, which the ChangeSet does not publish`,
          fix: 'Link to a published entry, or publish it in this ChangeSet first.',
        },
      ],
    })
    expect(linked).toEqual({ outcome: 'recorded', revision: 1 })
  })

  it('deletes a menu in the ChangeSet, and get_changeset lists what it does to each menu', async () => {
    const world = await setUp()
    const changeset = await world.opened()
    await world.writer().setMenu({ changeset, name: 'main', revision: 0, items: [] })
    await world.writer().setMenu({ changeset, name: 'footer', revision: 0, items: [] })

    const created = (await world.writer().getChangeset({ id: changeset })).menus
    const deleted = await world.writer().deleteMenu({ changeset, name: 'footer', revision: 1 })
    const again = await world.writer().deleteMenu({ changeset, name: 'footer', revision: 1 })
    const read = await world.writer().getMenu({ name: 'footer', changeset })

    expect(created).toEqual([
      { name: 'footer', change: 'created', revision: 1, liveRevision: null, stale: false },
      { name: 'main', change: 'created', revision: 1, liveRevision: null, stale: false },
    ])
    expect([deleted, again, read]).toEqual([
      { outcome: 'recorded' },
      { outcome: 'not_found' },
      { outcome: 'not_found' },
    ])
    expect((await world.writer().getChangeset({ id: changeset })).menus).toEqual([
      { name: 'main', change: 'created', revision: 1, liveRevision: null, stale: false },
    ])
  })

  it('marks a menu stale in get_changeset once the live one moves past the revision it was set at', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    await world.writer().setMenu({
      changeset,
      name: 'main',
      revision: 1,
      items: [...LIVE.items, { depth: 0, label: { en: 'Blog' }, link: { path: '/blog/' } }],
    })

    const fresh = (await world.writer().getChangeset({ id: changeset })).menus
    await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 2 } } })
    const moved = (await world.writer().getChangeset({ id: changeset })).menus

    expect([fresh, moved]).toEqual([
      [{ name: 'main', change: 'changed', revision: 2, liveRevision: 1, stale: false }],
      [{ name: 'main', change: 'changed', revision: 2, liveRevision: 2, stale: true }],
    ])
  })

  it('keeps the menus of the site through update_site, and refuses other menus there', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    if (UPDATE_SITE === undefined || GET_STRUCTURE === undefined)
      throw new Error('no structure ops')

    const kept = await handlers.update_site(
      UPDATE_SITE.input.parse({
        version: 1,
        definition: { ...DEFINITION, styleGuide: 'Short.' },
      }),
      world.context(),
    )
    const refused = await handlers.update_site(
      UPDATE_SITE.input.parse({ version: 2, definition: { ...DEFINITION, menus: {} } }),
      world.context(),
    )
    const structure = await handlers.get_structure(GET_STRUCTURE.input.parse({}), world.context())

    expect(kept).toEqual({ outcome: 'updated', version: 2 })
    expect(refused).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${world.key}.menus`,
          message: 'differs from the menus of the site',
          fix: 'Leave menus out, and change menus with set_menu in a ChangeSet.',
        },
      ],
    })
    expect([structure.definition.styleGuide, structure.definition.menus]).toEqual([
      'Short.',
      { main: LIVE },
    ])
  })
})
