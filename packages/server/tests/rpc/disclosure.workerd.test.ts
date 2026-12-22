import {
  catalogRule,
  defineCollection,
  defineConfig,
  newId,
  parseHollwareEvent,
  resolveConfig,
  type EditionDefinition,
  type ResolvedSite,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { connect } from '../../src/db/d1.ts'
import { subscribersOf } from '../../src/events/deliver.ts'
import type { HollwareRpc } from '../../src/index.ts'
import { requireCollection } from '../../src/ops/collections.ts'
import { eventFor } from '../../src/ops/event.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { asReader } from '../../src/ops/readers.ts'
import { searchScope } from '../../src/ops/versions.ts'
import { createRpc } from '../../src/rpc/index.ts'
import { fixedClock } from '../db/support.ts'
import { agent, contextFor, newTenant, UNTOUCHED, warmUpComark } from '../ops/support.ts'
import { START } from '../ops/world.ts'
import { routed, storeOf } from '../support/store.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

type Stage = 'written' | 'served' | 'unversioned'

const page = z.looseObject({ title: z.string().min(1) })

const routesIn = (locales: readonly string[], rest: string) =>
  Object.fromEntries(locales.map((locale) => [locale, `/${locale}/${rest}/`]))

const VERSIONS = {
  docs: { key: '1.x', order: 1, visibility: 'private' },
  'docs@2': { key: '2.x', order: 2, copiedFrom: '1.x' },
  'docs@3': { key: '3.x', order: 3, maintenance: 'supported' },
  'docs@4': { key: '4.x', order: 4, visibility: 'unlisted' },
  'docs@5': { key: '5.x', order: 5, state: 'deleted' },
  'docs@6': { key: '6.x', order: 6, state: 'deleted', visibility: 'private' },
  'docs@7': { key: '7.x', order: 7, state: 'preparing' },
} satisfies Record<string, EditionDefinition>

const WORDS = new Map([
  ['docs', 'privateword'],
  ['docs@2', 'stableword'],
  ['docs@3', 'supportedword'],
  ['docs@4', 'unlistedword'],
  ['docs@5', 'deletedword'],
  ['docs@6', 'retiredword'],
  ['docs@7', 'preparingword'],
  ['legacy', 'removedword'],
])

const UNSEEN = [
  'privateword',
  'deletedword',
  'retiredword',
  'preparingword',
  'unlistedword',
  'removedword',
  'removedlocale',
  'In French',
]

const FORMER = ['former-private', 'former-retired', 'former-preparing', 'former-unlisted']

const HIDDEN_KEYS = ['1.x', '6.x', '7.x']

const EMBEDDING = `INSERT INTO entry_embeddings (id, site_id, entry_id, revision_id, model,
  chunker_version, pieces, related, created_at, updated_at)
  SELECT ?1, site_id, id, published_rev, 'm', '1', 1, ?4, ?5, ?5 FROM entries
    WHERE site_id = ?2 AND id = ?3`

const MENU_ITEMS = [
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VB',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VC',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VD',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VE',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VF',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VG',
  'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VH',
]

function siteOf(
  key: string,
  stage: Stage,
  stable = stage === 'written' ? '1.x' : '2.x',
  versions: Record<string, EditionDefinition> = VERSIONS,
): ResolvedSite {
  const locales: readonly [string, ...string[]] = stage === 'written' ? ['en', 'fr'] : ['en']
  const author = catalogRule('reference')?.make({ field: 'author', collection: 'docs' }, 'error')
  const see = catalogRule('reference')?.make({ field: 'see', collection: 'docs' }, 'error')
  const docs = defineCollection({
    schema: page.extend({ group: z.string().optional(), see: z.array(z.string()).optional() }),
    ...(stage === 'unversioned' || see === undefined ? {} : { contracts: [see] }),
    routes: routesIn(locales, 'docs/:contentVersion/:slug'),
    translations: { groupBy: 'group' },
    nesting: { maxDepth: 2 },
  })
  const notes = defineCollection({
    schema: page.extend({ author: z.array(z.string()).optional() }),
    routes: routesIn(locales, 'notes/:slug'),
    ...(stage === 'unversioned' || author === undefined ? {} : { contracts: [author] }),
  })
  const legacy = defineCollection({ schema: page, routes: routesIn(locales, 'legacy/:slug') })
  const family =
    stage === 'unversioned'
      ? {}
      : {
          collections: Object.fromEntries(
            Object.keys(VERSIONS).map((name) => [
              name,
              { ...docs, styleGuide: `Write as ${WORDS.get(name) ?? ''}.` },
            ]),
          ),
          contentVersions: {
            docs: {
              next: 8,
              aliases: { stable },
              versions: Object.fromEntries(
                Object.entries(versions).map(([name, version]) => [
                  name,
                  stage === 'written' ? { key: version.key, order: version.order } : version,
                ]),
              ),
            },
          },
        }
  const site = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          defaultLocale: 'en',
          url: 'https://example.com',
          ...family,
          locales,
          collections: {
            notes,
            ...family.collections,
            ...(stage === 'written' ? { legacy } : {}),
          },
        },
      },
    }),
  ).sites.get(key)
  if (site === undefined) throw new Error(`no site ${key}`)
  return site
}

