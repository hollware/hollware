import {
  defineCollection,
  defineConfig,
  getEntry as getEntrySpec,
  resolveConfig,
  type ResolvedSite,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { backUpSite, backupKey, type Backup } from '../../src/backup/run.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import { asReader } from '../../src/ops/readers.ts'
import { resolvePath } from '../../src/ops/resolve.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { fixedClock } from '../db/support.ts'
import { routed, storeOf } from '../support/store.ts'
import {
  agent,
  BINDING,
  contextFor,
  newTenant,
  warmUpComark,
  type ContextOptions,
} from './support.ts'
import { START } from './world.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = z.looseObject({ title: z.string().min(1) })

const docs = defineCollection({
  schema: page,
  routes: { es: '/docs/:contentVersion/:slug/', en: '/en/docs/:contentVersion/:slug/' },
  nesting: { maxDepth: 2 },
})

const notes = defineCollection({
  schema: page,
  routes: { es: '/notas/:slug/', en: '/en/notes/:slug/' },
})

function docsSite(key: string, urlStrategy: 'clean' | 'prefixed'): ResolvedSite {
  const site = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          locales: ['es', 'en'],
          defaultLocale: 'es',
          url: 'https://example.com',
          collections: {
            notes,
            docs,
            'docs@2': docs,
            'docs@3': docs,
            'docs@4': docs,
            'docs@5': docs,
          },
          contentVersions: {
            docs: {
              urlStrategy,
              next: 6,
              aliases: { stable: '2.x', latest: '3.x' },
              versions: {
                docs: { key: '1.x', order: 1, label: { es: 'Uno' }, maintenance: 'deprecated' },
                'docs@2': { key: '2.x', order: 2 },
                'docs@3': { key: '3.x', order: 3, visibility: 'unlisted' },
                'docs@4': { key: '4.x', order: 4, visibility: 'private' },
                'docs@5': { key: '0.x', order: 0, state: 'deleted' },
              },
            },
          },
        },
      },
    }),
  ).sites.get(key)
  if (site === undefined) throw new Error(`resolveConfig lost the site ${key}`)
  return site
}

async function newDocs(label: string, urlStrategy: 'clean' | 'prefixed' = 'clean') {
  const owner = await newTenant(env.DB, label)
  const tenant = { ...owner, site: docsSite(owner.key, urlStrategy) }
  const time = fixedClock(START)
  const store = storeOf(env.DB, time.clock)
  const context = (options: Partial<ContextOptions> = {}) =>
    contextFor(tenant, store, { clock: time.clock, ...options })
  const writer = agent(context())
  const reader = asReader(context({ view: 'published', principal: BINDING }))
  const db = routed(env.DB, owner.key)
  const publish = async (collection: string, slug: string, title = `Página ${slug}`) => {
    const created = await writer.createDraft({
      collection,
      locale: 'es',
      slug,
      markdown: `---\ntitle: ${title}\n---\n\n${title}, en ${collection}.\n`,
    })
    if (created.entry === undefined) throw new Error(`${slug}: ${JSON.stringify(created)}`)
    const published = await writer.publish({
      id: created.entry.id,
      version: created.entry.version,
    })
    if (published.outcome !== 'published') throw new Error(`${slug}: ${published.outcome}`)
    return created.entry.id
  }
  const samePage = async (key: string, ...ids: string[]) => {
    for (const id of ids) {
      await db
        .prepare('UPDATE entries SET page_key = ?1 WHERE id = ?2 AND site_id = ?3')
        .bind(key, id, owner.key)
        .run()
    }
  }
  const resolve = (path: string, as: ReturnType<typeof context> = reader) =>
    resolvePath({ path }, as)
  return { tenant, context, writer, reader, db, publish, samePage, resolve }
}

async function guideInEveryVersion(world: Awaited<ReturnType<typeof newDocs>>) {
  const ids = []
  for (const collection of ['docs', 'docs@2', 'docs@3', 'docs@4']) {
    ids.push(await world.publish(collection, 'guia', 'Guía de mareas'))
  }
  const [one = '', ...rest] = ids
  await world.samePage(one, one, ...rest)
  return ids
}

const ONE = {
  contentVersion: '1.x',
  label: 'Uno',
  path: '/docs/1.x/guia/',
  url: 'https://example.com/docs/1.x/guia/',
}

const TWO = {
  contentVersion: '2.x',
  label: '2.x',
  path: '/docs/guia/',
  url: 'https://example.com/docs/guia/',
}

