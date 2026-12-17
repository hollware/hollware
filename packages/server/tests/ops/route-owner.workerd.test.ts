import { OPERATIONS, siteDefinitionData, type SiteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { handlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import { resolvePath } from '../../src/ops/resolve.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import type { ContentStore, StructureStore } from '../../src/ports.ts'
import { runDueActivations } from '../../src/schedule/run.ts'
import { siteDb } from '../../src/site/content.ts'
import { jobStep } from '../../src/site/jobs.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedSite } from '../support/sites.ts'
import { storeOf } from '../support/store.ts'
import { agent, BINDING, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-17T12:00:00.000Z')
const CREATE = OPERATIONS.find((operation) => operation.name === 'create_content_version')
const SCHEMA = { type: 'object', properties: { title: { type: 'string' } } }

const DEFINITION = siteDefinitionData.parse({
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: { schema: SCHEMA, routes: { en: '/docs/:slug/' }, nesting: { maxDepth: 3 } },
    blog: { schema: SCHEMA, routes: { en: '/blog/:slug/' } },
  },
})

async function setUp(
  wrap: (store: StructureStore) => StructureStore = (store) => store,
  over: (store: ContentStore) => ContentStore = (store) => store,
) {
  const key = `routes-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const store = over(storeOf(env.DB, { now: () => NOW }))
  const principal: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
  }
  const structure = wrap(
    createStructureStore(
      env.DB,
      () => NOW,
      (site) => siteDb(env, site),
    ),
  )
  const person: Principal = {
    kind: 'oauth',
    userId: seeded.userId,
    clientId: 'https://hollware.test/admin/oauth-client.json',
    site: key,
    scopes: principal.scopes,
    person: { signIn: 'google', decideWith: null },
  }
  const context = (receipts = false): OperationContext => {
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
      receipts,
      structure: { store: structure, changed: () => registry.refresh(env.DB, { force: true }) },
    }
  }
  const create = async (collection: string, slug: string, parent?: string) => {
    const created = await agent(context()).createDraft({
      collection,
      locale: 'en',
      slug,
      markdown: `---\ntitle: ${slug}\n---\n\nThe page ${slug}.\n`,
      ...(parent === undefined ? {} : { parent }),
    })
    if (created.entry === undefined) throw new Error(JSON.stringify(created))
    return { ...created.entry, verdict: created.verdict }
  }
  const publish = async (collection: string, slug: string, parent?: string) => {
    const { id, version } = await create(collection, slug, parent)
    const answer = await agent(context()).publish({ id, version })
    if (answer.outcome !== 'published') throw new Error(JSON.stringify(answer))
    return id
  }
  const answers = async (path: string) => {
    const found = await resolvePath(
      { path },
      { ...context(), principal: BINDING, view: 'published', reader: true },
    )
    return found.outcome === 'ok' ? `${found.collection} ${found.slug}` : found.outcome
  }
  const current = async () => handlers.get_structure({}, context())
  const change = async (edit: (definition: SiteDefinitionData) => SiteDefinitionData) => {
    const { version, definition } = await current()
    return handlers.update_site(
      { version, definition: edit(siteDefinitionData.parse(definition)), confirm: true },
      context(),
    )
  }
  const route = (name: string, en: string) => (definition: SiteDefinitionData) => ({
    ...definition,
    collections: {
      ...definition.collections,
      [name]:
        siteDefinitionData.parse({
          ...DEFINITION,
          collections: { [name]: { schema: SCHEMA, routes: { en }, nesting: { maxDepth: 2 } } },
        }).collections[name] ?? DEFINITION.collections['blog']!,
    },
  })
  const approver = () => agent({ ...context(), principal: person })
  const home =
    (en: string, name = 'home') =>
    (definition: SiteDefinitionData) => ({
      ...definition,
      collections: {
        ...definition.collections,
        ...siteDefinitionData.parse({
          ...DEFINITION,
          collections: { [name]: { schema: SCHEMA, singleton: true, routes: { en } } },
        }).collections,
      },
    })
  const open = async () => (await agent(context()).createChangeset({ title: 'Later' })).changeset.id
  const goLive = async (changeset: string) => {
    const asked = await agent(context()).requestReview({ changeset })
    const read = await agent(context()).getChangeset({ id: changeset })
    const seen = {
      generation: read.changeset?.generation ?? -1,
      hash: read.hash ?? '',
      base: read.base ?? { releaseId: null, activationSeq: -1 },
    }
    await approver().approveReview({ id: asked.changesetReview?.id ?? '', seen })
    const live = await approver().activateChangeset({
      id: changeset,
      generation: seen.generation,
    })
    if (live.release === undefined) throw new Error(JSON.stringify(live))
    return live.release.id
  }
  const copied = async (contentVersion: string, meanwhile = async () => {}) => {
    if (CREATE === undefined) throw new Error('no create_content_version')
    const answer = await invoke(
      handlers,
      CREATE,
      CREATE.input.parse({ collection: 'docs', key: contentVersion, mode: 'published' }),
      context(true),
    )
    await meanwhile()
    const stub = env.SITES.get(env.SITES.idFromName(key))
    while (
      (await runInDurableObject(stub, (_: SiteStore, state) =>
        jobStep(state.storage, env.DB, NOW),
      )) !== null
    );
    await registry.refresh(env.DB, { force: true })
    return CREATE.output.parse(answer)
  }
  const forced = async (edit: (definition: SiteDefinitionData) => SiteDefinitionData) => {
    const definition = JSON.stringify(edit(siteDefinitionData.parse((await current()).definition)))
    await runInDurableObject(env.SITES.get(env.SITES.idFromName(key)), (_: SiteStore, state) => {
      state.storage.sql.exec('UPDATE sites SET definition = ?1, version = version + 1', definition)
    })
    await env.DB.prepare('UPDATE sites SET definition = ?1, version = version + 1 WHERE id = ?2')
      .bind(definition, key)
      .run()
    await registry.refresh(env.DB, { force: true })
  }
  return {
    key,
    context,
    create,
    forced,
    publish,
    answers,
    change,
    route,
    current,
    approver,
    home,
    open,
    goLive,
    copied,
  }
}

const enable = { collection: 'docs', key: '1.x', urlStrategy: 'clean' } as const

describe('a route that would answer the page of another', () => {
  it('is refused for a version whose key is a published page with children, and nothing changes', async () => {
    const { key, context, publish, answers, current } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await publish('docs', 'secret')
    await publish('docs', 'nested', 'secret')
    const before = await current()

    const refused = await handlers.create_content_version(
      { collection: 'docs', key: 'secret', mode: 'empty', visibility: 'private' },
      context(),
    )

    expect(refused).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.collections.docs@2.routes`,
          message: 'would answer "/docs/secret/nested/", where "docs" publishes pages in en',
          fix: expect.stringContaining('move_entry'),
        },
      ],
    })
    expect((await current()).version).toBe(before.version)
    expect(await answers('/docs/secret/nested/')).toBe('docs nested')
  })

  it('is taken when only a draft is there, whose verdict blocks it from then on', async () => {
    const { context, create, answers } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await create('docs', 'secret')
    const nested = await create('docs', 'nested', 'secret')
    const parent = await agent(context()).getEntry({
      collection: 'docs',
      locale: 'en',
      slug: 'secret',
    })
    await agent(context()).publish({ id: parent.entry?.id ?? '', version: 1 })

    const created = await handlers.create_content_version(
      { collection: 'docs', key: 'secret', mode: 'empty' },
      context(),
    )
    const answer = await agent(context()).publish({ id: nested.id, version: nested.version })

    expect(created.outcome).toBe('updated')
    expect([answer.outcome, answer.verdict?.errors]).toEqual([
      'blocked',
      [
        {
          contract: 'unique-slug',
          severity: 'error',
          code: 'unique-slug.route',
          path: '',
          params: { path: '/docs/secret/nested/', collection: 'docs' },
          message: expect.stringContaining('"/docs/secret/nested/"'),
          fix: expect.stringContaining('move_entry'),
        },
      ],
    ])
    expect(await answers('/docs/secret/')).toBe('docs secret')
  })

  it('is refused for a collection and for a deeper nesting, and taken away from the published pages', async () => {
    const { context, publish, change, route, answers } = await setUp()
    await publish('docs', 'guides')
    await publish('docs', 'intro', 'guides')
    await publish('docs', 'news')
    const guides = await change(route('guides', '/docs/guides/:slug/'))
    const fixed = await change((definition) => ({
      ...definition,
      collections: {
        ...definition.collections,
        home:
          siteDefinitionData.parse({
            ...DEFINITION,
            collections: {
              home: { schema: SCHEMA, singleton: true, routes: { en: '/docs/news/' } },
            },
          }).collections['home'] ?? DEFINITION.collections['blog']!,
      },
    }))
    const free = await change(route('other', '/docs/free/:slug/'))
    const onto = await change(route('blog', '/docs/news/:slug/'))

    expect(
      [guides, fixed].map((answer) => [
        answer.outcome,
        'problems' in answer ? answer.problems?.map(({ message }) => message) : null,
      ]),
    ).toEqual([
      ['invalid', ['would answer "/docs/guides/intro/", where "docs" publishes pages in en']],
      ['invalid', ['would answer "/docs/news/", where "docs" publishes pages in en']],
    ])
    expect([free.outcome, onto.outcome]).toEqual(['updated', 'updated'])
    expect(await answers('/docs/guides/intro/')).toBe('docs intro')
    expect(context().site.collections.get('blog')?.routes['en']).toBe('/docs/news/:slug/')
  })

  it('is refused when a deeper nesting or the first version of a collection makes it', async () => {
    const { key, context, publish, change, answers } = await setUp()
    const aside = (maxDepth: number) => (definition: SiteDefinitionData) => ({
      ...definition,
      collections: {
        ...definition.collections,
        ...siteDefinitionData.parse({
          ...DEFINITION,
          collections: {
            aside: {
              schema: SCHEMA,
              routes: { en: '/docs/:slug/tips/' },
              ...(maxDepth === 1 ? {} : { nesting: { maxDepth } }),
            },
          },
        }).collections,
      },
    })
    const shallow = await change(aside(1))
    await publish('docs', 'guides')
    await publish('docs', 'intro', 'guides')
    await publish('docs', 'tips', 'intro')

    const deeper = await change(aside(2))
    const enabled = await handlers.enable_content_versions({ ...enable, key: 'guides' }, context())

    expect(shallow.outcome).toBe('updated')
    expect([deeper, enabled]).toMatchObject([
      {
        outcome: 'invalid',
        problems: [
          {
            path: `sites.${key}.collections.aside.routes`,
            message: 'would answer "/docs/guides/intro/tips/", where "docs" publishes pages in en',
          },
        ],
      },
      { outcome: 'invalid', problems: [{ path: `sites.${key}.collections.docs.routes` }] },
    ])
    expect(await answers('/docs/guides/intro/tips/')).toBe('docs tips')
  })

  it('is not asked again of a page another route answered already, which stays free to change there', async () => {
    const { context, forced, route, publish, change } = await setUp()
    await publish('docs', 'guides')
    const id = await publish('docs', 'old', 'guides')
    await forced(route('guides', '/docs/guides/:slug/'))
    const edited = await agent(context()).updateDraft({
      id,
      version: 2,
      markdown: '---\ntitle: Old\n---\n\nChanged.\n',
    })
    const again = await agent(context()).publish({ id, version: edited.entry?.version ?? 0 })
    const apart = await publish('docs', 'apart')

    const deeper = await change((definition) => {
      const guides = definition.collections['guides']
      if (guides === undefined) throw new Error('no guides')
      return {
        ...definition,
        collections: { ...definition.collections, guides: { ...guides, nesting: { maxDepth: 3 } } },
      }
    })

    expect([again.outcome, deeper.outcome]).toEqual(['published', 'updated'])
    expect(apart).toMatch(/^ent_/)
  })

  it('is refused for the collection whose pages would move there', async () => {
    const { key, change, route, publish, answers } = await setUp()
    await publish('blog', 'hello')
    const home = siteDefinitionData.parse({
      ...DEFINITION,
      collections: { home: { schema: SCHEMA, singleton: true, routes: { en: '/pages/hello/' } } },
    }).collections
    await change((definition) => ({
      ...definition,
      collections: { ...definition.collections, ...home },
    }))

    const refused = await change(route('blog', '/pages/:slug/'))

    expect(refused).toMatchObject({
      outcome: 'invalid',
      problems: [{ path: `sites.${key}.collections.home.routes` }],
    })
    expect(await answers('/blog/hello/')).toBe('blog hello')
  })

  it.each([
    ['/blog/:slug/', '/pages/intro/', '/pages/:slug/?view=full'],
    ['/pages/:slug/%3Fview=full', '/pages/intro/', '/pages/:slug/?view=full'],
    ['/blog/:slug/', '/pages/intro_guide/', '/pages/:slug%5Fguide/'],
  ])('is refused for pages at %s that %s would answer at %s', async (was, fixed, is) => {
    const { key, change, route, home, publish } = await setUp()
    await change(route('blog', was))
    await publish('blog', 'intro')
    await change(home(fixed))

    const refused = await change(route('blog', is))

    expect(refused).toMatchObject({
      outcome: 'invalid',
      problems: [{ path: `sites.${key}.collections.home.routes` }],
    })
  })

  it('tells each page once, when two new routes answer pages one under the other', async () => {
    const { key, change, route, publish } = await setUp()
    await publish('docs', 'a')
    await publish('docs', 'b', 'a')
    await publish('docs', 'c', 'b')

    const refused = await change((definition) =>
      route('wide', '/docs/a/:slug/')(route('deep', '/docs/a/b/:slug/')(definition)),
    )

    expect(refused.problems?.map(({ path, message }) => [path, message])).toEqual([
      [
        `sites.${key}.collections.wide.routes`,
        'would answer "/docs/a/b/", where "docs" publishes pages in en',
      ],
      [
        `sites.${key}.collections.deep.routes`,
        'would answer "/docs/a/b/c/", where "docs" publishes pages in en',
      ],
    ])
  })

  it('leaves a page it already answers free to change there, and takes no other in a ChangeSet', async () => {
    const { context, publish } = await setUp()
    const old = await publish('docs', 'old')
    const next = await publish('docs', 'next')
    const { site } = context()
    const blog = site.collections.get('blog')
    if (blog === undefined) throw new Error('no blog')
    const collections = new Map(site.collections).set('blog', {
      ...blog,
      singleton: true,
      routes: { en: '/docs/old/' },
    })
    const other = new Map(site.collections).set('blog', {
      ...blog,
      singleton: true,
      routes: { en: '/docs/new/' },
    })
    const within = (routed: typeof collections) =>
      agent({ ...context(), site: { ...site, collections: routed } })
    const edited = await within(collections).updateDraft({
      id: old,
      version: 2,
      markdown: '---\ntitle: Old\n---\n\nChanged.\n',
    })
    const published = await within(collections).publish({
      id: old,
      version: edited.entry?.version ?? 0,
    })
    const { changeset } = await agent(context()).createChangeset({ title: 'Move' })
    await agent(context()).moveEntry({
      id: next,
      version: 2,
      slug: 'new',
      changeset: changeset.id,
    })
    const moved = await within(other).getChangeset({ id: changeset.id, item: next })

    expect(published.outcome).toBe('published')
    expect(moved.items?.[0]?.verdict?.errors.map(({ code }) => code)).toEqual(['unique-slug.route'])
  })

  it('is refused when a locale of the same collection makes it, with the same slug', async () => {
    const { publish, change, answers } = await setUp()
    const routed = (routes: Record<string, string>) => (definition: SiteDefinitionData) => {
      const { docs, blog } = definition.collections
      if (docs === undefined || blog === undefined) throw new Error('no collections')
      const locales = Object.keys(routes)
      return {
        ...definition,
        locales,
        collections: {
          docs: {
            ...docs,
            routes: Object.fromEntries(locales.map((one) => [one, `/${one}/docs/:slug/`])),
          },
          blog: { ...blog, routes },
        },
      }
    }
    await change(routed({ en: '/:slug/foo/' }))
    await publish('blog', 'foo')

    const refused = await change(routed({ en: '/:slug/foo/', es: '/foo/:slug/' }))

    expect(refused).toMatchObject({
      outcome: 'invalid',
      problems: [{ message: 'would answer "/foo/foo/", where "blog" publishes pages in en' }],
    })
    expect(await answers('/foo/foo/')).toBe('blog foo')
  })

  it('may take the old path of a page of a deleted version', async () => {
    const { context, publish, change, open, goLive, approver } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await handlers.create_content_version(
      { collection: 'docs', key: 'two', mode: 'empty' },
      context(),
    )
    await publish('docs@2', 'intro')
    await publish('docs', 'intro')
    const home = (definition: SiteDefinitionData) => ({
      ...definition,
      collections: {
        ...definition.collections,
        ...siteDefinitionData.parse({
          ...DEFINITION,
          collections: {
            home: { schema: SCHEMA, singleton: true, routes: { en: '/docs/two/intro/' } },
          },
        }).collections,
      },
    })
    const before = await change(home)
    const changeset = await open()
    await agent(context()).deleteContentVersion({
      collection: 'docs',
      contentVersion: 'two',
      redirectTo: '1.x',
      changeset,
    })
    await goLive(changeset)

    expect([before.outcome, (await change(home)).outcome]).toEqual(['invalid', 'updated'])
    const { base, releases } = await agent(context()).listReleases({})
    const back = approver().rollbackRelease({ id: releases.at(-1)?.id ?? '', seen: base })
    await expect(back).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('/docs/two/intro/'),
    })
  })

  it('is refused for a page published between the check and the write', async () => {
    let meanwhile = async () => {}
    const { publish, change, route, answers } = await setUp((store) => ({
      ...store,
      write: async (input) => {
        await meanwhile()
        return store.write(input)
      },
    }))
    await publish('docs', 'guides')
    meanwhile = async () => {
      meanwhile = async () => {}
      await publish('docs', 'intro', 'guides')
    }

    const refused = await change(route('guides', '/docs/guides/:slug/'))

    expect(refused).toMatchObject({
      outcome: 'invalid',
      problems: [{ message: expect.stringContaining('/docs/guides/intro/') }],
    })
    expect(await answers('/docs/guides/intro/')).toBe('docs intro')
  })

  it('cannot be changed for a deleted version, whose old paths it answers', async () => {
    const { key, context, change } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await handlers.create_content_version(
      { collection: 'docs', key: '2.x', mode: 'empty' },
      context(),
    )
    await agent(context()).deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '1.x',
    })
    const routed = (name: string, en: string) =>
      change((definition) => {
        const collection = definition.collections[name]
        if (collection === undefined) throw new Error(`no ${name}`)
        return {
          ...definition,
          collections: { ...definition.collections, [name]: { ...collection, routes: { en } } },
        }
      })

    const refused = await routed('docs@2', '/elsewhere/:contentVersion/:slug/')
    const flat = await change((definition) => {
      const collection = definition.collections['docs@2']
      if (collection === undefined) throw new Error('no docs@2')
      return {
        ...definition,
        collections: { ...definition.collections, 'docs@2': { ...collection, nesting: null } },
      }
    })
    const other = await routed('blog', '/elsewhere/:slug/')
    const translated = await change((definition) => ({
      ...definition,
      locales: ['en', 'es'],
      collections: Object.fromEntries(
        Object.entries(definition.collections).map(([name, collection]) => [
          name,
          {
            ...collection,
            routes: { ...collection.routes, es: `/es${collection.routes?.['en'] ?? ''}` },
          },
        ]),
      ),
    }))

    expect(refused).toMatchObject({
      outcome: 'invalid',
      problems: [{ path: `sites.${key}.contentVersions.docs.versions.docs@2` }],
    })
    expect(flat).toMatchObject({
      outcome: 'invalid',
      problems: [{ path: `sites.${key}.contentVersions.docs.versions.docs@2` }],
    })
    expect([other.outcome, translated.outcome]).toEqual(['updated', 'updated'])
  })

  it('is no place to move a published page or the pages under it, while a draft may go there', async () => {
    const { context, create, publish, change, route, answers } = await setUp()
    await change(route('guides', '/docs/guides/:slug/'))
    await publish('docs', 'guides')
    const alone = await publish('docs', 'alone')
    const tree = await publish('docs', 'tree')
    await publish('docs', 'leaf', 'tree')
    const draft = await create('docs', 'draft')
    const move = async (id: string, version: number, to: { slug?: string; parent?: string }) =>
      (await agent(context()).moveEntry({ id, version, ...to })).outcome

    expect([
      await move(alone, 2, { parent: 'guides' }),
      await move(tree, 2, { parent: 'guides' }),
      await move(draft.id, draft.version, { parent: 'guides' }),
      await move(alone, 2, { slug: 'lonely' }),
    ]).toEqual(['taken', 'taken', 'moved', 'moved'])
    expect(await answers('/docs/tree/leaf/')).toBe('docs leaf')
  })

  it('is no place for the children of a page that moves over it', async () => {
    const { context, publish, change, route, answers } = await setUp()
    await change(route('guides', '/docs/guides/:slug/'))
    const tree = await publish('docs', 'tree')
    await publish('docs', 'leaf', 'tree')

    const moved = await agent(context()).moveEntry({ id: tree, version: 2, slug: 'guides' })

    expect(moved.outcome).toBe('taken')
    expect(await answers('/docs/tree/leaf/')).toBe('docs leaf')
  })

  it('is told in validate for the slug it is given, not for the one the page has', async () => {
    const { context, create, publish, change, home } = await setUp()
    const id = await publish('docs', 'old')
    await change(home('/docs/new/'))
    const draft = await create('docs', 'new')
    const codes = async (slug: string) =>
      (
        await agent(context()).validate({
          id,
          collection: 'docs',
          locale: 'en',
          slug,
          markdown: '---\ntitle: Old\n---\n\nText.\n',
        })
      ).verdict.errors.map(({ code }) => code)

    expect(draft.verdict?.errors).toEqual([])
    await agent(context()).deleteEntry({ id: draft.id, version: draft.version })
    expect([await codes('new'), await codes('newer')]).toEqual([['unique-slug.route'], []])
  })

  it('is refused for a copy of the pages of a version, before it starts and when it ends', async () => {
    const { key, context, publish, change, home, copied, current } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await publish('docs', 'intro')
    await publish('docs', 'extra')
    await change(home('/docs/two/intro/'))
    await change(home('/docs/two/extra/', 'about'))

    const refused = await copied('two')
    const started = await copied('three', async () => {
      await change(home('/docs/three/intro/'))
    })

    const states = Object.values(
      (await current()).definition.contentVersions['docs']?.versions ?? {},
    )
    const jobs = await siteDb(env, key)
      .prepare("SELECT state, failure FROM jobs WHERE kind = 'content_version_copy'")
      .all()
    expect(refused).toMatchObject({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.collections.about.routes`,
          message: expect.stringContaining('would answer "/docs/two/extra/", where'),
        },
        {
          path: `sites.${key}.collections.home.routes`,
          message: expect.stringContaining('would answer "/docs/two/intro/", where'),
        },
      ],
    })
    expect(started.outcome).toBe('preparing')
    expect(states.map((one) => [one.key, one.state])).toEqual([
      ['1.x', 'ready'],
      ['three', 'deleted'],
    ])
    expect(jobs.results).toEqual([
      {
        state: 'failed',
        failure: 'The copy would publish a page where another route of the site answers.',
      },
    ])
  })

  it('is refused in the review of a ChangeSet that moves the default version, unless it moves the page', async () => {
    const { context, publish, change, home, open, approver } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await handlers.create_content_version(
      { collection: 'docs', key: '2.x', mode: 'empty' },
      context(),
    )
    const intro = await publish('docs@2', 'intro')
    await change(home('/docs/intro/'))
    const changeset = await open()
    await agent(context()).setContentVersionAlias({
      collection: 'docs',
      alias: 'stable',
      contentVersion: '2.x',
      changeset,
    })

    const refused = agent(context()).requestReview({ changeset })
    await expect(refused).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringContaining('would answer "/docs/intro/"'),
    })
    const moved = await agent(context()).moveEntry({
      id: intro,
      version: 2,
      slug: 'start',
      changeset,
    })
    const back = await agent(context()).moveEntry({
      id: intro,
      version: moved.entry?.version ?? 0,
      slug: 'intro',
      changeset,
    })
    await expect(agent(context()).requestReview({ changeset })).rejects.toMatchObject({
      code: 'invalid_input',
    })
    await agent(context()).moveEntry({
      id: intro,
      version: back.entry?.version ?? 0,
      slug: 'start',
      changeset,
    })
    const born = await agent(context()).createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug: 'extra',
      markdown: '---\ntitle: Extra\n---\n\nBorn here.\n',
      changeset,
    })
    await agent(context()).moveEntry({
      id: born.entry?.id ?? '',
      version: born.entry?.version ?? 0,
      slug: 'away',
      changeset,
    })

    const asked = await agent(context()).requestReview({ changeset })
    await change(home('/docs/extra/'))
    await publish('docs@2', 'extra')
    const read = await agent(context()).getChangeset({ id: changeset })
    const approved = approver().approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: {
        generation: read.changeset?.generation ?? -1,
        hash: read.hash ?? '',
        base: read.base ?? { releaseId: null, activationSeq: -1 },
      },
    })

    expect(asked.outcome).toBe('pending_review')
    await expect(approved).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('the store of a site', () => {
  it('refuses a move whose path a route took meanwhile, and a rollback to a page a route hides', async () => {
    let meanwhile = async () => {}
    const { context, create, publish, change, home, open, goLive, approver, answers } = await setUp(
      undefined,
      (store) => ({
        ...store,
        moveEntry: async (site, write) => {
          await meanwhile()
          return store.moveEntry(site, write)
        },
      }),
    )
    const old = await publish('docs', 'old')
    meanwhile = async () => {
      await change(home('/docs/new/'))
    }
    const moved = agent(context()).moveEntry({ id: old, version: 2, slug: 'new' })
    await expect(moved).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('/docs/new/'),
    })
    const { id } = await create('docs', 'intro')
    const first = await open()
    const edited = await agent(context()).updateDraft({
      id,
      version: 1,
      markdown: '---\ntitle: Intro\n---\n\nLive.\n',
      changeset: first,
    })
    const release = await goLive(first)
    const second = await open()
    await agent(context()).unpublish({ id, changeset: second })
    await goLive(second)
    await change(({ collections: { docs, ...others }, ...definition }) => ({
      ...definition,
      collections: { ...others, docs: { ...docs!, routes: { en: '/the docs/:slug/' } } },
    }))
    await change(home('/the docs/intro/'))
    const { base } = await agent(context()).listReleases({})

    const back = approver().rollbackRelease({ id: release, seen: base })

    expect(edited.outcome).toBe('saved')
    await expect(back).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('a page at /the docs/intro/, where'),
    })
    expect(await answers('/the docs/old/')).toBe('docs old')
  })

  it('fails the activation a route hides a page of at its time, and runs the others', async () => {
    const { key, context, create, publish, change, home, open, approver, answers } = await setUp()
    await handlers.enable_content_versions(enable, context())
    await handlers.create_content_version(
      { collection: 'docs', key: '2.x', mode: 'empty' },
      context(),
    )
    await publish('docs@2', 'intro')
    const scheduled = async (changeset: string) => {
      const asked = await agent(context()).requestReview({ changeset })
      const read = await agent(context()).getChangeset({ id: changeset })
      const seen = {
        generation: read.changeset?.generation ?? -1,
        hash: read.hash ?? '',
        base: read.base ?? { releaseId: null, activationSeq: -1 },
      }
      await approver().approveReview({ id: asked.changesetReview?.id ?? '', seen })
      const answer = await approver().activateChangeset({
        id: changeset,
        generation: seen.generation,
        publishAt: new Date(NOW.getTime() + 60_000).toISOString(),
      })
      return answer.outcome
    }
    const { id, version } = await create('docs', 'later')
    const promotion = await open()
    await agent(context()).setContentVersionAlias({
      collection: 'docs',
      alias: 'stable',
      contentVersion: '2.x',
      changeset: promotion,
    })
    const page = await open()
    await agent(context()).updateDraft({
      id,
      version,
      markdown: '---\ntitle: Later\n---\n\nLive.\n',
      changeset: page,
    })
    const outcomes = [await scheduled(promotion), await scheduled(page)]
    await change(home('/docs/intro/'))
    const { site, store, principal } = context()

    const activated = await runDueActivations({
      key: site.key,
      site: async () => site,
      store,
      clock: { now: () => new Date(NOW.getTime() + 120_000) },
      mayActivate: async (userId) => principal.kind === 'token' && userId === principal.userId,
      log: () => undefined,
    })

    const jobs = await siteDb(env, key)
      .prepare(
        'SELECT changeset_id AS changeset, state, failure FROM activation_jobs ORDER BY created_at, id',
      )
      .all()
    expect(outcomes).toEqual(['scheduled', 'scheduled'])
    expect(activated).toBe(1)
    expect(jobs.results).toEqual([
      { changeset: promotion, state: 'failed', failure: 'conflict' },
      { changeset: page, state: 'done', failure: null },
    ])
    expect(await answers('/docs/intro/')).toBe('not_found')
  })

  it('forgets the routes of a change it refused', async () => {
    let meanwhile = async () => {}
    const { publish, change, forced, route, answers } = await setUp((store) => ({
      ...store,
      write: async (input) => {
        await meanwhile()
        return store.write(input)
      },
    }))
    await publish('docs', 'guides')
    meanwhile = async () => {
      meanwhile = async () => {}
      await publish('docs', 'intro', 'guides')
    }

    const refused = await change(route('guides', '/docs/guides/:slug/'))
    await forced(route('other', '/docs/free/:slug/'))
    await publish('docs', 'extra', 'guides')

    expect(refused.outcome).toBe('invalid')
    expect(await answers('/docs/guides/extra/')).toBe('docs extra')
  })
})