async function newWorld(label: string) {
  const owner = await newTenant(env.DB, label)
  const time = fixedClock(START)
  const written = { ...owner, site: siteOf(owner.key, 'written') }
  const writer = agent(contextFor(written, storeOf(env.DB, time.clock), { clock: time.clock }))
  const db = routed(env.DB, owner.key)
  const publish = async (
    collection: string,
    slug: string,
    frontmatter: Record<string, unknown>,
    locale = 'en',
  ) => {
    const { title } = frontmatter
    const lines = Object.entries(frontmatter).map(
      ([key, value]) => `${key}: ${JSON.stringify(value)}`,
    )
    const created = await writer.createDraft({
      collection,
      locale,
      slug,
      markdown: `---\n${lines.join('\n')}\n---\n\nThe tide of ${String(title)}.\n`,
    })
    if (created.entry === undefined) throw new Error(`${slug}: ${JSON.stringify(created)}`)
    const done = await writer.publish({ id: created.entry.id, version: created.entry.version })
    if (done.outcome !== 'published') throw new Error(`${slug}: ${JSON.stringify(done)}`)
    return { id: created.entry.id, collection, locale }
  }
  const shared = new Map<string, Awaited<ReturnType<typeof publish>>>()
  const own = []
  for (const [collection, word] of WORDS) {
    shared.set(
      collection,
      await publish(collection, 'shared', { title: `Shared ${word}`, group: 'same' }),
    )
    own.push(await publish(collection, `only-${word}`, { title: `Only ${word}`, see: ['shared'] }))
  }
  own.push(await publish('docs', 'guest', { title: 'Guest privateword' }))
  own.push(await publish('notes', 'removedlocale', { title: 'In removedlocale' }, 'fr'))
  const note = await publish('notes', 'note', {
    title: 'A note',
    author: ['shared', 'guest'],
  })
  const french = await publish('docs@2', 'partage', { title: 'In French', group: 'same' }, 'fr')
  const entries = [...shared.values(), ...own, french, note]
  const idOf = (collection: string) => shared.get(collection)?.id ?? ''
  for (const { id } of shared.values()) {
    await db
      .prepare("UPDATE entries SET page_key = 'same' WHERE id = ?1 AND site_id = ?2")
      .bind(id, owner.key)
      .run()
  }
  for (const [collection, slug, to, locale = 'en'] of [
    ['docs', 'former-private', idOf('docs@2')],
    ['docs@4', 'former-unlisted', idOf('docs@4')],
    ['docs@5', 'former-deleted', idOf('docs@2')],
    ['docs@6', 'former-retired', idOf('docs@2')],
    ['docs@7', 'former-preparing', idOf('docs@2')],
    ['notes', 'now-in-private', idOf('docs')],
    ['notes', 'now-in-retired', idOf('docs@6')],
    ['notes', 'now-in-french', french.id],
    ['notes', 'now-in-english', idOf('docs@2'), 'fr'],
  ] as const) {
    await db
      .prepare(
        `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?7, ?4, ?4, ?5, ?6, ?6)`,
      )
      .bind(newId('rdr'), owner.key, collection, slug, to, START, locale)
      .run()
  }
  await db
    .prepare(EMBEDDING)
    .bind(
      newId('emb'),
      owner.key,
      idOf('docs@4'),
      JSON.stringify([{ id: own[3]?.id, score: 0.9 }]),
      START,
    )
    .run()
  await db
    .prepare(EMBEDDING)
    .bind(
      newId('emb'),
      owner.key,
      note.id,
      JSON.stringify(entries.map(({ id }) => ({ id, score: 0.9 }))),
      START,
    )
    .run()
  const matches = entries.map(({ id, collection, locale }) => ({
    id,
    score: 0.9,
    metadata: {
      site: owner.key,
      entry: id,
      collection,
      locale,
      piece: 0,
      excerpt: 'The tide',
    },
  }))
  const linked = ['docs', 'docs@2', 'docs@4', 'docs@6', 'docs@7'].map((name) => ({
    entry: idOf(name),
    collection: 'docs',
    contentVersion: name === 'docs' ? '1.x' : name.replace('docs@', '') + '.x',
  }))
  const main = {
    revision: 1,
    label: { en: 'Main' },
    items: [
      ...linked,
      { entry: idOf('docs'), collection: 'docs' },
      { entry: french.id, collection: 'docs' },
      { entry: idOf('docs@5'), collection: 'docs' },
    ].map((link, index) => ({
      id: MENU_ITEMS[index],
      depth: 0,
      label: {},
      link,
    })),
  }
  const bindings = { DB: env.DB, SITES: env.SITES }
  Reflect.set(bindings, 'AI', { run: async () => ({ data: [[1, 0]] }) })
  Reflect.set(bindings, 'VECTORIZE', { query: async () => ({ matches }) })
  const readerOf = (stage: Stage, stable?: string, versions?: Record<string, EditionDefinition>) =>
    createRpc(
      {
        sites: new Map([
          [
            owner.key,
            {
              ...siteOf(owner.key, stage, stable, versions),
              ...(stage === 'unversioned' ? {} : { menus: { main } }),
            },
          ],
        ]),
        handlers,
        clock: time.clock,
        log: () => {},
      },
      bindings,
    )
  return { key: owner.key, readerOf, idOf, french: french.id }
}

