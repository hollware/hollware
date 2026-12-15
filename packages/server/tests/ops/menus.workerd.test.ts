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

async function setUp(definition: unknown = DEFINITION) {
  const key = `menus-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  const define = async (definition: unknown, version = 1) => {
    await routed(env.DB, key)
      .prepare('UPDATE sites SET definition = ?1, version = ?2 WHERE id = ?3')
      .bind(JSON.stringify(siteDefinitionData.parse(definition)), version, key)
      .run()
    await registry.refresh(env.DB, { force: true })
  }
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await define(definition)
  const store = storeOf(env.DB, { now: () => NOW })
  const principal: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
  }
  const person: Principal = {
    kind: 'oauth',
    userId: seeded.userId,
    clientId: 'https://hollware.test/admin/oauth-client.json',
    site: key,
    scopes: principal.scopes,
    person: { signIn: 'google', decideWith: null },
  }
  const context = (as: Principal = principal): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal: as,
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
  const approver = () => agent(context(person))
  const approved = async (changeset: string) => {
    const asked = await writer().requestReview({ changeset })
    const read = await writer().getChangeset({ id: changeset })
    const seen = {
      generation: read.changeset?.generation ?? -1,
      hash: read.hash ?? '',
      base: read.base ?? { releaseId: null, activationSeq: -1 },
    }
    const decided = await approver().approveReview({ id: asked.changesetReview?.id ?? '', seen })
    if (decided.outcome !== 'approved') throw new Error(JSON.stringify([asked, decided]))
    return seen.generation
  }
  const live = async (changeset: string) => {
    const generation = await approved(changeset)
    const activated = await approver().activateChangeset({ id: changeset, generation })
    if (activated.release === undefined) throw new Error(JSON.stringify(activated))
    return activated.release
  }
  return { key, define, context, writer, draft, published, opened, approver, approved, live }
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
      { name: 'main', change: 'changed', revision: 2, liveRevision: 2, stale: true },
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