describe('resolvePath in a collection with versions, under clean URLs', () => {
  it('serves the stable version at its clean path and its prefixed one, both with its canonical path', async () => {
    const world = await newDocs('versions-clean')
    await guideInEveryVersion(world)

    const ok = {
      outcome: 'ok',
      collection: 'docs@2',
      locale: 'es',
      slug: 'guia',
      path: '/docs/guia/',
      alternates: [ONE],
    }
    expect(await world.resolve('/docs/guia/')).toEqual(ok)
    expect(await world.resolve('/docs/2.x/guia/')).toEqual(ok)
    expect(await world.resolve('/docs/1.x/guia/')).toEqual({
      outcome: 'ok',
      collection: 'docs',
      locale: 'es',
      slug: 'guia',
      path: '/docs/1.x/guia/',
      alternates: [TWO],
    })
  })

  it('answers a page that the version lacks as not_found, with the version and where the others have it', async () => {
    const world = await newDocs('versions-missing')
    await world.publish('docs', 'solo-uno')
    await world.publish('docs@3', 'solo-uno')

    expect(await world.resolve('/docs/solo-uno/')).toEqual({
      outcome: 'not_found',
      contentVersion: '2.x',
      alternates: [
        {
          contentVersion: '1.x',
          label: 'Uno',
          path: '/docs/1.x/solo-uno/',
          url: 'https://example.com/docs/1.x/solo-uno/',
        },
      ],
    })
    expect(await world.resolve('/notas/solo-uno/')).toEqual({ outcome: 'not_found' })
  })

  it('serves a private version to a token over MCP, and to no published read', async () => {
    const world = await newDocs('versions-private')
    await guideInEveryVersion(world)

    const toStable = {
      outcome: 'redirect',
      collection: 'docs@2',
      locale: 'es',
      slug: 'guia',
      path: '/docs/guia/',
    }
    expect([
      await world.resolve('/docs/4.x/guia/'),
      await world.resolve('/docs/8.x/guia/'),
    ]).toEqual([toStable, toStable])
    expect(await world.resolve('/docs/4.x/guia/', world.context())).toMatchObject({
      outcome: 'ok',
      collection: 'docs@4',
      path: '/docs/4.x/guia/',
    })
    expect(await world.resolve('/docs/3.x/guia/')).toMatchObject({
      outcome: 'ok',
      collection: 'docs@3',
      alternates: [ONE, TWO],
    })
  })

  it('follows only the redirects of a deleted version, to the collection of the entry they name', async () => {
    const world = await newDocs('versions-deleted')
    const [, two = ''] = await guideInEveryVersion(world)
    await world.publish('docs@5', 'viejo')
    await world.db
      .prepare(
        `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
         VALUES ('rdr_old', ?1, 'docs@5', 'es', 'viejo', 'viejo', ?2, ?3, ?3)`,
      )
      .bind(world.tenant.key, two, START)
      .run()

    expect(await world.resolve('/docs/0.x/viejo/')).toEqual({
      outcome: 'redirect',
      collection: 'docs@2',
      locale: 'es',
      slug: 'guia',
      path: '/docs/guia/',
    })
    expect(await world.resolve('/docs/0.x/otro/')).toEqual({ outcome: 'not_found' })
  })
})

describe('resolvePath under prefixed URLs', () => {
  it('sends the clean path of the stable version to its prefixed one, for now', async () => {
    const world = await newDocs('versions-prefixed', 'prefixed')
    await guideInEveryVersion(world)

    expect(await world.resolve('/docs/guia/')).toEqual({
      outcome: 'redirect',
      collection: 'docs@2',
      locale: 'es',
      slug: 'guia',
      path: '/docs/2.x/guia/',
      permanent: false,
    })
    expect(await world.resolve('/docs/2.x/guia/')).toMatchObject({
      outcome: 'ok',
      path: '/docs/2.x/guia/',
    })
  })
})