type Calls = {
  [Method in keyof HollwareRpc]: (
    rpc: HollwareRpc,
    site: string,
    contentVersion?: string,
  ) => readonly Promise<unknown>[]
}

const pathsOf = (contentVersion: string) => [
  `/en/docs/${contentVersion}/shared/`,
  ...[...WORDS.values()].map((word) => `/en/docs/${contentVersion}/only-${word}/`),
  ...FORMER.map((slug) => `/en/docs/${contentVersion}/${slug}/`),
]

const CALLS: Calls = {
  getEntry: (rpc, site, contentVersion) => [
    ...['shared', ...[...WORDS.values()].map((word) => `only-${word}`)].map((slug) =>
      rpc.getEntry(site, 'docs', slug, 'en', {
        ...(contentVersion === undefined ? {} : { contentVersion }),
        references: true,
        related: true,
      }),
    ),
    rpc.getEntry(site, 'notes', 'note', 'en', { references: true, related: true }),
  ],
  listEntries: (rpc, site, contentVersion) => [
    rpc.listEntries(site, 'docs', contentVersion === undefined ? {} : { contentVersion }),
    rpc.listEntries(site, 'notes'),
    rpc.listEntries(site, 'legacy'),
  ],
  getNavigation: (rpc, site, contentVersion) => [
    rpc.getNavigation(site, 'docs', contentVersion === undefined ? {} : { contentVersion }),
  ],
  resolvePath: (rpc, site, contentVersion) => [
    ...pathsOf(contentVersion ?? '2.x').map((path) => rpc.resolvePath(site, path)),
    rpc.resolvePath(site, '/en/docs/shared/'),
    rpc.resolvePath(site, '/en/notes/now-in-private/'),
    rpc.resolvePath(site, '/en/notes/now-in-retired/'),
    rpc.resolvePath(site, '/en/legacy/shared/'),
  ],
  getMenu: (rpc, site, contentVersion) => [
    rpc.getMenu(site, 'main', contentVersion === undefined ? {} : { contentVersion }),
  ],
  getTranslations: (rpc, site, contentVersion) => [
    rpc.getTranslations(
      site,
      'docs',
      'same',
      contentVersion === undefined ? {} : { contentVersion },
    ),
  ],
  describeSite: (rpc, site) => [rpc.describeSite(site)],
  listRedirects: (rpc, site, contentVersion) => [
    rpc.listRedirects(site),
    ...(contentVersion === undefined
      ? []
      : [rpc.listRedirects(site, { collection: 'docs', contentVersion })]),
  ],
  search: (rpc, site, contentVersion) =>
    (['fulltext', 'semantic', 'hybrid'] as const).map((mode) =>
      rpc.search(site, 'tide', {
        mode,
        limit: 50,
        passages: true,
        ...(contentVersion === undefined ? {} : { contentVersion }),
      }),
    ),
}

