import { OPERATIONS } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { allHandlers } from '../../src/ops/index.ts'
import { routed } from '../support/store.ts'
import { DEFINITION, LIVE, setUp } from './definition-world.ts'
import { agent, warmUpComark } from './support.ts'
import type { ContentStore } from '../../src/ports.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const ID = /^mni_[0-9A-HJKMNP-TV-Z]{26}$/

const UPDATE_SITE = OPERATIONS.find((operation) => operation.name === 'update_site')
const GET_STRUCTURE = OPERATIONS.find((operation) => operation.name === 'get_structure')

const moving = (
  world: Awaited<ReturnType<typeof setUp>>,
  method: 'unpublish' | 'approveReview',
  definition: unknown,
) => {
  const context = world.context()
  let moved = false
  const store: ContentStore = {
    ...context.store,
    [method]: async (...args: never[]) => {
      if (!moved) await world.define(definition, 2)
      moved = true
      return Reflect.apply(context.store[method], context.store, args)
    },
  }
  return agent({ ...context, store })
}

describe('a definition that changes while a write goes by it', () => {
  it('keeps live an entry a menu links to since its unpublication was checked', async () => {
    const world = await setUp()
    const intro = await world.published('intro')
    const items = [{ id: LIVE.items[0]?.id, depth: 0, link: { entry: intro, collection: 'docs' } }]
    const linked = { ...DEFINITION, menus: { main: { ...LIVE, items } } }

    const answer = await moving(world, 'unpublish', linked).unpublish({ id: intro })
    const read = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'intro' })

    expect([answer.outcome, answer.menus?.map((menu) => menu.name)]).toEqual(['blocked', ['main']])
    expect(read.entry?.status).toBe('published')
  })

  it('keeps it live too when a review only unpublishes it, as what it publishes was left out', async () => {
    const world = await setUp()
    const intro = await world.published('intro')
    const other = await world.draft('other')
    const items = [{ id: LIVE.items[0]?.id, depth: 0, link: { entry: intro, collection: 'docs' } }]
    const asked = await world.writer().requestReview({
      id: other.id,
      version: other.version,
      unpublish: [{ id: intro, version: 2 }],
    })

    const answer = await moving(world, 'approveReview', {
      ...DEFINITION,
      menus: { main: { ...LIVE, items } },
    }).approveReview({ id: asked.review?.id ?? '', exclude: [other.id] })
    const read = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'intro' })

    expect([answer.outcome, read.entry?.status]).toEqual(['blocked', 'published'])
  })

  it('waits for an agent the site requires since the approval was checked', async () => {
    const world = await setUp()
    const entry = await world.draft('intro')
    const asked = await agent({
      ...world.context(),
      principal: {
        kind: 'token',
        userId: world.seeded.userId,
        tokenId: world.seeded.tokenId,
        site: world.key,
        scopes: ['content:read', 'content:write'],
      },
    }).publish({ id: entry.id, version: entry.version })
    const agents = [
      {
        name: 'reviewer',
        member: world.seeded.userId,
        events: ['review.requested'],
        delivery: { kind: 'binding', binding: 'AGENTS' },
        required: true,
      },
    ]

    const answer = await moving(world, 'approveReview', {
      ...DEFINITION,
      agents,
      review: { requireAgents: true },
    }).approveReview({ id: asked.review?.id ?? '' })

    expect([answer.outcome, answer.agents?.map(({ name }) => name)]).toEqual([
      'agents_pending',
      ['reviewer'],
    ])
  })
})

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

  it('reconciles a stale menu change over the live menu, a deletion whose base is unknown included, only when set or deleted again at the revision of the live menu', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE, footer: LIVE } })
    const changeset = await world.opened()
    const writer = world.writer()
    await writer.deleteMenu({ changeset, name: 'main', revision: 1 })
    await writer.setMenu({ changeset, name: 'footer', revision: 1, items: [] })
    const fresh = await writer.setMenu({ changeset, name: 'footer', revision: 1, items: [] })
    await routed(env.DB, world.key)
      .prepare('UPDATE changeset_versions SET base = NULL WHERE changeset_id = ?1')
      .bind(changeset)
      .run()
    const menus = async () => (await writer.getChangeset({ id: changeset })).menus

    const stale = await menus()
    const unreconciled = [
      await writer.deleteMenu({ changeset, name: 'main', revision: 0 }),
      await writer.setMenu({ changeset, name: 'footer', revision: 2, items: [] }),
      await writer.setMenu({ changeset, name: 'footer', revision: 1, proposal: 1, items: [] }),
      await writer.deleteMenu({ changeset, name: 'main', revision: 1, proposal: 1 }),
      await writer.setMenu({ changeset, name: 'footer', revision: 2, proposal: 2, items: [] }),
    ]
    const still = await menus()
    const reconciled = [
      await writer.deleteMenu({ changeset, name: 'main', revision: 1, proposal: 0 }),
      await writer.setMenu({ changeset, name: 'footer', revision: 1, proposal: 2, items: [] }),
    ]

    expect(fresh).toEqual({ outcome: 'conflict', currentRevision: 2 })
    expect(stale).toEqual([
      { name: 'footer', change: 'changed', revision: 2, liveRevision: 1, stale: true },
      { name: 'main', change: 'deleted', revision: null, liveRevision: 1, stale: true },
    ])
    expect(unreconciled).toEqual([
      { outcome: 'not_found' },
      { outcome: 'unchanged', revision: 2 },
      { outcome: 'conflict', currentRevision: 2 },
      { outcome: 'not_found' },
      { outcome: 'unchanged', revision: 2 },
    ])
    expect(still).toEqual(stale)
    expect(reconciled).toEqual([{ outcome: 'recorded' }, { outcome: 'recorded', revision: 3 }])
    expect(await menus()).toEqual([
      { name: 'footer', change: 'changed', revision: 3, liveRevision: 1, stale: false },
      { name: 'main', change: 'deleted', revision: null, liveRevision: 1, stale: false },
    ])
  })

  it('reconciles a stale menu change once the live menu is gone only when set again at revision 0', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const writer = world.writer()
    await writer.setMenu({ changeset, name: 'main', revision: 1, items: [] })
    await world.define(DEFINITION)
    const menus = async () => (await writer.getChangeset({ id: changeset })).menus

    const stale = await menus()
    const again = await writer.setMenu({ changeset, name: 'main', revision: 2, items: [] })
    const unseen = await writer.setMenu({ changeset, name: 'main', revision: 0, items: [] })
    const earlier = await writer.setMenu({
      changeset,
      name: 'main',
      revision: 2,
      proposal: 1,
      items: [],
    })
    const replaced = await writer.setMenu({
      changeset,
      name: 'main',
      revision: 0,
      proposal: 2,
      items: [],
    })

    expect(stale).toEqual([
      { name: 'main', change: 'created', revision: 2, liveRevision: null, stale: true },
    ])
    expect([again, unseen, earlier, replaced]).toEqual([
      { outcome: 'unchanged', revision: 2 },
      { outcome: 'conflict', currentRevision: 2 },
      { outcome: 'conflict', currentRevision: 2 },
      { outcome: 'recorded', revision: 3 },
    ])
    expect(await menus()).toEqual([
      { name: 'main', change: 'created', revision: 3, liveRevision: null, stale: false },
    ])
  })

  it('stays stale when edited at its own revision, not at the one of the live menu', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const writer = world.writer()
    await writer.setMenu({ changeset, name: 'main', revision: 1, items: [] })
    await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 5 } } })
    const items = [{ depth: 0, label: { en: 'About' }, link: { path: '/about/' } }]

    const set = await writer.setMenu({ changeset, name: 'main', revision: 2, items })

    expect([set, (await writer.getChangeset({ id: changeset })).menus]).toEqual([
      { outcome: 'recorded', revision: 6 },
      [{ name: 'main', change: 'changed', revision: 6, liveRevision: 5, stale: true }],
    ])
  })

  it('stays stale when an agent signed in over OAuth, with no person of the admin, edits it', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    await world.writer().setMenu({ changeset, name: 'main', revision: 1, items: [] })
    await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 5 } } })
    if (world.person.kind !== 'oauth') throw new Error('the person signs in over OAuth')
    const { person: _, ...client } = world.person
    const items = [{ depth: 0, label: { en: 'About' }, link: { path: '/about/' } }]

    const set = await agent(world.context(client)).setMenu({
      changeset,
      name: 'main',
      revision: 2,
      items,
    })
    const menus = (await world.writer().getChangeset({ id: changeset })).menus

    expect([set, menus]).toEqual([
      { outcome: 'recorded', revision: 6 },
      [{ name: 'main', change: 'changed', revision: 6, liveRevision: 5, stale: true }],
    ])
  })

  it('answers a person of the admin conflict over a stale menu, set or deleted at its own revision', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const items = [{ depth: 0, label: { en: 'About' }, link: { path: '/about/' } }]
    const person = world.approver()
    const first = await person.setMenu({ changeset, name: 'main', revision: 1, items: [] })
    const fresh = await person.setMenu({ changeset, name: 'main', revision: 2, items })
    await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 5 } } })

    const set = await person.setMenu({ changeset, name: 'main', revision: 3, items: [] })
    const held = await person.getMenu({ name: 'main', changeset })
    const same = await person.setMenu({
      changeset,
      name: 'main',
      revision: 3,
      items: held.menu?.items ?? [],
    })
    const deleted = await person.deleteMenu({ changeset, name: 'main', revision: 3 })
    const reconciled = await person.setMenu({
      changeset,
      name: 'main',
      revision: 5,
      proposal: 3,
      items,
    })

    expect([first, fresh, set, same, deleted, reconciled]).toEqual([
      { outcome: 'recorded', revision: 2 },
      { outcome: 'recorded', revision: 3 },
      { outcome: 'conflict', currentRevision: 3 },
      { outcome: 'conflict', currentRevision: 3 },
      { outcome: 'conflict', currentRevision: 3 },
      { outcome: 'recorded', revision: 6 },
    ])
  })

  it('answers a person of the admin conflict when the live menu moves as the write records', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const other = await world.opened()
    await world.writer().setMenu({ changeset: other, name: 'main', revision: 1, items: [] })
    const context = world.context(world.person)
    let moved = false
    const store: ContentStore = {
      ...context.store,
      recordDefinitionChanges: async (...args) => {
        if (!moved) await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 2 } } })
        moved = true
        return context.store.recordDefinitionChanges(...args)
      },
    }

    const set = await agent({ ...context, store }).setMenu({
      changeset,
      name: 'main',
      revision: 1,
      items: [],
    })
    const menus = (await world.writer().getChangeset({ id: changeset })).menus

    expect([set, menus]).toEqual([{ outcome: 'conflict', currentRevision: 2 }, []])
  })

  it.each([
    {
      transition: 'is created',
      before: DEFINITION,
      after: { ...DEFINITION, menus: { main: LIVE } },
      revision: 0,
      currentRevision: 1,
    },
    {
      transition: 'is deleted',
      before: { ...DEFINITION, menus: { main: LIVE } },
      after: DEFINITION,
      revision: 1,
      currentRevision: 0,
    },
  ])(
    'answers a person of the admin conflict when the live menu $transition as the write records',
    async ({ before, after, revision, currentRevision }) => {
      const world = await setUp()
      await world.define(before)
      const changeset = await world.opened()
      const other = await world.opened()
      const writer = world.writer()
      await writer.setMenu({ changeset: other, name: 'main', revision, items: [] })
      const context = world.context(world.person)
      let moved = false
      const store: ContentStore = {
        ...context.store,
        recordDefinitionChanges: async (...args) => {
          if (!moved) await world.define(after)
          moved = true
          return context.store.recordDefinitionChanges(...args)
        },
      }

      const set = await agent({ ...context, store }).setMenu({
        changeset,
        name: 'main',
        revision,
        items: [],
      })
      const menus = (await writer.getChangeset({ id: changeset })).menus

      expect([set, menus]).toEqual([{ outcome: 'conflict', currentRevision }, []])
    },
  )

  it('answers a person of the admin conflict when the live menu moves as a reconciling deletion records', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    await world.writer().setMenu({ changeset, name: 'main', revision: 1, items: [] })
    await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 3 } } })
    const context = world.context(world.person)
    let moved = false
    const store: ContentStore = {
      ...context.store,
      recordDefinitionChanges: async (...args) => {
        if (!moved) await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 4 } } })
        moved = true
        return context.store.recordDefinitionChanges(...args)
      },
    }

    const deleted = await agent({ ...context, store }).deleteMenu({
      changeset,
      name: 'main',
      revision: 3,
      proposal: 2,
    })
    const menus = (await world.writer().getChangeset({ id: changeset })).menus

    expect([deleted, menus]).toEqual([
      { outcome: 'conflict', currentRevision: 2 },
      [{ name: 'main', change: 'changed', revision: 2, liveRevision: 4, stale: true }],
    ])
  })

  it('stays stale when set again at revision 0 over its deletion, once the live menu was edited', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const writer = world.writer()
    const deleted = await writer.deleteMenu({ changeset, name: 'main', revision: 1 })
    await world.define({ ...DEFINITION, menus: { main: { ...LIVE, revision: 5 } } })

    const set = await writer.setMenu({ changeset, name: 'main', revision: 0, items: [] })

    expect([deleted, set]).toEqual([{ outcome: 'recorded' }, { outcome: 'recorded', revision: 6 }])
    expect((await writer.getChangeset({ id: changeset })).menus).toEqual([
      { name: 'main', change: 'changed', revision: 6, liveRevision: 5, stale: true },
    ])
  })

  it('sets a menu again in one call once it and the live one were deleted', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const changeset = await world.opened()
    const writer = world.writer()
    const deleted = await writer.deleteMenu({ changeset, name: 'main', revision: 1 })
    const other = await world.opened()
    await writer.deleteMenu({ changeset: other, name: 'main', revision: 1 })
    await world.live(other)

    const set = await writer.setMenu({ changeset, name: 'main', revision: 0, items: [] })

    expect([deleted, set]).toEqual([{ outcome: 'recorded' }, { outcome: 'recorded', revision: 2 }])
    expect((await writer.getChangeset({ id: changeset })).menus).toEqual([
      { name: 'main', change: 'created', revision: 2, liveRevision: null, stale: false },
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

const BILINGUAL = {
  locales: ['en', 'es'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: {
        type: 'object',
        properties: { title: { type: 'string' }, group: { type: 'string' } },
      },
      routes: { en: '/docs/:slug/', es: '/es/docs/:slug/' },
      translationGroupField: 'group',
    },
  },
}

const LINKED = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
const OTHER_LINKED = 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VY'

describe('menus go live with their ChangeSet', () => {
  it('puts a menu live with the pages it links, in each locale, and a rollback takes it back off', async () => {
    const world = await setUp(BILINGUAL)
    const changeset = await world.opened()
    const page = async (locale: string, slug: string, title: string) => {
      const created = await world.writer().createDraft({
        collection: 'docs',
        locale,
        slug,
        markdown: `---\ntitle: ${title}\ngroup: landing\n---\n\n${title}.\n`,
        changeset,
      })
      if (created.entry === undefined) throw new Error(JSON.stringify(created))
      return created.entry.id
    }
    const landing = await page('en', 'landing', 'Welcome')
    const portada = await page('es', 'portada', 'Bienvenida')
    const set = await world.writer().setMenu({
      changeset,
      name: 'main',
      revision: 0,
      items: [
        { depth: 0, label: { en: 'Product', es: 'Producto' }, link: null },
        { depth: 1, link: { entry: landing } },
      ],
    })
    const before = await world.writer().getMenu({ name: 'main' })

    const release = await world.live(changeset)
    const en = await world.writer().getMenu({ name: 'main', locale: 'en' })
    const es = await world.writer().getMenu({ name: 'main', locale: 'es' })
    const { base } = await world.writer().listReleases({})
    const rolled = await world
      .approver()
      .rollbackRelease({ id: release.previousId ?? '', seen: base })
    const after = await world.writer().getMenu({ name: 'main' })

    const [heading, link] = en.menu?.items.map((item) => item.id) ?? []
    const item = (label: string, href: string | null) => ({
      depth: 0,
      external: false,
      label,
      href,
    })
    expect([set, before]).toEqual([{ outcome: 'recorded', revision: 1 }, { outcome: 'not_found' }])
    expect([en.resolved, es.resolved, en.unresolved, es.unresolved]).toEqual([
      [
        { ...item('Product', null), id: heading },
        {
          ...item('Welcome', '/docs/landing/'),
          id: link,
          depth: 1,
          entry: { collection: 'docs', id: landing, locale: 'en', slugPath: 'landing' },
        },
      ],
      [
        { ...item('Producto', null), id: heading },
        {
          ...item('Bienvenida', '/es/docs/portada/'),
          id: link,
          depth: 1,
          entry: { collection: 'docs', id: portada, locale: 'es', slugPath: 'portada' },
        },
      ],
      [],
      [],
    ])
    expect([rolled.outcome, after]).toEqual(['rolled_back', { outcome: 'not_found' }])
  })

  it('blocks the review and the activation of a ChangeSet that unpublishes an entry a live menu links', async () => {
    const world = await setUp()
    const intro = await world.published('intro')
    await world.define({
      ...DEFINITION,
      menus: {
        main: {
          revision: 1,
          label: {},
          items: [
            ...LIVE.items,
            { id: LINKED, depth: 0, label: {}, link: { entry: intro, collection: 'docs' } },
          ],
        },
      },
    })
    const changeset = await world.opened()
    const unpublished = await world.writer().unpublish({ id: intro, changeset })
    const generation = (await world.writer().getChangeset({ id: changeset })).changeset?.generation

    const asked = await world.writer().requestReview({ changeset })
    const activated = await world
      .approver()
      .activateChangeset({ id: changeset, generation: generation ?? -1 })

    const menuLinks = [{ menu: 'main', item: LINKED, entry: intro }]
    expect(unpublished.outcome).toBe('unpublished')
    expect(asked).toEqual({ outcome: 'blocked', menuLinks })
    expect([activated.outcome, activated.menuLinks]).toEqual(['blocked', menuLinks])
  })

  it('AC-2.2-5: keeps published an entry a live menu links, unpublished now or at a time, and names the item', async () => {
    const world = await setUp()
    const intro = await world.published('intro')
    const other = await world.published('other')
    await world.define(
      {
        ...DEFINITION,
        menus: {
          main: {
            revision: 1,
            label: {},
            items: [
              ...LIVE.items,
              { id: LINKED, depth: 0, label: {}, link: { entry: intro, collection: 'docs' } },
            ],
          },
        },
      },
      2,
    )

    const unpublished = await world.writer().unpublish({ id: intro })
    const scheduled = await world
      .writer()
      .scheduleUnpublish({ id: intro, unpublishAt: '2026-12-16T12:00:00.000Z' })
    const now = await world
      .writer()
      .scheduleUnpublish({ id: intro, unpublishAt: '2026-12-14T12:00:00.000Z' })
    const still = await world
      .writer()
      .getEntry({ collection: 'docs', locale: 'en', slug: 'intro', published: true })
    const unlinked = await world.writer().unpublish({ id: other })

    const menus = [{ name: 'main', item: LINKED }]
    expect([unpublished.outcome, unpublished.entry?.id, unpublished.menus]).toEqual([
      'blocked',
      intro,
      menus,
    ])
    expect([scheduled.outcome, scheduled.menus, now.outcome, now.menus]).toEqual([
      'blocked',
      menus,
      'blocked',
      menus,
    ])
    expect([still.outcome, still.entry?.status, unlinked.outcome]).toEqual([
      'ok',
      'published',
      'unpublished',
    ])
  })

  it('answers conflict for a menu another ChangeSet changed first, at its review and its activation', async () => {
    const world = await setUp()
    await world.define({ ...DEFINITION, menus: { main: LIVE } })
    const first = await world.opened()
    const second = await world.opened()
    for (const [changeset, path] of [
      [first, '/blog/'],
      [second, '/news/'],
    ] as const) {
      await world.writer().setMenu({
        changeset,
        name: 'main',
        revision: 1,
        items: [...LIVE.items, { depth: 0, label: { en: 'More' }, link: { path } }],
      })
    }
    const generation = await world.approved(second)

    await world.live(first)
    const menus = (await world.writer().getChangeset({ id: second })).menus
    const asked = await world.writer().requestReview({ changeset: second })
    const activated = await world.approver().activateChangeset({ id: second, generation })

    expect(menus).toEqual([
      { name: 'main', change: 'changed', revision: 3, liveRevision: 2, stale: true },
    ])
    expect(asked).toEqual({ outcome: 'conflict' })
    expect(activated.outcome).toBe('conflict')
  })
})

describe('a review of a group and the menus of the site', () => {
  it('blocks asking and approving a review that unpublishes an entry a live menu links, and names the item', async () => {
    const world = await setUp()
    const intro = await world.published('intro')
    const guide = await world.published('guide')
    const next = await world.draft('next')
    const pending = await world.writer().requestReview({
      id: next.id,
      version: next.version,
      unpublish: [{ id: intro, version: 2 }],
    })
    await world.define(
      {
        ...DEFINITION,
        menus: {
          main: {
            revision: 1,
            label: {},
            items: [
              { id: LINKED, depth: 0, label: {}, link: { entry: intro, collection: 'docs' } },
              { id: OTHER_LINKED, depth: 0, label: {}, link: { entry: guide, collection: 'docs' } },
            ],
          },
        },
      },
      2,
    )

    const approved = await world.approver().approveReview({ id: pending.review?.id ?? '' })
    const asked = await world.writer().requestReview({
      id: next.id,
      version: next.version,
      unpublish: [{ id: guide, version: 2 }],
    })

    expect(pending.outcome).toBe('pending_review')
    expect([approved.outcome, approved.failedEntry, approved.menuLinks]).toEqual([
      'blocked',
      intro,
      [{ menu: 'main', item: LINKED, entry: intro }],
    ])
    expect([asked.outcome, asked.failedEntry, asked.menuLinks]).toEqual([
      'blocked',
      guide,
      [{ menu: 'main', item: OTHER_LINKED, entry: guide }],
    ])
  })
})