describe('get_entry in a collection with versions', () => {
  it('answers the version, its indexing and the page in the other public versions', async () => {
    const world = await newDocs('versions-entry')
    await guideInEveryVersion(world)
    const read = async (contentVersion: string) =>
      getEntrySpec.output.parse(
        await invoke(
          handlers,
          getEntrySpec,
          getEntrySpec.input.parse({
            collection: 'docs',
            contentVersion,
            locale: 'es',
            slug: 'guia',
          }),
          world.reader,
        ),
      )

    const one = await read('1.x')
    const three = await read('latest')

    expect([
      one.entry?.collection,
      one.entry?.contentVersion,
      one.indexing,
      one.alternates,
    ]).toEqual(['docs', '1.x', 'noindex', [TWO]])
    expect([three.entry?.contentVersion, three.indexing, three.alternates]).toEqual([
      '3.x',
      'index',
      [ONE, TWO],
    ])
  })

  it('answers a missing page as not_found, with the versions that have it', async () => {
    const world = await newDocs('versions-entry-missing')
    await world.publish('docs', 'solo-uno')

    const answer = await agent(world.reader).getEntry({
      collection: 'docs@2',
      locale: 'es',
      slug: 'solo-uno',
    })

    expect(answer).toEqual({
      outcome: 'not_found',
      alternates: [
        {
          contentVersion: '1.x',
          label: 'Uno',
          path: '/docs/1.x/solo-uno/',
          url: 'https://example.com/docs/1.x/solo-uno/',
        },
      ],
    })
  })

  it('refuses a private version to a published read', async () => {
    const world = await newDocs('versions-entry-private')
    await guideInEveryVersion(world)

    await expect(
      invoke(
        handlers,
        getEntrySpec,
        getEntrySpec.input.parse({
          collection: 'docs',
          contentVersion: '4.x',
          locale: 'es',
          slug: 'guia',
        }),
        world.reader,
      ),
    ).rejects.toMatchObject({ code: 'unknown_content_version' })
  })
})

describe('search in a site with versions', () => {
  it('searches the collections without versions and the stable version of each family, or the one asked for', async () => {
    const world = await newDocs('versions-search')
    await guideInEveryVersion(world)
    await world.publish('notes', 'mareas', 'Mareas de otoño')
    const found = async (contentVersion?: string) => {
      const answer = await agent(world.reader).search({
        query: 'mareas',
        ...(contentVersion === undefined ? {} : { contentVersion }),
      })
      return answer.results.map((result) => result.entry.collection).sort()
    }

    expect(await found()).toEqual(['docs@2', 'notes'])
    expect(await found('1.x')).toEqual(['docs', 'notes'])
    expect(await found('3.x')).toEqual(['notes'])
    await expect(found('9.x')).rejects.toMatchObject({ code: 'unknown_content_version' })
  })
})