const REFUSED = ['unknown_collection', 'unknown_content_version', 'not_found']

async function eachOf(calls: readonly Promise<unknown>[]): Promise<string[]> {
  const settled = await Promise.allSettled(calls)
  return settled.map((one) => {
    if (one.status === 'fulfilled') return JSON.stringify(one.value)
    const { code, message, fix } = one.reason
    if (!REFUSED.includes(code)) throw one.reason
    return JSON.stringify({ refused: code, message, fix })
  })
}

const answersOf = async (calls: readonly Promise<unknown>[]) => `[${(await eachOf(calls)).join()}]`

const GONE = '"outcome":"not_found"'

const gone = (count: number) => Array.from({ length: count }, () => GONE)

const SEEN: Readonly<Record<string, readonly string[]>> = {
  getEntry: [
    '"title":"Shared stableword"',
    GONE,
    'Only stableword',
    ...gone(6),
    '"title":"A note"',
  ],
  listEntries: ['Shared stableword', 'A note', '"refused":"unknown_collection"'],
  getNavigation: ['Shared stableword'],
  resolvePath: [
    '"path":"/en/docs/shared/"',
    GONE,
    '"path":"/en/docs/only-stableword/"',
    ...gone(6 + FORMER.length),
    '"outcome":"ok"',
    ...gone(3),
  ],
  getMenu: ['Shared stableword'],
  getTranslations: ['Shared stableword'],
  describeSite: ['Write as stableword.'],
  listRedirects: ['former-deleted'],
  search: ['Shared stableword', 'Shared stableword', 'Shared stableword'],
}

const METHODS = Object.entries(CALLS)

describe('what a reader of the site is told', () => {
  it('names nothing of a version, a collection or a locale that readers cannot read, in any method', async () => {
    const world = await newWorld('disclosure')
    const rpc = world.readerOf('served')

    const told: Record<string, string[]> = {}
    for (const [method, call] of METHODS) {
      const calls = call(rpc, world.key)
      const each = await eachOf(calls)
      const expected = SEEN[method] ?? []
      expect([method, each]).toEqual([
        method,
        expected.map((word) => expect.stringContaining(word)),
      ])
      const answers = each.join()
      told[method] = [
        ...UNSEEN,
        ...FORMER,
        'now-in',
        ...HIDDEN_KEYS.map((key) => `"${key}"`),
        'docs@',
        ...['docs', 'docs@5', 'docs@6', 'docs@7'].map(world.idOf),
        world.french,
      ].filter((word) => answers.includes(word))
    }

    expect(told).toEqual(Object.fromEntries(METHODS.map(([method]) => [method, []])))
  })

  it.each(HIDDEN_KEYS)('answers the hidden version %s as one that never was', async (key) => {
    const world = await newWorld('disclosure-key')
    const rpc = world.readerOf('served')

    for (const [method, call] of METHODS) {
      const asked = await answersOf(call(rpc, world.key, key))
      const unknown = await answersOf(call(rpc, world.key, '8.x'))
      expect([method, asked.replaceAll(key, '8.x')]).toEqual([method, unknown])
    }
  })

  it('finds nothing of the versions once the site declares none', async () => {
    const world = await newWorld('disclosure-unversioned')

    for (const search of CALLS.search(world.readerOf('unversioned'), world.key)) {
      const answers = await answersOf([search])
      expect(answers).toContain('A note')
      expect([...WORDS.values(), 'removedlocale'].filter((word) => answers.includes(word))).toEqual(
        [],
      )
    }
  })

  it('resolves a reference to the default version of the collection it names', async () => {
    const world = await newWorld('disclosure-reference')

    const { references } = await world
      .readerOf('served')
      .getEntry(world.key, 'notes', 'note', 'en', { references: true })

    expect(
      references?.['author']?.map(({ id, contentVersion, path }) => [id, contentVersion, path]),
    ).toEqual([[world.idOf('docs@2'), '2.x', '/en/docs/shared/']])
  })

  it('keeps among the related entries of a page those readers find', async () => {
    const world = await newWorld('disclosure-related')

    const { related } = await world
      .readerOf('served')
      .getEntry(world.key, 'notes', 'note', 'en', { related: true })

    expect(related?.map(({ contentVersion, slug }) => [contentVersion, slug])).toEqual([
      ['2.x', 'shared'],
      ['3.x', 'shared'],
      ['2.x', 'only-stableword'],
      ['3.x', 'only-supportedword'],
      [undefined, 'note'],
    ])
  })

  it('still sends the old paths of a deleted version that readers knew', async () => {
    const world = await newWorld('disclosure-deleted')
    const rpc = world.readerOf('served')

    const { redirects, nextCursor } = await rpc.listRedirects(world.key, { limit: 1 })

    expect(redirects.map(({ from, fromPath }) => [from, fromPath])).toEqual([
      ['former-deleted', '/en/docs/5.x/former-deleted/'],
    ])
    expect(nextCursor).toBeNull()
    expect(await rpc.resolvePath(world.key, '/en/docs/5.x/former-deleted/')).toMatchObject({
      outcome: 'redirect',
      path: '/en/docs/shared/',
    })
  })

  it('gives an unlisted version to who names it, and to nobody else', async () => {
    const world = await newWorld('disclosure-unlisted')
    const rpc = world.readerOf('served')
    const aimed = world.readerOf('served', '4.x')
    const gone = world.readerOf('served', '2.x', {
      ...VERSIONS,
      'docs@5': { key: '5.x', order: 5, state: 'deleted', visibility: 'unlisted' },
    })
    const listed = async (...asked: Parameters<HollwareRpc['listRedirects']>) =>
      (await rpc.listRedirects(...asked)).redirects.map(({ from }) => from)
    const note = async (reader: HollwareRpc) =>
      (await reader.getEntry(world.key, 'notes', 'note', 'en', { references: true })).references

    expect([
      await listed(world.key),
      await listed(world.key, { collection: 'docs', contentVersion: '4.x' }),
    ]).toEqual([['former-deleted'], ['former-unlisted']])
    expect(await rpc.resolvePath(world.key, '/en/docs/4.x/former-unlisted/')).toMatchObject({
      outcome: 'redirect',
      path: '/en/docs/4.x/shared/',
    })
    expect(await note(aimed)).toEqual({ author: [] })
    const implicit = await eachOf([
      aimed.getEntry(world.key, 'docs', 'shared', 'en'),
      aimed.listEntries(world.key, 'docs'),
      aimed.listRedirects(world.key, { collection: 'docs' }),
      aimed.search(world.key, 'tide', { collection: 'docs' }),
      aimed.getNavigation(world.key, 'docs'),
    ])
    expect(implicit).toEqual(
      implicit.map(() => expect.stringContaining('"refused":"unknown_content_version"')),
    )
    const titles = async (...asked: Parameters<HollwareRpc['getMenu']>) =>
      JSON.stringify(await aimed.getMenu(...asked))
    expect(await titles(world.key, 'main')).not.toContain('Shared unlistedword')
    const pinnedTo = async (contentVersion?: string) => {
      const menu = await aimed.getMenu(
        world.key,
        'main',
        contentVersion === undefined ? {} : { contentVersion },
      )
      return 'items' in menu
        ? (menu.items.find(({ id }) => id === MENU_ITEMS[2])?.href ?? null)
        : null
    }
    expect([await pinnedTo(), await pinnedTo('4.x')]).toEqual([null, '/en/docs/shared/'])
    const version = { contentVersion: '4.x' }
    const { related } = await rpc.getEntry(world.key, 'docs', 'shared', 'en', {
      ...version,
      related: true,
    })
    const { references } = await rpc.getEntry(world.key, 'docs', 'only-unlistedword', 'en', {
      ...version,
      references: true,
    })
    const { entries } = await rpc.getTranslations(world.key, 'docs', 'same', version)
    expect([
      related?.map(({ slug }) => slug),
      references?.['see']?.map(({ id }) => id),
      entries?.map(({ id }) => id),
    ]).toEqual([['only-unlistedword'], [world.idOf('docs@4')], [world.idOf('docs@4')]])
    expect((await gone.listRedirects(world.key)).redirects).toEqual([])
    expect(await gone.resolvePath(world.key, '/en/docs/5.x/former-deleted/')).toMatchObject({
      outcome: 'redirect',
      path: '/en/docs/shared/',
    })
  })

  it('suggests to who asks for what it lacks only what it lists', async () => {
    const world = await newWorld('disclosure-suggested')
    const fixes = async (rpc: HollwareRpc) =>
      (
        await Promise.allSettled([
          rpc.listEntries(world.key, 'docs', { contentVersion: '8.x' }),
          rpc.listEntries(world.key, 'nothing'),
        ])
      ).map((one) => (one.status === 'rejected' ? one.reason.fix : one.value))
    const { docs, 'docs@4': unlisted } = VERSIONS

    expect(await fixes(world.readerOf('served'))).toEqual([
      'Pass one of its versions: "2.x", "3.x". describe_site lists them.',
      'Use one of its collections: notes, docs. describe_site lists them with their schemas.',
    ])
    expect(
      (
        await fixes(
          world.readerOf('served', '4.x', {
            ...VERSIONS,
            docs,
            'docs@2': { ...VERSIONS['docs@2'], visibility: 'private' },
            'docs@3': { ...VERSIONS['docs@3'], visibility: 'unlisted' },
            'docs@4': unlisted,
          }),
        )
      )[1],
    ).toBe('Use one of its collections: notes. describe_site lists them with their schemas.')
    const secret = { order: 1, visibility: 'private' } as const
    const inPrivate = Object.fromEntries(
      Object.keys(VERSIONS).map((name, at) => [
        name,
        { ...secret, key: `${at + 1}.x`, order: at + 1 },
      ]),
    )
    const closed = world.readerOf('served', '1.x', inPrivate)
    const refusals = async (collection: string) =>
      (
        await answersOf([
          closed.listEntries(world.key, collection),
          closed.listEntries(world.key, collection, { contentVersion: '1.x' }),
          closed.getNavigation(world.key, collection),
        ])
      ).replaceAll(collection, 'that')
    expect(await refusals('docs')).toBe(await refusals('none'))
    expect(() =>
      requireCollection(siteOf(world.key, 'served', '1.x', inPrivate), 'nothing'),
    ).toThrow(expect.objectContaining({ fix: expect.stringContaining('notes, docs.') }))
  })

  it('describes the newest version of those listed when the default one is private, and leaves out references to it', async () => {
    const world = await newWorld('disclosure-default')

    const rpc = world.readerOf('served', '1.x')
    const { site } = await rpc.describeSite(world.key)
    const { references } = await rpc.getEntry(world.key, 'notes', 'note', 'en', {
      references: true,
    })

    const docs = site.collections.find(({ name }) => name === 'docs')
    expect([docs?.styleGuide, docs?.contentVersions?.aliases]).toEqual([
      'Write as supportedword.',
      {},
    ])
    expect(references).toEqual({ author: [] })
    const unlisted = world.readerOf('served', '1.x', {
      ...VERSIONS,
      'docs@2': { key: '2.x', order: 2, visibility: 'private' },
      'docs@3': { key: '3.x', order: 3, visibility: 'unlisted' },
    })
    const described = await unlisted.describeSite(world.key)
    expect(described.site.collections.map(({ name }) => name)).toEqual(['notes'])
  })

  it('searches the default version of a collection whose version of that key is hidden', () => {
    const docs = defineCollection({
      schema: page,
      routes: routesIn(['en'], 'docs/:contentVersion/:slug'),
    })
    const guides = defineCollection({
      schema: page,
      routes: routesIn(['en'], 'guides/:contentVersion/:slug'),
    })
    const versions = (visibility: 'public' | 'private', name: string) => ({
      next: 3,
      aliases: { stable: '1.x' },
      versions: {
        [name]: { key: '1.x', order: 1 },
        [`${name}@2`]: { key: '2.x', order: 2, visibility },
      },
    })
    const site = resolveConfig(
      defineConfig({
        sites: {
          one: {
            locales: ['en'],
            defaultLocale: 'en',
            collections: { docs, 'docs@2': docs, guides, 'guides@2': guides },
            contentVersions: {
              docs: versions('public', 'docs'),
              guides: versions('private', 'guides'),
            },
          },
        },
      }),
    ).sites.get('one')
    if (site === undefined) throw new Error('no site')

    const context = contextFor(
      { key: 'one', site, userId: newId('usr'), tokenId: newId('tok') },
      UNTOUCHED,
      { view: 'published', clock: fixedClock(START).clock },
    )
    expect(searchScope(asReader(context), '2.x')).toEqual(['docs@2', 'guides'])
  })

  it('announces to IndexNow the pages of public versions only, in the locales of the site', async () => {
    const key = 'disclosure-indexnow'
    const written = siteOf(key, 'written')
    const announcedBy = async (
      site: ResolvedSite,
      names: readonly string[],
      locale: string,
      at = written,
      kind: 'entry.published' | 'entry.unpublished' = 'entry.published',
      older = false,
    ) => {
      const sent: string[] = []
      const indexNow = subscribersOf({
        db: connect(env.DB),
        people: connect(env.DB),
        site: { ...site, events: { webhooks: [], indexNow: { key: 'a1b2c3d4e5f60718' } } },
        clock: fixedClock(START).clock,
        fetch: async (request) => {
          sent.push(await request.text())
          return new Response(null, { status: 200 })
        },
        secret: () => undefined,
      }).find(({ name }) => name === 'indexnow')
      for (const name of names) {
        const collection = at.collections.get(name)
        if (collection === undefined) throw new Error(name)
        const { payload } = eventFor({
          kind,
          site: at,
          collection,
          entry: {
            id: newId('ent'),
            collection: name,
            locale,
            slug: name,
            translationGroup: null,
            publishedGroup: null,
          },
          slugPath: name,
          at: START,
        })
        const event = parseHollwareEvent(payload)
        if (event === null) throw new Error(payload)
        if (older) Reflect.deleteProperty(event, 'listed')
        if (indexNow?.wants?.(event) === true) await indexNow.send(event, payload, async () => {})
      }
      return sent.flatMap(
        (body) => z.object({ urlList: z.array(z.string()) }).parse(JSON.parse(body)).urlList,
      )
    }
    const all = ['notes', ...WORDS.keys()]
    const served = siteOf(key, 'served')
    const docs = served.collections.get('docs@2')
    if (docs === undefined) throw new Error('no docs')
    const plain = siteOf(key, 'unversioned')
    const unversioned = { ...plain, collections: new Map([...plain.collections, ['docs', docs]]) }

    expect(await announcedBy(served, all, 'en')).toEqual([
      'https://example.com/en/notes/notes/',
      'https://example.com/en/docs/2.x/docs@2/',
      'https://example.com/en/docs/3.x/docs@3/',
      'https://example.com/en/docs/5.x/docs@5/',
    ])
    expect(await announcedBy(served, all, 'fr')).toEqual([])
    expect(await announcedBy(served, ['docs@2'], 'en', served, 'entry.published', true)).toEqual([])
    const { docs: first, 'docs@7': made } = VERSIONS
    const opened = siteOf(key, 'served', '2.x', {
      ...VERSIONS,
      docs: { ...first, visibility: 'public' },
      'docs@7': { ...made, state: 'ready' },
    })
    expect(await announcedBy(opened, ['docs', 'docs@2', 'docs@7'], 'en', served)).toEqual([
      'https://example.com/en/docs/docs@2/',
    ])
    const behind = siteOf(key, 'served', '2.x', {
      ...VERSIONS,
      docs: { ...first, visibility: 'public' },
      'docs@2': { key: '2.x', order: 2, visibility: 'unlisted' },
    })
    const clean = siteOf(key, 'served', '1.x', {
      ...VERSIONS,
      docs: { ...first, visibility: 'public' },
    })
    expect(await announcedBy(clean, ['docs'], 'en', clean)).toEqual([
      'https://example.com/en/docs/docs/',
    ])
    expect(await announcedBy(behind, ['docs'], 'en', clean)).toEqual([])
    const listed = siteOf(key, 'served', '2.x', {
      ...VERSIONS,
      'docs@4': { key: '4.x', order: 4 },
    })
    expect([
      await announcedBy(listed, ['docs@2', 'docs@4'], 'en', served, 'entry.unpublished'),
      await announcedBy(listed, ['docs@4'], 'en', listed, 'entry.unpublished'),
      await announcedBy(served, ['docs@4'], 'en', listed, 'entry.unpublished'),
    ]).toEqual([
      ['https://example.com/en/docs/docs@2/'],
      ['https://example.com/en/docs/4.x/docs@4/'],
      [],
    ])
    const before = siteOf(key, 'served')
    const single = before.collections.get('docs')
    if (single === undefined) throw new Error('no docs')
    const plainDocs = {
      ...before,
      families: new Map(),
      collections: new Map([['docs', { ...single, edition: null }]]),
    }
    expect([
      await announcedBy(opened, ['docs'], 'en', plainDocs),
      await announcedBy(served, ['docs'], 'en', plainDocs),
    ]).toEqual([['https://example.com/en/docs/1.x/docs/'], []])
    expect(await announcedBy(unversioned, all, 'en')).toEqual([
      'https://example.com/en/notes/notes/',
    ])
  })
})