describe('a listing of a version', () => {
  it('pages with its own cursor, and refuses the cursor of another version', async () => {
    const world = await newDocs('versions-cursor')
    for (const slug of ['a', 'b']) {
      await world.publish('docs', slug)
      await world.publish('docs@2', slug)
    }
    const reader = agent(world.reader)

    const first = await reader.listEntries({ collection: 'docs', limit: 1 })
    const cursor = first.nextCursor ?? ''
    const next = await reader.listEntries({ collection: 'docs', limit: 1, cursor })

    expect(next.entries.map((entry) => entry.collection)).toEqual(['docs'])
    await expect(
      reader.listEntries({ collection: 'docs@2', limit: 1, cursor }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('the version a listing answers', () => {
  it('names the version it listed, though it lists nothing, and no version of a collection without them', async () => {
    const world = await newDocs('versions-listed')
    const reader = agent(world.reader)

    const empty = await reader.listEntries({ collection: 'docs@2' })
    const plain = await reader.listEntries({ collection: 'notes' })

    expect(empty).toEqual({ outcome: 'ok', contentVersion: '2.x', entries: [], nextCursor: null })
    expect(plain).toEqual({ outcome: 'ok', entries: [], nextCursor: null })
  })
})

describe('the redirects a site reads', () => {
  it('leave out those of a private version', async () => {
    const world = await newDocs('versions-redirects')
    const [, two = '', , four = ''] = await guideInEveryVersion(world)
    const gone = await world.publish('docs@5', 'guia')
    const note = await world.publish('notes', 'mareas')
    for (const [id, collection, entry, from] of [
      ['rdr_two', 'docs@2', two, 'antes'],
      ['rdr_four', 'docs@4', four, 'antes'],
      ['rdr_private', 'docs@4', two, 'otra'],
      ['rdr_five', 'docs@5', gone, 'antes'],
      ['rdr_note', 'notes', note, 'antes'],
    ]) {
      await world.db
        .prepare(
          `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
           VALUES (?1, ?2, ?3, 'es', ?6, ?6, ?4, ?5, ?5)`,
        )
        .bind(id, world.tenant.key, collection, entry, START, from)
        .run()
    }

    const read = await agent(world.reader).listRedirects({})
    const all = await agent(world.context()).listRedirects({})

    expect(read.redirects.map((redirect) => redirect.collection).sort()).toEqual([
      'docs@2',
      'notes',
    ])
    expect(all.redirects.map((redirect) => redirect.collection).sort()).toEqual([
      'docs@2',
      'docs@4',
      'docs@4',
      'notes',
    ])
  })
})

describe('a redirect a site lists', () => {
  async function redirecting(label: string) {
    const world = await newDocs(label)
    const redirect = (from: string, collection: string, entry: string) =>
      world.db
        .prepare(
          `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
           VALUES (?1, ?2, ?3, 'es', ?1, ?1, ?4, ?5, ?5)`,
        )
        .bind(from, world.tenant.key, collection, entry, START)
        .run()
    return { ...world, redirect }
  }
  const listed = async (context: Parameters<typeof agent>[0]) =>
    (await agent(context).listRedirects({})).redirects
      .map(({ fromPath, toPath, to }) => `${fromPath} ${toPath} ${to}`)
      .toSorted()

  it('is one it follows: neither to a page taken off since, nor of a collection that left', async () => {
    const world = await redirecting('versions-follows')
    const guide = await world.publish('docs@2', 'guia')
    const note = await world.publish('notes', 'mareas')
    const draft = await world.publish('notes', 'vientos')
    await world.redirect('a-nota', 'notes', note)
    await world.redirect('a-docs', 'notes', guide)
    await world.redirect('de-docs', 'docs@2', note)
    const off = await world.writer.unpublish({ id: draft })
    const moved = await world.writer.moveEntry({
      id: draft,
      version: off.entry?.version ?? 0,
      slug: 'secreto',
    })
    const { site } = world.tenant
    const left = {
      ...site,
      collections: new Map([...site.collections].filter(([name]) => name === 'notes')),
      families: new Map(),
    }
    const reader = { ...world.reader, site: left }

    const followed = await Promise.all(
      ['/notas/a-nota/', '/notas/vientos/', '/notas/a-docs/', '/docs/2.x/de-docs/'].map(
        async (path) => (await world.resolve(path, reader)).outcome,
      ),
    )

    expect([off.outcome, moved.outcome]).toEqual(['unpublished', 'moved'])
    expect(followed).toEqual(['redirect', 'not_found', 'not_found', 'not_found'])
    expect(await listed(reader)).toEqual(['/notas/a-nota/ /notas/mareas/ mareas'])
    expect(await listed({ ...world.context(), site: left })).toEqual([
      '/notas/a-docs/ null guia',
      '/notas/a-nota/ /notas/mareas/ mareas',
      '/notas/vientos/ /notas/secreto/ secreto',
      'null /notas/mareas/ mareas',
    ])
  })

  it('leads to the path of its page in the locale of that page, in the backup too', async () => {
    const world = await redirecting('versions-locale')
    const created = await world.writer.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'tides',
      markdown: '---\ntitle: Tides\n---\n\nTides.\n',
    })
    const id = created.entry?.id ?? ''
    await world.writer.publish({ id, version: created.entry?.version ?? 0 })
    await world.redirect('guia', 'docs@5', id)

    await backUpSite(
      world.db,
      env.BACKUPS,
      world.tenant.site,
      new Date('2026-12-14T04:00:00.000Z'),
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const object = await env.BACKUPS.get(
      backupKey(world.tenant.key + '@2026-01-01T00:00:00.000Z', '2026-12-14'),
    )
    const backup: Backup = JSON.parse((await object?.text()) ?? '{}')

    expect(await world.resolve('/docs/0.x/guia/')).toMatchObject({
      outcome: 'redirect',
      path: '/en/notes/tides/',
    })
    expect(await listed(world.reader)).toEqual(['/docs/0.x/guia/ /en/notes/tides/ tides'])
    expect(backup.redirects.map(({ fromPath, toPath }) => [fromPath, toPath])).toEqual([
      ['/docs/0.x/guia/', '/en/notes/tides/'],
    ])
  })
})

describe('a page at the root of a collection with versions', () => {
  it('may not take the key or an alias of a version as its slug', async () => {
    const world = await newDocs('versions-slugs')
    const parent = await world.publish('docs@2', 'base')
    const create = (slug: string, under?: string) =>
      world.writer.createDraft({
        collection: 'docs@2',
        locale: 'es',
        slug,
        markdown: `---\ntitle: ${slug}\n---\n\nTexto.\n`,
        ...(under === undefined ? {} : { parent: under }),
      })

    await expect(create('latest')).rejects.toMatchObject({
      code: 'invalid_input',
      message:
        'The slug "latest" names a version of the collection, so a page at the root cannot take it.',
    })
    await expect(create('stable')).rejects.toMatchObject({ code: 'invalid_input' })
    expect((await create('latest', 'base')).outcome).toBe('saved')
    const found = await world.writer.getEntry({ collection: 'docs@2', locale: 'es', slug: 'base' })
    await expect(
      world.writer.moveEntry({ id: parent, version: found.entry?.version ?? 0, slug: 'stable' }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('the links of a version that is not the default', () => {
  it('lead to the same page in the version read, in the document and the HTML, and stay where it has none', async () => {
    const world = await newDocs('versions-links')
    const two = await world.publish('docs@2', 'guia')
    const one = await world.publish('docs', 'guia-vieja')
    await world.samePage(two, two, one)
    await world.publish('docs@2', 'solo-dos')
    await world.publish('notes', 'mareas')
    const write = async (collection: string, body: string, slug = 'indice') => {
      const markdown = `---\ntitle: Índice\n---\n\n${body}\n`
      const created = await world.writer.createDraft({
        collection,
        locale: 'es',
        slug,
        markdown,
      })
      if (created.entry === undefined) throw new Error(JSON.stringify(created))
      const published = await world.writer.publish({
        id: created.entry.id,
        version: created.entry.version,
      })
      if (published.outcome !== 'published') throw new Error(published.outcome)
      return markdown
    }
    const old = await write(
      'docs',
      '[Guía](/docs/guia/#mareas) [Prefijo](/docs/2.x/guia/?v=1) [Sola](/docs/solo-dos/) [Notas](/notas/mareas/) [Aquí](/docs/1.x/guia-vieja/)',
    )
    await write('docs@2', '[Antes](/docs/1.x/guia-vieja/)')
    await write('docs', '[Aquí](/docs/1.x/guia-vieja/) [Notas](/notas/mareas/)', 'propia')
    const asked: unknown[] = []
    const store = world.reader.store
    const counted = {
      ...world.reader,
      store: {
        ...store,
        linkedPages: (...args: Parameters<typeof store.linkedPages>) => {
          asked.push(args[1])
          return store.linkedPages(...args)
        },
      },
    }
    const read = (contentVersion: string, slug = 'indice', context: OperationContext = counted) =>
      invoke(
        handlers,
        getEntrySpec,
        getEntrySpec.input.parse({
          collection: 'docs',
          contentVersion,
          locale: 'es',
          slug,
          formats: ['markdown', 'document', 'html'],
        }),
        context,
      ).then((answer) => getEntrySpec.output.parse(answer).entry)
    const hrefs = (node: unknown): unknown[] =>
      Array.isArray(node)
        ? [
            ...(node[0] === 'a' ? [Reflect.get(Object(node[1]), 'href')] : []),
            ...node.slice(2).flatMap(hrefs),
          ]
        : []

    const first = await read('1.x')
    const stable = await read('stable')

    expect(first?.document?.nodes.flatMap(hrefs)).toEqual([
      '/docs/1.x/guia-vieja/#mareas',
      '/docs/1.x/guia-vieja/?v=1',
      '/docs/solo-dos/',
      '/notas/mareas/',
      '/docs/1.x/guia-vieja/',
    ])
    expect(first?.html).toContain('<a href="/docs/1.x/guia-vieja/#mareas">Guía</a>')
    expect(first?.markdown).toBe(old)
    expect(stable?.document?.nodes.flatMap(hrefs)).toEqual(['/docs/1.x/guia-vieja/'])
    expect(asked).toHaveLength(1)
    await read('1.x', 'propia')
    expect(asked).toHaveLength(1)

    const { site } = world.reader
    const collections = new Map(
      [...site.collections].map(([name, collection]) => [
        name,
        name === 'docs@2' && collection.edition !== null
          ? { ...collection, edition: { ...collection.edition, visibility: 'private' as const } }
          : collection,
      ]),
    )
    const closed = asReader({ ...counted, site: { ...site, collections } })
    const alone = await read('1.x', 'indice', closed)
    expect(closed.site.collections.has('docs@2')).toBe(false)
    expect(alone?.document?.nodes.flatMap(hrefs).slice(0, 3)).toEqual([
      '/docs/1.x/guia-vieja/#mareas',
      '/docs/1.x/guia-vieja/?v=1',
      '/docs/solo-dos/',
    ])
  })
})

describe('the webhook of a page of a version', () => {
  it('names the family as its collection, and the version', async () => {
    const world = await newDocs('versions-webhook')
    const id = await world.publish('docs@2', 'guia')

    const row = await world.db
      .prepare("SELECT payload FROM outbox WHERE site_id = ?1 AND kind = 'entry.published'")
      .bind(world.tenant.key)
      .first<{ payload: string }>()
    const { entry, path } = JSON.parse(row?.payload ?? '{}')

    expect({ entry, path }).toEqual({
      entry: {
        id,
        collection: 'docs',
        contentVersion: '2.x',
        locale: 'es',
        slug: 'guia',
        translationGroup: null,
      },
      path: '/docs/guia/',
    })
  })
})
