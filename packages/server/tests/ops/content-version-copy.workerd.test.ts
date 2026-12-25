import {
  createChangeset,
  FORMER_PERSON,
  newId,
  createDraft,
  deleteEntry,
  getEntry,
  HollwareError,
  moveEntry,
  OPERATIONS,
  publish,
  type Scope,
  search,
  siteDefinitionData,
  updateDraft,
} from '@hollware/core'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import type { D1Like } from '../../src/db/d1.ts'
import { structureOf } from '../../src/http/operation-context.ts'
import { anonymizePerson } from '../../src/identity/anonymize.ts'
import { removeMember } from '../../src/identity/people.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { jobStep } from '../../src/site/jobs.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql, storeOf } from '../support/store.ts'

const handlers = allHandlers()

const NOW = new Date('2026-12-14T12:00:00.000Z')

const CREATE = OPERATIONS.find((operation) => operation.name === 'create_content_version')

const DEFINITION = siteDefinitionData.parse({
  locales: ['en', 'es'],
  defaultLocale: 'en',
  collections: {
    blog: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
    },
    docs: {
      schema: {
        type: 'object',
        properties: { title: { type: 'string' }, group: { type: 'string' } },
      },
      routes: { en: '/docs/:slug/', es: '/es/docs/:slug/' },
      translationGroupField: 'group',
      nesting: { maxDepth: 3 },
    },
  },
})

async function setUp(options: { readonly wakes?: boolean; readonly held?: number[] } = {}) {
  const key = `copy-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const context = (
    scopes: readonly Scope[] = ['schema:admin', 'content:read', 'content:write', 'content:publish'],
  ): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal: {
        kind: 'token',
        userId: seeded.userId,
        tokenId: seeded.tokenId,
        site: key,
        scopes: [...scopes],
      },
      view: 'head',
      store: storeOf(env.DB, { now: () => NOW }),
      clock: { now: () => NOW },
      client: { name: 'test-agent' },
      requestId: 'req',
      receipts: true,
      structure: {
        store: createStructureStore(
          env.DB,
          () => NOW,
          (site) => siteDb(env, site),
        ),
        changed: () => registry.refresh(env.DB, { force: true }),
        ...(options.wakes === true
          ? { wake: (site: string) => env.SITES.get(env.SITES.idFromName(site)).wake(site) }
          : {}),
        ...(options.held === undefined
          ? {}
          : {
              wake: (site: string) =>
                runInDurableObject(
                  env.SITES.get(env.SITES.idFromName(site)),
                  async (store: SiteStore, state) => {
                    await store.wake(site)
                    const armed = await state.storage.getAlarm()
                    await state.storage.deleteAlarm()
                    if (armed !== null) options.held?.push(armed)
                  },
                ),
            }),
      },
    }
  }
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const stub = env.SITES.get(env.SITES.idFromName(key))
  const sql = siteSql(key)
  const step = async (at = NOW) =>
    (await runInDurableObject(stub, (_: SiteStore, state) =>
      jobStep(state.storage, env.DB, at),
    )) !== null
  const rows = async (query: string, ...params: unknown[]) =>
    (
      await sql
        .prepare(query)
        .bind(...params)
        .all()
    ).results
  return { key, context, stub, step, rows, registry }
}

type World = Awaited<ReturnType<typeof setUp>>

async function draft(world: World, slug: string, markdown: string, more: object = {}) {
  const answer = await handlers.create_draft(
    createDraft.input.parse({ collection: 'docs', locale: 'en', slug, markdown, ...more }),
    world.context(),
  )
  if (answer.entry === undefined) throw new Error(`not saved: ${JSON.stringify(answer)}`)
  return answer.entry
}

async function published(world: World, slug: string, markdown: string, more: object = {}) {
  const entry = await draft(world, slug, markdown, more)
  const answer = await handlers.publish(
    publish.input.parse({ id: entry.id, version: entry.version }),
    world.context(),
  )
  if (answer.outcome !== 'published') throw new Error(`not published: ${JSON.stringify(answer)}`)
  return entry
}

const page = (title: string, group?: string) =>
  `---\ntitle: ${title}\n${group === undefined ? '' : `group: ${group}\n`}---\n\n## One\n\nThe first part of ${title}.\n\n## Two\n\nThe second part.\n`

async function library(world: World) {
  const guide = await published(world, 'guide', page('Guide', 'guide'))
  await published(world, 'install', page('Install'), { parent: 'guide' })
  await published(world, 'guia', page('Guía', 'guide'), { locale: 'es' })
  const moving = await published(world, 'moved', page('Moved'))
  const read = await handlers.get_entry(
    getEntry.input.parse({ collection: 'docs', locale: 'en', slug: 'moved' }),
    world.context(),
  )
  await handlers.move_entry(
    moveEntry.input.parse({
      id: moving.id,
      version: Number(read.entry?.version),
      slug: 'moved-here',
    }),
    world.context(),
  )
  await draft(world, 'draft-only', page('Draft only'))
  const trashed = await draft(world, 'trashed', page('Trashed'))
  await handlers.delete_entry(
    deleteEntry.input.parse({ id: trashed.id, version: trashed.version }),
    world.context(),
  )
  const changeset = await handlers.create_changeset(
    createChangeset.input.parse({ title: 'Later' }),
    world.context(),
  )
  await draft(world, 'proposed', page('Proposed'), { changeset: changeset.changeset?.id })
  return { guide }
}

async function copy(
  world: World,
  mode: 'published' | 'drafts' | 'empty',
  key = '2.x',
  from = '1.x',
  collection = 'docs',
) {
  if (CREATE === undefined) throw new Error('no create_content_version')
  const answer: unknown = await invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection, key, from, mode }),
    world.context(),
  )
  return CREATE.output.parse(answer)
}

async function untilDone(world: World, at = NOW) {
  let steps = 0
  while (await world.step(at)) {
    steps += 1
    if (steps > 100) throw new Error('the copy never ended')
  }
  return steps + 1
}

async function refusal(answer: Promise<unknown>) {
  try {
    return { answered: await answer }
  } catch (error) {
    if (!(error instanceof HollwareError)) throw error
    return { code: error.code }
  }
}

const SHAPE = `SELECT e.locale, e.slug, e.slug_path AS path, e.status, e.page_key AS pageKey,
    e.translation_group AS grp, e.published_translation_group AS publishedGroup,
    p.slug AS parent, e.published_sort_key AS sortKey,
    (SELECT source_locale || ' ' || source_revision_id FROM revisions
      WHERE id = e.head_rev) AS translatedFrom,
    (SELECT group_concat(section_id, ',') FROM (SELECT section_id FROM revision_sections
      WHERE revision_id = e.head_rev ORDER BY position)) AS sections
  FROM entries e LEFT JOIN entries p ON p.id = e.parent_id
  WHERE e.site_id = ?1 AND e.collection = ?2 ORDER BY e.locale, e.slug`

it('copies what a version publishes, published, with its pageKey, sections, parents, translations and redirects', async () => {
  const world = await setUp()
  await library(world)
  const source = await world.rows(SHAPE, world.key, 'docs')

  const answer = await copy(world, 'published')
  const steps = await untilDone(world)

  const copied = await world.rows(SHAPE, world.key, 'docs@2')
  const kept = (slugs: readonly string[]) =>
    source.filter((row) => slugs.includes(String(row['slug'])))
  expect(answer).toMatchObject({ outcome: 'preparing', version: 3 })
  expect(steps).toBe(4)
  expect(copied).toEqual(kept(['guia', 'guide', 'install', 'moved-here']))
  expect(copied.map((row) => row['translatedFrom'])).toEqual([
    null,
    null,
    null,
    expect.stringMatching(/^en rev_/),
  ])
  expect(copied.map((row) => [row['slug'], row['parent'], row['status']])).toEqual([
    ['guide', null, 'published'],
    ['install', 'guide', 'published'],
    ['moved-here', null, 'published'],
    ['guia', null, 'published'],
  ])
  expect(
    await world.rows(
      `SELECT d.from_slug AS fromSlug, e.slug AS slug, e.collection AS collection
        FROM redirects d JOIN entries e ON e.id = d.entry_id WHERE d.site_id = ?1 ORDER BY d.collection`,
      world.key,
    ),
  ).toEqual([
    { fromSlug: 'moved', slug: 'moved-here', collection: 'docs' },
    { fromSlug: 'moved', slug: 'moved-here', collection: 'docs@2' },
  ])
  expect(
    await world.rows(
      `SELECT count(*) AS publications, count(DISTINCT p.operation_id) AS operations
        FROM publications p JOIN entries e ON e.id = p.entry_id
        WHERE e.collection = 'docs@2' AND p.action = 'publish' AND p.revision_id = e.published_rev`,
    ),
  ).toEqual([{ publications: 4, operations: 1 }])
  expect(
    await world.rows(
      `SELECT count(*) AS journal FROM production_changes c JOIN entries e ON e.id = c.entry_id
        WHERE e.collection = 'docs@2' AND json_extract(c.after, '$.status') = 'published'
          AND c.operation_id IS NOT NULL`,
    ),
  ).toEqual([{ journal: 4 }])
})

it('copies each page in the group it publishes, whatever its draft says', async () => {
  const world = await setUp()
  const one = await published(world, 'one', page('One', 'a'))
  await published(world, 'two', page('Two', 'b'))
  const regroup = async (id: string, group: string) =>
    handlers.update_draft(
      updateDraft.input.parse({ id, version: 2, markdown: page('Again', group) }),
      world.context(),
    )
  await regroup(one.id, 'h')
  const copied = async () =>
    (await world.rows(SHAPE, world.key, 'docs@2')).map((row) => [
      row['slug'],
      row['grp'],
      row['publishedGroup'],
    ])

  await copy(world, 'published')
  await untilDone(world)
  const apart = await copied()
  expect(apart).toEqual([
    ['one', 'a', 'a'],
    ['two', 'b', 'b'],
  ])
  await copy(world, 'drafts', '3.x')
  await untilDone(world)
  const drafts = (await world.rows(SHAPE, world.key, 'docs@3')).map((row) => row['grp'])

  expect(drafts).toEqual(['h', 'b'])
})

it('leaves one page alone in a group that two shared, and the other in none', async () => {
  const world = await setUp()
  await published(world, 'one', page('One', 'g'))
  const two = await published(world, 'two', page('Two', 'other'))
  await world.rows("UPDATE revisions SET translation_group = 'g' WHERE entry_id = ?1", two.id)
  await world.rows(
    "UPDATE entries SET published_translation_group = 'g', translation_group = NULL WHERE site_id = ?1",
    world.key,
  )

  await copy(world, 'published')
  await untilDone(world)

  const rows = await world.rows(SHAPE, world.key, 'docs@2')
  expect(new Set(rows.map((row) => [row['grp'], row['publishedGroup']].join()))).toEqual(
    new Set(['g,g', ',']),
  )
})

it.each([
  { mode: 'published', first: ['g', 'h'], last: ['j', 'g'] },
  { mode: 'drafts', first: ['a', 'g'], last: ['b', 'j'] },
] as const)(
  'ends a copy of $mode though two pages of different batches trade a group while it runs',
  async ({ mode, first, last }) => {
    const world = await setUp()
    const save = async (id: string, version: number, group: string) => {
      const answer = await handlers.update_draft(
        updateDraft.input.parse({ id, version, markdown: page('Again', group) }),
        world.context(),
      )
      if (answer.outcome !== 'saved') throw new Error(JSON.stringify(answer))
    }
    const pages: { id: string }[] = []
    for (let at = 0; at <= 50; at += 1) {
      const group = at === 0 ? first[0] : at === 50 ? last[0] : undefined
      pages.push(await published(world, `p${100 + at}`, page(`P${at}`, group)))
    }
    const [one, end] = [pages[0]?.id ?? '', pages[50]?.id ?? '']
    await save(one, 2, first[1])
    await save(end, 2, last[1])
    const copied = async () => (await world.rows(SHAPE, world.key, 'docs@2')).length

    await copy(world, mode)
    while ((await copied()) === 0) await world.step()
    const halfway = await copied()
    if (mode === 'drafts') {
      await save(one, 3, 'away')
      await save(end, 3, 'g')
    } else {
      const answer = await handlers.publish(
        publish.input.parse({ id: one, version: 3, group: [{ id: end, version: 3 }] }),
        world.context(),
      )
      if (answer.outcome !== 'published') throw new Error(JSON.stringify(answer))
    }
    await untilDone(world)

    const rows = await world.rows(
      `SELECT e.translation_group AS draft, e.published_translation_group AS live, r.translation_group AS saved
        FROM entries e JOIN revisions r ON r.id = e.head_rev
        WHERE e.site_id = ?1 AND e.collection = 'docs@2' ORDER BY e.slug`,
      world.key,
    )
    const live = mode === 'published' ? 'g' : null
    expect([halfway, rows.length, rows[0], rows[50]]).toEqual([
      50,
      51,
      { draft: 'g', live, saved: 'g' },
      { draft: null, live: null, saved: null },
    ])
  },
)

it('puts no page of a later batch in a group that another of its locale already has', async () => {
  const world = await setUp()
  for (let at = 0; at < 50; at += 1) {
    await published(world, `p${100 + at}`, page(`P${at}`, `g${at}`))
  }
  const last = await published(world, 'p150', page('Last', 'a'))
  await published(world, 'primera', page('Primera', 'g0'), { locale: 'es' })
  await world.rows("UPDATE revisions SET translation_group = 'g0' WHERE entry_id = ?1", last.id)

  await copy(world, 'published')
  await untilDone(world)

  const rows = await world.rows(
    `SELECT e.translation_group AS draft, e.published_translation_group AS live, r.translation_group AS saved
      FROM entries e JOIN revisions r ON r.id = e.head_rev
      WHERE e.site_id = ?1 AND e.collection = 'docs@2' ORDER BY e.locale, e.slug`,
    world.key,
  )
  expect([rows.length, rows[0], rows[50], rows[51]]).toEqual([
    52,
    { draft: 'g0', live: 'g0', saved: 'g0' },
    { draft: null, live: null, saved: null },
    { draft: 'g0', live: 'g0', saved: 'g0' },
  ])
})

it('reads a batch of pages once, however many pages the version has', async () => {
  const world = await setUp()
  for (let at = 0; at < 100; at += 1) await published(world, `p${100 + at}`, page(`P${at}`))
  await copy(world, 'published')
  let read = 0

  for (let more = true; more;) {
    more = await runInDurableObject(world.stub, async (_: SiteStore, { storage }) => {
      const sql = new Proxy(storage.sql, {
        get: (target, key) =>
          key === 'exec'
            ? (query: string, ...params: unknown[]) => {
                const cursor = target.exec(query, ...params)
                if (query.includes('INSERT INTO entries')) read += cursor.rowsRead
                return cursor
              }
            : Reflect.get(target, key, target),
      })
      const counted = new Proxy(storage, {
        get: (target, key) => {
          if (key === 'sql') return sql
          const value: unknown = Reflect.get(target, key, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      return (await jobStep(counted, env.DB, NOW)) !== null
    })
  }

  expect(await world.rows(SHAPE, world.key, 'docs@2')).toHaveLength(100)
  expect(read).toBeLessThan(2_000)
})

it('puts a copied draft in the group it names, which its own page had lost', async () => {
  const world = await setUp()
  const one = await published(world, 'one', page('One', 'g'))
  await world.rows('UPDATE entries SET translation_group = NULL WHERE id = ?1', one.id)

  await copy(world, 'drafts')
  await untilDone(world)

  const [copied] = await world.rows(
    `SELECT e.translation_group AS draft, r.translation_group AS saved
      FROM entries e JOIN revisions r ON r.id = e.head_rev
      WHERE e.site_id = ?1 AND e.collection = 'docs@2'`,
    world.key,
  )
  expect(copied).toEqual({ draft: 'g', saved: 'g' })
})

it('copies the last version of each entry as a draft, and nothing an open ChangeSet made or the trash holds', async () => {
  const world = await setUp()
  await library(world)

  const answer = await copy(world, 'drafts')
  await untilDone(world)

  expect(answer.outcome).toBe('preparing')
  expect(
    (await world.rows(SHAPE, world.key, 'docs@2')).map((row) => [
      row['locale'],
      row['slug'],
      row['status'],
    ]),
  ).toEqual([
    ['en', 'draft-only', 'draft'],
    ['en', 'guide', 'draft'],
    ['en', 'install', 'draft'],
    ['en', 'moved-here', 'draft'],
    ['es', 'guia', 'draft'],
  ])
  expect(
    await world.rows(
      "SELECT count(*) AS indexed FROM entries_fts WHERE site_id = ?1 AND collection = 'docs@2'",
      world.key,
    ),
  ).toEqual([{ indexed: 0 }])
})

it('records the assets each copied revision names', async () => {
  const world = await setUp()
  await draft(
    world,
    'figures',
    '---\ntitle: Figures\n---\n\n![A chart](asset:ast_0123456789abcdef0123456789)\n',
  )

  await copy(world, 'drafts')
  await untilDone(world)

  expect(
    await world.rows(
      `SELECT e.collection, a.asset_id AS asset, a.json_path AS path, a.kind, a.alt
        FROM entries e JOIN revision_assets a ON a.site_id = e.site_id AND a.revision_id = e.head_rev
        WHERE e.site_id = ?1 ORDER BY e.collection`,
      world.key,
    ),
  ).toEqual([
    {
      collection: 'docs',
      asset: 'ast_0123456789abcdef0123456789',
      path: '$.nodes[0][2][1].src',
      kind: 'image',
      alt: 'A chart',
    },
    {
      collection: 'docs@2',
      asset: 'ast_0123456789abcdef0123456789',
      path: '$.nodes[0][2][1].src',
      kind: 'image',
      alt: 'A chart',
    },
  ])
})

it('keeps the version out of every read while it is preparing, and reads and searches it once it is ready', async () => {
  const world = await setUp()
  await library(world)
  await copy(world, 'published')
  await world.step()
  await world.registry.refresh(env.DB, { force: true })
  const reader = () => ({ ...world.context(), reader: true, view: 'published' as const })
  const read = () =>
    invoke(
      handlers,
      getEntry,
      getEntry.input.parse({
        collection: 'docs',
        contentVersion: '2.x',
        locale: 'en',
        slug: 'guide',
      }),
      reader(),
    )
  const found = async () => {
    const answer = search.output.parse(
      await invoke(
        handlers,
        search,
        search.input.parse({ query: 'first part', collection: 'docs', contentVersion: '2.x' }),
        reader(),
      ),
    )
    return answer.results.map((result) => [result.entry.slug, result.entry.contentVersion])
  }

  const whilePreparing = [await refusal(read()), await refusal(found())]
  await untilDone(world)
  await world.registry.refresh(env.DB, { force: true })

  expect(whilePreparing).toEqual([
    { code: 'unknown_content_version' },
    { code: 'unknown_content_version' },
  ])
  expect(await read()).toMatchObject({
    outcome: 'ok',
    entry: { collection: 'docs', contentVersion: '2.x', slug: 'guide' },
  })
  expect((await found()).toSorted(([a], [b]) => String(a).localeCompare(String(b)))).toEqual([
    ['guia', '2.x'],
    ['guide', '2.x'],
    ['install', '2.x'],
    ['moved-here', '2.x'],
  ])
})

it('shows its progress in get_operation and settles its receipt when the copy ends', async () => {
  const world = await setUp()
  await library(world)
  const answer = await copy(world, 'published')
  const id = String(answer.receipt?.id)
  const operation = async () => (await handlers.get_operation({ id }, world.context())).operation

  const started = await operation()
  await world.step()
  const copying = await operation()
  await untilDone(world)
  const ended = await operation()

  expect([started?.state, started?.answer, started?.progress]).toEqual([
    'running',
    null,
    {
      phase: 'entries',
      copied: 0,
      done: 0,
      total: null,
      job: 'running',
      retries: 0,
      cancelRequestedAt: null,
    },
  ])
  expect(copying?.progress).toMatchObject({ phase: 'redirects', copied: 4, done: 4, total: 4 })
  expect([ended?.state, ended?.outcome, ended?.answer, ended?.progress]).toEqual([
    'succeeded',
    'updated',
    { outcome: 'updated', version: 4 },
    {
      phase: 'finish',
      copied: 4,
      done: 4,
      total: 4,
      job: 'done',
      retries: 0,
      cancelRequestedAt: null,
    },
  ])
  expect(
    (await handlers.get_structure({}, world.context())).definition.contentVersions['docs']
      ?.versions['docs@2'],
  ).toMatchObject({ key: '2.x', copiedFrom: '1.x', state: 'ready' })
})

it('keeps on the receipt of its copy the model its client claimed, with the token that asserted it', async () => {
  const world = await setUp()
  await library(world)
  if (CREATE === undefined) throw new Error('no create_content_version')
  const model = { name: 'claude-opus', version: '5.5' }
  const claimed = { ...world.context(), run: { run: null, parent: null, onBehalfOf: null, model } }
  const answer = CREATE.output.parse(
    await invoke(
      handlers,
      CREATE,
      CREATE.input.parse({ collection: 'docs', key: '2.x', from: '1.x', mode: 'published' }),
      claimed,
    ),
  )
  await untilDone(world)
  const read = await handlers.get_operation({ id: String(answer.receipt?.id) }, world.context())
  const principal = world.context().principal

  expect(read.operation?.claims).toEqual([
    {
      type: 'model',
      ...model,
      issuer: `token:${principal.kind === 'token' ? principal.tokenId : ''}`,
    },
  ])
})

it('retries a step that throws 5 s later, from the batch it was copying, and copies each entry once', async () => {
  const world = await setUp()
  for (let index = 1; index <= 55; index += 1) {
    await published(world, `page-${String(index).padStart(2, '0')}`, page(`Page ${index}`))
  }
  await copy(world, 'published')
  await world.step()
  await world.rows(
    `CREATE TRIGGER copy_breaks BEFORE INSERT ON entries
      WHEN NEW.collection = 'docs@2' AND NEW.slug = 'page-53'
      BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`,
  )

  await world.step()
  const waiting = await world.rows(
    'SELECT attempts, next_run_at AS next, last_error AS error FROM jobs',
  )
  await world.step(new Date(NOW.getTime() + 4_999))
  const before = await world.rows(
    "SELECT count(*) AS entries FROM entries WHERE site_id = ?1 AND collection = 'docs@2'",
    world.key,
  )
  await world.rows('DROP TRIGGER copy_breaks')
  await untilDone(world, new Date(NOW.getTime() + 5_000))

  expect(waiting).toEqual([
    {
      attempts: 1,
      next: '2026-12-14T12:00:05.000Z',
      error: expect.stringContaining('the disk is full'),
    },
  ])
  expect(before).toEqual([{ entries: 50 }])
  expect(await world.rows('SELECT state, attempts, next_run_at AS next FROM jobs')).toEqual([
    { state: 'done', attempts: 0, next: null },
  ])
  expect(
    await world.rows(
      `SELECT count(*) AS entries, count(DISTINCT e.slug) AS slugs, count(DISTINCT r.id) AS revisions,
          (SELECT count(*) FROM publications p JOIN entries x ON x.id = p.entry_id
            WHERE x.collection = 'docs@2') AS publications
        FROM entries e JOIN revisions r ON r.entry_id = e.id
        WHERE e.site_id = ?1 AND e.collection = 'docs@2' AND e.status = 'published'`,
      world.key,
    ),
  ).toEqual([{ entries: 55, slugs: 55, revisions: 55, publications: 55 }])
})

const stateOf = async (world: World) =>
  (await handlers.get_structure({}, world.context())).definition.contentVersions['docs']?.versions[
    'docs@2'
  ]?.state

const refused = (error: unknown) =>
  error instanceof HollwareError ? [error.code, error.message, error.fix] : error

it('is the only one that changes the version it prepares, which it then readies', async () => {
  const world = await setUp()
  await library(world)
  const answer = await copy(world, 'published')
  const id = String(answer.receipt?.id)
  const structure = await handlers.get_structure({}, world.context())
  const family = structure.definition.contentVersions['docs']
  const prepared = structure.definition.collections['docs@2']
  const edition = family?.versions['docs@2']
  if (family === undefined || prepared === undefined || edition === undefined) {
    throw new Error('docs has no versions')
  }
  const edited = (version: object, collection: object = prepared) => ({
    version: structure.version,
    definition: {
      ...structure.definition,
      collections: {
        ...structure.definition.collections,
        'docs@2': { ...prepared, ...collection },
      },
      contentVersions: {
        docs: {
          ...family,
          versions: { ...family.versions, 'docs@2': { ...edition, ...version } },
        },
      },
    },
    confirm: true,
  })
  const aliased = {
    version: structure.version,
    definition: {
      ...structure.definition,
      contentVersions: { docs: { ...family, aliases: { ...family.aliases, next: '2.x' } } },
    },
    confirm: true,
  }
  const conflict = [
    'conflict',
    `The version "2.x" of "docs" is preparing: the copy of the operation ${id} fills it, and only the copy changes it, to ready or deleted.`,
    `Wait until the operation ${id} ends, as get_operation answers, or end it with cancel_operation, which deletes the version.`,
  ]

  const answers = [
    await handlers.update_site(edited({ state: 'ready' }), world.context()).catch(refused),
    await handlers.update_site(aliased, world.context()).catch(refused),
    await handlers
      .update_site(
        edited(
          {},
          {
            schema: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                group: { type: 'string' },
                summary: { type: 'string' },
              },
            },
          },
        ),
        world.context(),
      )
      .catch(refused),
    await handlers
      .update_content_version(
        { collection: 'docs', contentVersion: '2.x', label: { en: 'Two' } },
        world.context(),
      )
      .catch(refused),
    await handlers
      .delete_content_version(
        { collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' },
        world.context(),
      )
      .catch(refused),
  ]
  await untilDone(world)

  expect(answers).toEqual([conflict, conflict, conflict, conflict, conflict])
  expect([await stateOf(world), await world.rows('SELECT state FROM jobs')]).toEqual([
    'ready',
    [{ state: 'done' }],
  ])
})

it('takes its version to the directory later when the directory refuses it at its start', async () => {
  const held: number[] = []
  const world = await setUp({ held })
  await published(world, 'guide', page('Guide'))
  const trigger = `start_breaks_${world.key.replaceAll('-', '_')}`
  await env.DB.prepare(
    `CREATE TRIGGER ${trigger} BEFORE UPDATE ON sites WHEN NEW.id = '${world.key}'
      BEGIN SELECT RAISE(ABORT, 'D1 unavailable'); END`,
  ).run()
  const answer = await copy(world, 'published')
  const started = await world.rows(
    'SELECT j.state AS job, o.state AS receipt FROM jobs AS j JOIN operations AS o ON o.id = j.operation_id',
  )
  const next = await runInDurableObject(world.stub, (_: SiteStore, state) =>
    jobStep(state.storage, env.DB, NOW),
  )
  const waiting = await world.rows('SELECT phase, done, mirror_attempts AS attempts FROM jobs')
  await env.DB.prepare(`DROP TRIGGER ${trigger}`).run()

  await untilDone(world, new Date(NOW.getTime() + 5_000))

  expect([answer.outcome, held.length > 0, started, next, waiting]).toEqual([
    'preparing',
    true,
    [{ job: 'running', receipt: 'running' }],
    NOW.getTime() + 5_000,
    [{ phase: 'entries', done: 0, attempts: 1 }],
  ])
  expect([
    await world.rows(
      'SELECT j.state AS job, o.state AS receipt FROM jobs AS j JOIN operations AS o ON o.id = j.operation_id',
    ),
    (
      await env.DB.prepare(
        `SELECT version, json_extract(after, '$.contentVersions.docs.versions."docs@2".state') AS state
          FROM site_changes WHERE site_id = ?1 AND version > 2 ORDER BY version`,
      )
        .bind(world.key)
        .all()
    ).results,
  ]).toEqual([
    [{ job: 'done', receipt: 'succeeded' }],
    [
      { version: 3, state: 'preparing' },
      { version: 4, state: 'ready' },
    ],
  ])
})

it('fails with its receipt alone when it can record no ending, and its version can then be deleted', async () => {
  const world = await setUp()
  await library(world)
  const answer = await copy(world, 'published')
  await world.rows(
    "CREATE TRIGGER no_ending BEFORE UPDATE OF mirror_before ON jobs BEGIN SELECT RAISE(ABORT, 'no room for the ending'); END",
  )
  let at = NOW
  for (let steps = 0; steps < 12; steps += 1) {
    await world.step(at)
    at = new Date(at.getTime() + 300_000)
  }

  const ended = await world.rows('SELECT state, attempts, failure FROM jobs')
  const receipt = await handlers.get_operation({ id: String(answer.receipt?.id) }, world.context())
  const preparing = await stateOf(world)
  const edited = await handlers
    .update_content_version(
      { collection: 'docs', contentVersion: '2.x', label: { en: 'Two' } },
      world.context(),
    )
    .catch(refused)
  const deleted = await handlers.delete_content_version(
    { collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' },
    world.context(),
  )

  expect([ended, receipt.operation?.state, receipt.operation?.answer, preparing]).toEqual([
    [
      {
        state: 'failed',
        attempts: 5,
        failure:
          'The copy failed at every attempt of one of its steps, and could not delete the version it was preparing.',
      },
    ],
    'failed',
    {
      code: 'internal',
      message:
        'The copy failed at every attempt of one of its steps, and could not delete the version it was preparing: the version stays preparing, with no copy to fill it.',
      fix: 'Delete the version with delete_content_version, then create it again with create_content_version and another key; if it fails again, report it.',
    },
    'preparing',
  ])
  expect([edited, deleted.outcome, await stateOf(world)]).toEqual([
    [
      'conflict',
      'The version "2.x" of "docs" is preparing, and no copy fills it: it can only be deleted.',
      'Delete it with delete_content_version.',
    ],
    'updated',
    'deleted',
  ])
  expect(
    await world.rows(
      `SELECT d.from_path AS "from", e.collection AS "to" FROM redirects d JOIN entries e ON e.id = d.entry_id
        WHERE d.collection = 'docs@2'`,
    ),
  ).toEqual([{ from: 'moved', to: 'docs@2' }])
})

it('leaves its receipt to the job once the job is written, whatever fails after', async () => {
  const world = await setUp()
  await library(world)
  if (CREATE === undefined) throw new Error('no create_content_version')
  const context = world.context()
  const { structure } = context
  if (structure === undefined) throw new Error('no structure')
  const asleep = {
    ...context,
    structure: {
      ...structure,
      wake: async () => {
        throw new Error('the store of the site sleeps')
      },
    },
  }

  const answer = await invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection: 'docs', key: '2.x', from: '1.x', mode: 'published' }),
    asleep,
  ).catch(String)
  const [started] = await world.rows(
    'SELECT id, state FROM operations WHERE name = ?1',
    CREATE.name,
  )
  await untilDone(world)

  expect([answer, started?.['state']]).toEqual(['Error: the store of the site sleeps', 'running'])
  expect(
    (await handlers.get_operation({ id: String(started?.['id']) }, world.context())).operation
      ?.state,
  ).toBe('succeeded')
})

it('answers the version it readied, though the structure moved on before it closed', async () => {
  const world = await setUp()
  const answer = await copy(world, 'published')
  for (let steps = 0; steps < 10; steps += 1) {
    const [job] = await world.rows('SELECT cursor FROM jobs')
    if (job?.['cursor'] === 'ready') break
    await world.step()
  }
  await world.rows('UPDATE sites SET version = version + 1')

  await untilDone(world)

  expect([
    await world.rows('SELECT mirror_version AS version FROM jobs'),
    (await handlers.get_operation({ id: String(answer.receipt?.id) }, world.context())).operation
      ?.answer,
  ]).toEqual([[{ version: 4 }], { outcome: 'updated', version: 4 }])
})

it('keeps its site in the trash when the site is deleted while it copies, and its version ready once the site is restored', async () => {
  const world = await setUp()
  await library(world)
  const answer = await copy(world, 'published')
  await world.step()
  const directory = () =>
    env.DB.prepare(
      `SELECT deleted_at IS NOT NULL AS trashed,
        json_extract(definition, '$.contentVersions.docs.versions."docs@2".state') AS state
        FROM sites WHERE id = ?1`,
    )
      .bind(world.key)
      .first()

  const context = world.context()
  const trashed = await handlers.delete_site({ key: world.key, confirm: true }, context)
  await untilDone(world)
  const inTrash = await directory()
  const restored = await handlers.restore_site({ key: world.key }, context)

  expect([trashed.outcome, inTrash, restored.outcome, await directory()]).toEqual([
    'trashed',
    { trashed: 1, state: 'ready' },
    'restored',
    { trashed: 0, state: 'ready' },
  ])
  expect(
    (await handlers.get_operation({ id: String(answer.receipt?.id) }, world.context())).operation
      ?.state,
  ).toBe('succeeded')
})

it('records each structure write at the version it committed, though their mirrors resume out of order', async () => {
  const world = await setUp()
  await library(world)
  if (CREATE === undefined) throw new Error('no create_content_version')
  const opening = Promise.withResolvers<void>()
  const open = () => opening.resolve()
  const gate = opening.promise
  let waiting = 0
  const gated = (content: D1Like): D1Like => ({
    prepare: (query) => content.prepare(query),
    batch: async <T>(statements: D1PreparedStatement[]) => {
      const written = await content.batch<T>(statements)
      const writes = statements.some((one) =>
        String(Reflect.get(Object(one), 'query')).startsWith('UPDATE sites SET definition'),
      )
      if (!writes) return written
      waiting += 1
      await gate
      return written
    },
  })
  const context = world.context()
  const { structure } = context
  if (structure === undefined) throw new Error('no structure')
  const paused = {
    ...context,
    structure: {
      ...structure,
      store: createStructureStore(
        env.DB,
        () => NOW,
        (site) => gated(siteDb(env, site)),
      ),
    },
  }
  const arrived = async (count: number) => {
    while (waiting < count) await new Promise((resolve) => setTimeout(resolve, 1))
  }

  const labelled = handlers.update_content_version(
    { collection: 'docs', contentVersion: '1.x', label: { en: 'One' } },
    paused,
  )
  await arrived(1)
  const copying = invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection: 'docs', key: '2.x', from: '1.x', mode: 'published' }),
    paused,
  )
  await arrived(2)
  open()
  await Promise.all([labelled, copying])
  await untilDone(world)

  expect([
    (
      await env.DB.prepare(
        `SELECT version, json_extract(after, '$.contentVersions.docs.versions.docs.label.en') AS label,
            json_extract(after, '$.contentVersions.docs.versions."docs@2".state') AS state
          FROM site_changes WHERE site_id = ?1 AND version > 2 ORDER BY version`,
      )
        .bind(world.key)
        .all()
    ).results,
    await world.rows(
      'SELECT j.state AS job, o.state AS receipt, j.mirror_next_at AS owed FROM jobs AS j JOIN operations AS o ON o.id = j.operation_id',
    ),
  ]).toEqual([
    [
      { version: 3, label: 'One', state: null },
      { version: 4, label: 'One', state: 'preparing' },
      { version: 5, label: 'One', state: 'ready' },
    ],
    [{ job: 'done', receipt: 'succeeded', owed: null }],
  ])
})

it('never names a new version as one whose entries the store still holds', async () => {
  const world = await setUp()
  await published(world, 'guide', page('Guide'))
  await handlers.update_content_version(
    { collection: 'docs', contentVersion: '1.x', visibility: 'private' },
    world.context(),
  )
  const saved = await handlers.get_structure({}, world.context())
  await copy(world, 'published')
  await untilDone(world)
  const now = await handlers.get_structure({}, world.context())
  const removed = await handlers.update_site(
    { version: now.version, definition: saved.definition, confirm: true },
    world.context(),
  )

  const empty = await copy(world, 'empty', '3.x')
  const after = await handlers.get_structure({}, world.context())

  expect([
    removed.outcome,
    empty.outcome,
    Object.entries(after.definition.contentVersions['docs']?.versions ?? {}).map(
      ([name, edition]) => [name, edition.key],
    ),
    after.definition.contentVersions['docs']?.next,
  ]).toEqual([
    'updated',
    'updated',
    [
      ['docs', '1.x'],
      ['docs@3', '3.x'],
    ],
    4,
  ])
})

it('numbers the versions it enables again past the ones the store still holds', async () => {
  const world = await setUp()
  const saved = await handlers.get_structure({}, world.context())
  await handlers.enable_content_versions(
    { collection: 'blog', key: '1.x', urlStrategy: 'clean' },
    world.context(),
  )
  await handlers.create_draft(
    createDraft.input.parse({
      collection: 'blog',
      locale: 'en',
      slug: 'hello',
      markdown: '---\ntitle: Hello\n---\n\nHello.\n',
    }),
    world.context(),
  )
  await copy(world, 'drafts', '2.x', '1.x', 'blog')
  await untilDone(world)
  const now = await handlers.get_structure({}, world.context())
  const restored = await handlers.update_site(
    { version: now.version, definition: saved.definition, confirm: true },
    world.context(),
  )

  await handlers.enable_content_versions(
    { collection: 'blog', key: '1.x', urlStrategy: 'clean' },
    world.context(),
  )
  const after = await handlers.get_structure({}, world.context())

  expect([restored.outcome, after.definition.contentVersions['blog']?.next]).toEqual(['updated', 3])
})

it('never numbers a new version as one that redirects still lead from, though its entries are purged', async () => {
  const world = await setUp()
  const guide = await published(world, 'guide', page('Guide'))
  const saved = await handlers.get_structure({}, world.context())
  await world.rows(
    `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
      VALUES ('rdr_purged', ?1, 'docs@2', 'en', 'guide', 'guide', ?2, ?3, ?3)`,
    world.key,
    guide.id,
    NOW.toISOString(),
  )

  await copy(world, 'empty')
  const after = await handlers.get_structure({}, world.context())

  expect([
    saved.definition.contentVersions['docs']?.next,
    Object.keys(after.definition.contentVersions['docs']?.versions ?? {}),
  ]).toEqual([2, ['docs', 'docs@3']])
})

it('starts no copy for a creation that lost the race for the structure', async () => {
  const world = await setUp()
  await library(world)

  const answers = await Promise.all([
    copy(world, 'published', '2.x').catch(refused),
    copy(world, 'drafts', '3.x').catch(refused),
  ])

  expect(
    answers
      .map((one) => (Array.isArray(one) ? one[0] : Object(one).outcome))
      .toSorted((one, other) => String(one).localeCompare(String(other))),
  ).toEqual(['conflict', 'preparing'])
  expect(
    await world.rows(
      'SELECT j.target, o.state FROM jobs AS j JOIN operations AS o ON o.id = j.operation_id',
    ),
  ).toEqual([{ target: 'docs@2', state: 'running' }])
})

it('refuses to copy a version that is not ready', async () => {
  const world = await setUp()
  await copy(world, 'published')

  const answer = await copy(world, 'drafts', '3.x', '2.x')

  expect(answer).toEqual({
    outcome: 'invalid',
    problems: [
      {
        path: `sites.${world.key}.contentVersions.docs.versions`,
        message: 'cannot copy "2.x", which is preparing',
        fix: 'Copy a ready version, or create this one with mode empty.',
      },
    ],
    receipt: answer.receipt,
  })
})

it('runs the copy from the alarm its store arms, a step at a time, to its end', async () => {
  const world = await setUp({ wakes: true })
  await library(world)

  const answer = await copy(world, 'published')
  for (let runs = 0; runs < 20; runs += 1) {
    const [job] = await world.rows('SELECT state FROM jobs')
    if (job?.['state'] !== 'running') break
    await runDurableObjectAlarm(world.stub)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  expect(answer.outcome).toBe('preparing')
  expect(await world.rows('SELECT state, done FROM jobs')).toEqual([{ state: 'done', done: 4 }])
})

it('arms the alarm of its store at once, though the first try to wake it fails', async () => {
  const world = await setUp()
  let tries = 0
  const SITES = new Proxy(env.SITES, {
    get(target, property) {
      if (property !== 'get') return Reflect.get(target, property).bind(target)
      return (id: DurableObjectId) => {
        tries += 1
        if (tries === 1) return { wake: () => Promise.reject(new Error('the store was reset')) }
        return target.get(id)
      }
    },
  })
  const { wake } = structureOf(
    { clock: { now: () => NOW }, log: () => undefined },
    { ...env, HOLLWARE_PUBLIC_URL: 'https://hollware.test', SITES },
    { waitUntil: () => undefined },
  )
  await copy(world, 'published')

  await wake?.(world.key)

  const alarm = await runInDurableObject(world.stub, (_: SiteStore, state) =>
    state.storage.getAlarm(),
  )
  expect([tries, typeof alarm]).toEqual([2, 'number'])
})

describe('a token of versions:manage alone', () => {
  const VERSIONS: readonly Scope[] = ['content:read', 'versions:manage']
  const run = (world: World, name: string, input: object, scopes?: readonly Scope[]) => {
    const spec = OPERATIONS.find((operation) => operation.name === name)
    if (spec === undefined) throw new Error(`no ${name}`)
    return refusal(
      invoke(
        handlers,
        spec,
        spec.input.parse({ collection: 'docs', ...input }),
        world.context(scopes),
      ).then((answer) => Reflect.get(Object(answer), 'outcome')),
    )
  }
  const visibilities = async (world: World) => {
    await world.registry.refresh(env.DB, { force: true })
    const family = world.registry.sites.get(world.key)?.families.get('docs')
    return Object.fromEntries(
      (family?.versions ?? []).map((name) => {
        const edition = world.registry.sites.get(world.key)?.collections.get(name)?.edition
        return [edition?.key, edition?.visibility]
      }),
    )
  }

  it('copies a private version as private, and prepares only private versions, never in published', async () => {
    const world = await setUp()
    await library(world)
    await run(world, 'create_content_version', { key: '2.x', mode: 'empty', visibility: 'private' })

    const answers = {
      keptPrivate: await run(world, 'create_content_version', {
        key: '3.x',
        from: '2.x',
        mode: 'drafts',
      }),
      published: await run(
        world,
        'create_content_version',
        { key: '4.x', from: '2.x', mode: 'published', visibility: 'private' },
        VERSIONS,
      ),
      public: await run(world, 'create_content_version', { key: '5.x', mode: 'drafts' }, VERSIONS),
      private: await run(
        world,
        'create_content_version',
        { key: '6.x', mode: 'drafts', visibility: 'private' },
        VERSIONS,
      ),
    }

    expect(answers).toEqual({
      keptPrivate: { answered: 'preparing' },
      published: { code: 'insufficient_scope' },
      public: { code: 'insufficient_scope' },
      private: { answered: 'preparing' },
    })
    expect(await visibilities(world)).toEqual({
      '1.x': 'public',
      '2.x': 'private',
      '3.x': 'private',
      '6.x': 'private',
    })
  })

  it('changes a private version at once, and what readers see only in a ChangeSet', async () => {
    const world = await setUp()
    await run(world, 'create_content_version', { key: '2.x', mode: 'empty', visibility: 'private' })
    await run(world, 'create_content_version', { key: '3.x', mode: 'empty', visibility: 'private' })
    await run(world, 'set_content_version_alias', { alias: 'beta', contentVersion: '1.x' })
    const opened = await handlers.create_changeset(
      createChangeset.input.parse({ title: 'Versions' }),
      world.context(),
    )
    const changeset = opened.changeset.id

    const answers = {
      privateLabel: await run(
        world,
        'update_content_version',
        { contentVersion: '2.x', label: { en: 'Two' } },
        VERSIONS,
      ),
      madePublic: await run(
        world,
        'update_content_version',
        { contentVersion: '2.x', visibility: 'unlisted' },
        VERSIONS,
      ),
      publicLabel: await run(
        world,
        'update_content_version',
        { contentVersion: '1.x', label: { en: 'One' } },
        VERSIONS,
      ),
      publicInChangeset: await run(
        world,
        'update_content_version',
        { contentVersion: '1.x', label: { en: 'One' }, changeset },
        VERSIONS,
      ),
      privateAlias: await run(
        world,
        'set_content_version_alias',
        { alias: 'next', contentVersion: '2.x' },
        VERSIONS,
      ),
      toPublic: await run(
        world,
        'set_content_version_alias',
        { alias: 'next', contentVersion: '1.x' },
        VERSIONS,
      ),
      fromPublic: await run(
        world,
        'set_content_version_alias',
        { alias: 'beta', contentVersion: '3.x' },
        VERSIONS,
      ),
      stable: await run(
        world,
        'set_content_version_alias',
        { alias: 'stable', contentVersion: '2.x' },
        VERSIONS,
      ),
      stableInChangeset: await run(
        world,
        'set_content_version_alias',
        { alias: 'stable', contentVersion: '2.x', changeset },
        VERSIONS,
      ),
      deleted: await run(
        world,
        'delete_content_version',
        { contentVersion: '3.x', redirectTo: '1.x' },
        VERSIONS,
      ),
      deletedInChangeset: await run(
        world,
        'delete_content_version',
        { contentVersion: '3.x', redirectTo: '1.x', changeset },
        VERSIONS,
      ),
    }
    await run(world, 'update_content_version', { contentVersion: '1.x', visibility: 'private' })
    const privateStable = await run(
      world,
      'set_content_version_alias',
      { alias: 'stable', contentVersion: '2.x' },
      VERSIONS,
    )

    expect(answers).toEqual({
      privateLabel: { answered: 'updated' },
      madePublic: { code: 'insufficient_scope' },
      publicLabel: { code: 'insufficient_scope' },
      publicInChangeset: { answered: 'recorded' },
      privateAlias: { answered: 'updated' },
      toPublic: { code: 'insufficient_scope' },
      fromPublic: { code: 'insufficient_scope' },
      stable: { code: 'insufficient_scope' },
      stableInChangeset: { answered: 'recorded' },
      deleted: { code: 'insufficient_scope' },
      deletedInChangeset: { answered: 'recorded' },
    })
    expect(privateStable).toEqual({ code: 'insufficient_scope' })
    expect(await visibilities(world)).toEqual({
      '1.x': 'private',
      '2.x': 'private',
      '3.x': 'private',
    })
  })
})

describe('the job of a copy', () => {
  const versionState = async (world: World) =>
    (await handlers.get_structure({}, world.context())).definition.contentVersions['docs']
      ?.versions['docs@2']?.state

  const operationOf = async (world: World, id: string) =>
    (await handlers.get_operation({ id }, world.context())).operation

  it('fails, with its receipt and the version it prepared, at the fifth throw in a row, after 5, 10, 20 and 40 s', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    await world.rows(
      `CREATE TRIGGER copy_breaks BEFORE INSERT ON entries WHEN NEW.collection = 'docs@2'
        BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`,
    )
    const seen: unknown[] = []
    let at = NOW
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await world.step(at)
      const [job] = await world.rows('SELECT attempts, next_run_at AS next, state FROM jobs')
      seen.push(job)
      if (typeof job?.['next'] === 'string') at = new Date(job['next'])
    }
    await untilDone(world, at)

    expect(seen).toEqual([
      { attempts: 1, next: '2026-12-14T12:00:05.000Z', state: 'running' },
      { attempts: 2, next: '2026-12-14T12:00:15.000Z', state: 'running' },
      { attempts: 3, next: '2026-12-14T12:00:35.000Z', state: 'running' },
      { attempts: 4, next: '2026-12-14T12:01:15.000Z', state: 'running' },
      { attempts: 5, next: null, state: 'running' },
    ])
    expect(await operationOf(world, String(answer.receipt?.id))).toMatchObject({
      state: 'failed',
      outcome: 'internal',
      answer: {
        code: 'internal',
        fix: 'Create the version again with create_content_version and another key; if it fails again, report it.',
      },
      progress: { job: 'failed', retries: 5, done: 0 },
    })
    expect(await versionState(world)).toBe('deleted')
    expect(await world.step(at)).toBe(false)
  })

  it('deletes the version it prepared when an entry it copies names a recipe binding a field the new version lacks', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const guide = {
      revision: 1,
      label: {},
      nodes: [
        { id: 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VW', depth: 0, kind: 'image', bind: { field: 'cover' } },
      ],
    }
    await world.rows(
      `UPDATE sites SET definition = json_set(definition,
          '$.collections.docs.schema.properties.cover', json('{"type":"string"}'),
          '$.recipes', json(?2), '$.layouts', json(?3)) WHERE id = ?1`,
      world.key,
      JSON.stringify({ guide }),
      JSON.stringify({ docs: { revision: 1, default: null, field: 'group' } }),
    )

    await untilDone(world)

    expect([
      await versionState(world),
      await operationOf(world, String(answer.receipt?.id)),
    ]).toMatchObject([
      'deleted',
      {
        state: 'failed',
        outcome: 'conflict',
        answer: {
          code: 'conflict',
          message:
            'The copy would publish an entry whose layout names a recipe the new version cannot lay out: the version it was preparing is deleted.',
          fix: 'Name a recipe the new version lays out in each published entry of the version you copy, or pass mode drafts, and create the version again with another key.',
        },
      },
    ])
  })

  it('deletes the version it prepared when the default recipe of its layout binds a field the new version lacks', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const guide = {
      revision: 1,
      label: {},
      nodes: [
        { id: 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VW', depth: 0, kind: 'image', bind: { field: 'cover' } },
      ],
    }
    await world.rows(
      `UPDATE sites SET definition = json_set(definition,
          '$.collections.docs.schema.properties.cover', json('{"type":"string"}'),
          '$.recipes', json(?2), '$.layouts', json(?3)) WHERE id = ?1`,
      world.key,
      JSON.stringify({ guide }),
      JSON.stringify({ docs: { revision: 1, default: 'guide', field: null } }),
    )

    await untilDone(world)

    expect([
      await versionState(world),
      (await operationOf(world, String(answer.receipt?.id)))?.answer,
    ]).toMatchObject(['deleted', { code: 'conflict' }])
  })

  it('deletes the version it prepared when readying it would leave the default recipe of its family binding a field it lacks', async () => {
    const world = await setUp()
    const answer = await copy(world, 'published')
    const guide = {
      revision: 1,
      label: {},
      nodes: [
        { id: 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VW', depth: 0, kind: 'image', bind: { field: 'cover' } },
      ],
    }
    await world.rows(
      `UPDATE sites SET definition = json_set(definition,
          '$.collections.docs.schema.properties.cover', json('{"type":"string"}'),
          '$.recipes', json(?2), '$.layouts', json(?3)) WHERE id = ?1`,
      world.key,
      JSON.stringify({ guide }),
      JSON.stringify({ docs: { revision: 1, default: 'guide', field: null } }),
    )

    await untilDone(world)

    expect([
      await versionState(world),
      await world.rows('SELECT state FROM jobs'),
      (await operationOf(world, String(answer.receipt?.id)))?.answer,
    ]).toEqual([
      'deleted',
      [{ state: 'failed' }],
      {
        code: 'conflict',
        message:
          'The copy could not ready the new version, as the definition of the site does not hold it, or its layouts would not: the version it was preparing is deleted.',
        fix: 'Read the structure with get_structure, mend what it names, and create the version again with another key.',
      },
    ])
  })

  it('readies its version though another collection holds a layout broken before it began', async () => {
    const world = await setUp()
    await copy(world, 'published')
    await world.rows(
      `UPDATE sites SET definition = json_set(definition, '$.layouts', json(?2)) WHERE id = ?1`,
      world.key,
      JSON.stringify({ blog: { revision: 1, default: null, field: 'missing' } }),
    )

    await untilDone(world)

    expect(await versionState(world)).toBe('ready')
  })

  it('deletes the version it prepared, saying why, when the definition no longer compiles at its end', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    await world.rows(
      `UPDATE sites SET definition = json_set(definition, '$.defaultLocale', 'fr') WHERE id = ?1`,
      world.key,
    )

    await untilDone(world)
    const [job] = await world.rows('SELECT state, failure FROM jobs')

    expect([
      await world.rows(
        `SELECT json_extract(definition, '$.contentVersions.docs.versions."docs@2".state') AS state FROM sites`,
      ),
      job,
      (await operationOf(world, String(answer.receipt?.id)))?.answer,
    ]).toEqual([
      [{ state: 'deleted' }],
      {
        state: 'failed',
        failure:
          'The copy could not check the layouts of the new version: the definition of the site does not hold it.',
      },
      {
        code: 'conflict',
        message:
          'The copy could not ready the new version, as the definition of the site does not hold it, or its layouts would not: the version it was preparing is deleted.',
        fix: 'Read the structure with get_structure, mend what it names, and create the version again with another key.',
      },
    ])
  })

  it('checks the layouts of its version when the definition names a secret for IndexNow, not the key', async () => {
    const world = await setUp()
    await library(world)
    await copy(world, 'published')
    await world.rows(
      `UPDATE sites SET definition = json_set(definition, '$.events', json('{"indexNow":{"key":"env:INDEXNOW_KEY"}}')) WHERE id = ?1`,
      world.key,
    )

    await untilDone(world)

    expect([await versionState(world), await world.rows('SELECT state FROM jobs')]).toEqual([
      'ready',
      [{ state: 'done' }],
    ])
  })

  it('deletes the version it prepared when the rest of the events of the definition does not compile', async () => {
    const world = await setUp()
    await library(world)
    await copy(world, 'published')
    await world.rows(
      `UPDATE sites SET definition = json_set(definition, '$.events', json('{"webhooks":[{"name":"ping","url":"invalid"}]}')) WHERE id = ?1`,
      world.key,
    )

    await untilDone(world)

    expect([
      await versionState(world),
      await world.rows('SELECT state, failure FROM jobs'),
    ]).toEqual([
      'deleted',
      [
        {
          state: 'failed',
          failure:
            'The copy could not check the layouts of the new version: the definition of the site does not hold it.',
        },
      ],
    ])
  })

  it('is cancelled by its next step: the version it prepared is deleted and its receipt fails', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const id = String(answer.receipt?.id)
    await world.step()

    const cancelled = await handlers.cancel_operation({ id }, world.context())
    const asked = await operationOf(world, id)
    await world.step()
    const deleted = await versionState(world)
    await untilDone(world)

    expect(cancelled).toEqual({ outcome: 'cancelling', state: 'running' })
    expect(asked?.progress).toMatchObject({
      job: 'running',
      cancelRequestedAt: NOW.toISOString(),
    })
    expect(deleted).toBe('deleted')
    expect(await operationOf(world, id)).toMatchObject({
      state: 'failed',
      outcome: 'conflict',
      answer: { code: 'conflict' },
      progress: { job: 'cancelled', done: 4 },
    })
    expect(await handlers.cancel_operation({ id }, world.context())).toEqual({
      outcome: 'finished',
      state: 'failed',
    })
  })

  it('says once cancelled to create the version with another key, as its own stays taken', async () => {
    const world = await setUp()
    const id = String((await copy(world, 'published')).receipt?.id)
    await handlers.cancel_operation({ id }, world.context())
    await untilDone(world)

    const told = (await operationOf(world, id))?.answer
    const same = await copy(world, 'published')
    const another = await copy(world, 'published', '3.x')

    expect([Reflect.get(Object(told), 'fix'), same.outcome, another.outcome]).toEqual([
      'Create the version again with create_content_version and another key when you want it.',
      'invalid',
      'preparing',
    ])
  })

  it('is cancelled at its last step, before it readies its version', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const id = String(answer.receipt?.id)
    for (let steps = 0; steps < 10; steps += 1) {
      const [job] = await world.rows('SELECT phase FROM jobs')
      if (job?.['phase'] === 'finish') break
      await world.step()
    }
    const before = await world.rows('SELECT phase, cursor FROM jobs')

    const asked = await handlers.cancel_operation({ id }, world.context())
    await untilDone(world)

    expect([before, asked, await versionState(world)]).toEqual([
      [{ phase: 'finish', cursor: null }],
      { outcome: 'cancelling', state: 'running' },
      'deleted',
    ])
  })

  it('is no longer cancelled once its version is ready: it ends as it would have', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const id = String(answer.receipt?.id)
    for (let steps = 0; steps < 10; steps += 1) {
      const [job] = await world.rows('SELECT cursor FROM jobs')
      if (job?.['cursor'] === 'ready') break
      await world.step()
    }

    const late = await handlers.cancel_operation({ id }, world.context())
    await untilDone(world)

    expect(late).toEqual({ outcome: 'finished', state: 'running' })
    expect(await versionState(world)).toBe('ready')
    expect(await operationOf(world, id)).toMatchObject({
      state: 'succeeded',
      progress: { job: 'done', cancelRequestedAt: null },
    })
  })

  const mirrorFails = async (world: World) =>
    env.DB.prepare(
      `CREATE TRIGGER mirror_breaks_${world.key.replaceAll('-', '_')} BEFORE UPDATE ON sites
        WHEN NEW.id = '${world.key}' BEGIN SELECT RAISE(ABORT, 'D1 is down'); END`,
    ).run()

  const mirrorMends = async (world: World) =>
    env.DB.prepare(`DROP TRIGGER mirror_breaks_${world.key.replaceAll('-', '_')}`).run()

  const stepsAtEnd = async (world: World) => {
    const seen: unknown[] = []
    let at = NOW
    let ended = false
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      ended = await world.step(at)
      const [job] = await world.rows('SELECT attempts, next_run_at AS next, state FROM jobs')
      seen.push(job)
      if (typeof job?.['next'] === 'string') at = new Date(job['next'])
    }
    return { seen, ended, more: await world.step(at) }
  }

  const states = async (world: World) => {
    await world.registry.refresh(env.DB, { force: true })
    const directory = await env.DB.prepare(
      `SELECT json_extract(definition, '$.contentVersions.docs.versions."docs@2".state') AS state
        FROM sites WHERE id = ?1`,
    )
      .bind(world.key)
      .first<string>('state')
    return {
      store: await versionState(world),
      directory,
      served: world.registry.sites.get(world.key)?.collections.get('docs@2')?.edition?.state,
    }
  }

  const mended = async (world: World) => {
    const owed = await states(world)
    await mirrorMends(world)
    const early = await world.step(new Date('2026-12-14T12:02:39.000Z'))
    const unmended = await states(world)
    const more = await world.step(new Date('2026-12-14T12:02:40.000Z'))
    return { owed, early, unmended, more, now: await states(world) }
  }

  it('ends failed at the fifth throw of its last step, keeping the version it readied, which reads serve once the directory takes it', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    for (let steps = 0; steps < 10; steps += 1) {
      const [job] = await world.rows('SELECT cursor FROM jobs')
      if (job?.['cursor'] === 'ready') break
      await world.step()
    }
    await mirrorFails(world)

    const { seen, ended, more } = await stepsAtEnd(world)

    expect(ended).toBe(true)
    expect(seen).toEqual([
      { attempts: 1, next: '2026-12-14T12:00:05.000Z', state: 'running' },
      { attempts: 2, next: '2026-12-14T12:00:15.000Z', state: 'running' },
      { attempts: 3, next: '2026-12-14T12:00:35.000Z', state: 'running' },
      { attempts: 4, next: '2026-12-14T12:01:15.000Z', state: 'running' },
      { attempts: 5, next: '2026-12-14T12:02:35.000Z', state: 'failed' },
    ])
    expect(more).toBe(true)
    expect(await operationOf(world, String(answer.receipt?.id))).toMatchObject({
      state: 'failed',
      outcome: 'unavailable',
      answer: { code: 'unavailable' },
      progress: { job: 'failed', retries: 5 },
    })
    expect(await mended(world)).toEqual({
      owed: { store: 'ready', directory: 'preparing', served: 'preparing' },
      early: true,
      unmended: { store: 'ready', directory: 'preparing', served: 'preparing' },
      more: false,
      now: { store: 'ready', directory: 'ready', served: 'ready' },
    })
  })

  it('ends cancelled at the fifth throw of its last step once cancelled, and the directory deletes the version once it takes it', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const id = String(answer.receipt?.id)
    await world.step()
    await handlers.cancel_operation({ id }, world.context())
    await world.step()
    await mirrorFails(world)

    const { seen, more } = await stepsAtEnd(world)

    expect(seen.at(-1)).toMatchObject({ attempts: 5, state: 'cancelled' })
    expect(more).toBe(true)
    expect(await operationOf(world, id)).toMatchObject({
      state: 'failed',
      outcome: 'conflict',
      progress: { job: 'cancelled' },
    })
    expect(await mended(world)).toEqual({
      owed: { store: 'deleted', directory: 'preparing', served: 'preparing' },
      early: true,
      unmended: { store: 'deleted', directory: 'preparing', served: 'preparing' },
      more: false,
      now: { store: 'deleted', directory: 'deleted', served: 'deleted' },
    })
  })

  const unmirrored = async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    for (let steps = 0; steps < 10; steps += 1) {
      const [job] = await world.rows('SELECT cursor FROM jobs')
      if (job?.['cursor'] === 'ready') break
      await world.step()
    }
    await mirrorFails(world)
    await stepsAtEnd(world)
    return { world, receipt: String(answer.receipt?.id) }
  }

  const owedRows = (world: World) =>
    world.rows(
      'SELECT mirror_attempts AS attempts, mirror_next_at AS next, mirror_error AS error FROM jobs ORDER BY id',
    )

  it('tries the directory again 10, 20 and 40 s later, arms its alarm for that try, and says on the receipt that it failed from the fifth', async () => {
    const { world, receipt } = await unmirrored()
    const [first] = await owedRows(world)
    const seen: unknown[] = []
    let at = new Date(String(first?.['next']))
    for (let attempt = 2; attempt <= 5; attempt += 1) {
      const deadline = await runInDurableObject(world.stub, (_: SiteStore, state) =>
        jobStep(state.storage, env.DB, at),
      )
      const [row] = await owedRows(world)
      seen.push([row?.['attempts'], row?.['next'], deadline])
      at = new Date(String(row?.['next']))
    }

    expect(first).toEqual({
      attempts: 1,
      next: '2026-12-14T12:02:40.000Z',
      error: expect.stringContaining('D1 is down'),
    })
    expect(seen).toEqual([
      [2, '2026-12-14T12:02:50.000Z', Date.parse('2026-12-14T12:02:50.000Z')],
      [3, '2026-12-14T12:03:10.000Z', Date.parse('2026-12-14T12:03:10.000Z')],
      [4, '2026-12-14T12:03:50.000Z', Date.parse('2026-12-14T12:03:50.000Z')],
      [5, '2026-12-14T12:05:10.000Z', Date.parse('2026-12-14T12:05:10.000Z')],
    ])
    expect((await operationOf(world, receipt))?.answer).toMatchObject({
      code: 'unavailable',
      message: expect.stringMatching(
        /^The version is ready, but the directory of sites took it at none of 5 attempts: reads do not serve it yet\. The last attempt failed with: .*D1 is down/,
      ),
    })
  })

  it('takes at most three owed endings to the directory in one step', async () => {
    const { world } = await unmirrored()
    const columns = (await world.rows("SELECT name FROM pragma_table_info('jobs')")).map((row) =>
      String(row['name']),
    )
    const [job] = await world.rows('SELECT id FROM jobs')
    for (const copyId of ['job_copy1', 'job_copy2', 'job_copy3']) {
      await world.rows(
        `INSERT INTO jobs (${columns.join(', ')}) SELECT ${columns
          .map((column) => (column === 'id' ? '?1' : column))
          .join(', ')} FROM jobs WHERE id = ?2`,
        copyId,
        job?.['id'],
      )
    }
    await mirrorMends(world)
    const owed = async () =>
      (await world.rows('SELECT count(*) AS n FROM jobs WHERE mirror_next_at IS NOT NULL'))[0]?.[
        'n'
      ]
    const later = new Date('2026-12-14T13:00:00.000Z')

    const before = await owed()
    await world.step(later)
    const once = await owed()
    await world.step(later)

    expect([before, once, await owed()]).toEqual([4, 1, 0])
  })

  it('leaves a directory that holds a later version of the site as it is', async () => {
    const { world } = await unmirrored()
    await mirrorMends(world)
    const directory = () =>
      env.DB.prepare(
        `SELECT version, json_extract(definition, '$.contentVersions.docs.versions."docs@2".state') AS state
          FROM sites WHERE id = ?1`,
      )
        .bind(world.key)
        .first()
    await env.DB.prepare('UPDATE sites SET version = version + 5 WHERE id = ?1')
      .bind(world.key)
      .run()
    const ahead = await directory()

    const settled = await world.step(new Date('2026-12-14T13:00:00.000Z'))

    expect([ahead?.['state'], settled, await directory(), await owedRows(world)]).toEqual([
      'preparing',
      false,
      ahead,
      [{ attempts: 1, next: null, error: null }],
    ])
  })

  it('records the change under the former person when the one who ran the copy is no user any more', async () => {
    const { world } = await unmirrored()
    await mirrorMends(world)
    await world.rows("UPDATE operations SET actor_user_id = 'usr_0000000000000000000000GONE'")
    const [job] = await world.rows('SELECT mirror_version AS version FROM jobs')

    await world.step(new Date('2026-12-14T13:00:00.000Z'))
    const changes = await env.DB.prepare(
      `SELECT version, actor_user_id AS actor, actor_meta AS meta,
          json_extract(before, '$.contentVersions.docs.versions."docs@2".state') AS before,
          json_extract(after, '$.contentVersions.docs.versions."docs@2".state') AS after
        FROM site_changes WHERE site_id = ?1 AND version = ?2`,
    )
      .bind(world.key, job?.['version'])
      .all()

    expect(changes.results).toEqual([
      { version: job?.['version'], actor: null, meta: null, before: 'preparing', after: 'ready' },
    ])
  })

  const changesAt = (world: World) =>
    env.DB.prepare(
      `SELECT version, created_at AS at,
          json_extract(before, '$.contentVersions.docs.versions."docs@2".state') AS before,
          json_extract(after, '$.contentVersions.docs.versions."docs@2".state') AS after,
          json_type(after, '$.collections.blog.schema.properties.summary') AS summary
        FROM site_changes WHERE site_id = ?1 ORDER BY version DESC LIMIT 2`,
    )
      .bind(world.key)
      .all()

  it('records how it ended as it ended, at its version, though the structure changed before the directory took it', async () => {
    const { world } = await unmirrored()
    await mirrorMends(world)
    const [owed] = await world.rows('SELECT mirror_version AS version, mirror_at AS at FROM jobs')
    const { definition, version } = await handlers.get_structure({}, world.context())
    const blog = definition.collections['blog']
    if (blog === undefined) throw new Error('no blog')
    const edited = await handlers.set_collection(
      {
        version,
        name: 'blog',
        collection: {
          ...blog,
          schema: {
            ...blog.schema,
            properties: { ...Object(blog.schema['properties']), summary: { type: 'string' } },
          },
        },
        confirm: false,
      },
      world.context(),
    )

    await world.step(new Date('2026-12-14T13:00:00.000Z'))
    const directory = await env.DB.prepare(
      `SELECT version, json_extract(definition, '$.contentVersions.docs.versions."docs@2".state') AS state,
          json_type(definition, '$.collections.blog.schema.properties.summary') AS summary
        FROM sites WHERE id = ?1`,
    )
      .bind(world.key)
      .first()

    expect([edited.outcome, (await changesAt(world)).results, directory]).toEqual([
      'updated',
      [
        {
          version: Number(owed?.['version']) + 1,
          at: NOW.toISOString(),
          before: 'ready',
          after: 'ready',
          summary: 'object',
        },
        {
          version: owed?.['version'],
          at: owed?.['at'],
          before: 'preparing',
          after: 'ready',
          summary: null,
        },
      ],
      { version: Number(owed?.['version']) + 1, state: 'ready', summary: 'object' },
    ])
  })

  it('stays owed, saying so, when the directory holds another change at the version it ended at', async () => {
    const { world } = await unmirrored()
    await mirrorMends(world)
    const [owed] = await world.rows('SELECT mirror_version AS version FROM jobs')
    await env.DB.prepare(
      `INSERT INTO site_changes (id, site_id, version, actor_user_id, actor_meta, before, after, created_at, updated_at)
        VALUES ('sit_01JAB3XQ8ZK4M6N2P5R7S9T0VW', ?1, ?2, NULL, NULL, NULL, '{}', ?3, ?3)`,
    )
      .bind(world.key, owed?.['version'], NOW.toISOString())
      .run()

    await world.step(new Date('2026-12-14T13:00:00.000Z'))
    const [row] = await world.rows(
      'SELECT mirror_attempts AS attempts, mirror_next_at IS NOT NULL AS owed, mirror_error AS error FROM jobs',
    )

    expect(row).toEqual({
      attempts: 2,
      owed: 1,
      error: `Error: The history of ${world.key} holds another change at version ${String(owed?.['version'])}, so the change ${String((await world.rows('SELECT mirror_change AS c FROM jobs'))[0]?.['c'])} is not recorded`,
    })
  })

  it('takes the ending it owes once, however often it is tried after the directory took it', async () => {
    const { world } = await unmirrored()
    await mirrorMends(world)
    await world.step(new Date('2026-12-14T13:00:00.000Z'))
    await world.rows("UPDATE jobs SET mirror_next_at = '2026-12-14T13:00:00.000Z'")

    await world.step(new Date('2026-12-14T13:00:01.000Z'))
    const [row] = await world.rows('SELECT mirror_next_at AS next, mirror_error AS error FROM jobs')

    expect([row, (await changesAt(world)).results.length]).toEqual([{ next: null, error: null }, 2])
  })

  it('takes the other endings it owes when one of them cannot be read', async () => {
    const { world } = await unmirrored()
    const columns = (await world.rows("SELECT name FROM pragma_table_info('jobs')")).map((row) =>
      String(row['name']),
    )
    const [job] = await world.rows('SELECT id FROM jobs')
    await world.rows(
      `INSERT INTO jobs (${columns.join(', ')}) SELECT ${columns
        .map((column) =>
          column === 'id'
            ? "'job_broken'"
            : column === 'target'
              ? "'docs@\"'"
              : column === 'mirror_version'
                ? 'NULL'
                : column === 'mirror_next_at'
                  ? "'2026-12-14T12:00:00.000Z'"
                  : column,
        )
        .join(', ')} FROM jobs WHERE id = ?1`,
      job?.['id'],
    )
    await mirrorMends(world)

    await world.step(new Date('2026-12-14T13:00:00.000Z'))
    const rows = await world.rows(
      'SELECT id, mirror_next_at IS NOT NULL AS owed, mirror_error IS NOT NULL AS failed FROM jobs ORDER BY id',
    )

    expect(rows).toEqual([
      { id: job?.['id'], owed: 0, failed: 0 },
      { id: 'job_broken', owed: 1, failed: 1 },
    ])
  })

  it('records the change under the former person once the one who ran the copy is anonymized', async () => {
    const { world } = await unmirrored()
    await mirrorMends(world)
    const [ran] = await world.rows('SELECT actor_user_id AS user FROM operations')
    const user = String(ran?.['user'])
    const other = newId('usr')
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Other', 'reviewer', ?2, ?2)",
      ).bind(other, NOW.toISOString()),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'owner', ?4, ?4)",
      ).bind(newId('mbr'), world.key, other, NOW.toISOString()),
    ])
    const removed = await removeMember(env.DB, { site: world.key, userId: user, owners: true })
    await env.DB.prepare(
      `INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, actor_user_id, target_type, target_id, created_at, updated_at)
        VALUES (?1, ?2, 'member.remove', 'ok', 'user', ?3, 'user', ?4, ?5, ?5)`,
    )
      .bind(newId('aud'), world.key, other, user, NOW.toISOString())
      .run()
    const anonymized = await anonymizePerson(env, {
      site: world.key,
      userId: user,
      now: NOW.toISOString(),
    })
    const [job] = await world.rows('SELECT mirror_version AS version FROM jobs')

    await world.step(new Date('2026-12-14T13:00:00.000Z'))
    const change = await env.DB.prepare(
      'SELECT actor_user_id AS actor, actor_meta AS meta FROM site_changes WHERE site_id = ?1 AND version = ?2',
    )
      .bind(world.key, job?.['version'])
      .first()

    expect([removed, anonymized, change]).toEqual([
      'changed',
      'gone',
      { actor: FORMER_PERSON, meta: null },
    ])
  })

  it('arms the alarm of its store when woken while the directory has not taken how it ended', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    await world.step()
    await handlers.cancel_operation({ id: String(answer.receipt?.id) }, world.context())
    await world.step()
    await mirrorFails(world)
    await stepsAtEnd(world)
    const alarm = () =>
      runInDurableObject(world.stub, (_: SiteStore, state) => state.storage.getAlarm())
    const before = await alarm()

    await world.stub.wake(world.key)

    expect([before, typeof (await alarm())]).toEqual([null, 'number'])
  })

  it('is cancelled only by who ran it, with the scopes it ran with, or by an owner of the site', async () => {
    const world = await setUp()
    await library(world)
    const answer = await copy(world, 'published')
    const id = String(answer.receipt?.id)
    const as = (tokenId: string | null, scopes: readonly Scope[]): OperationContext => {
      const context = world.context(scopes)
      const { principal } = context
      if (principal.kind !== 'token') throw new Error('not a token')
      return { ...context, principal: { ...principal, tokenId: tokenId ?? principal.tokenId } }
    }

    const answers = {
      anotherToken: await refusal(
        handlers.cancel_operation({ id }, as('tok_another', ['schema:admin', 'content:read'])),
      ),
      withoutItsScopes: await refusal(
        handlers.cancel_operation({ id }, as(null, ['content:read'])),
      ),
      unknown: await refusal(
        handlers.cancel_operation({ id: 'opn_01JAB3XQ8ZK4M6N2P5R7S9T0VW' }, world.context()),
      ),
      owner: await refusal(
        handlers.cancel_operation(
          { id },
          as('tok_owner', ['site:owner', 'schema:admin', 'content:read']),
        ),
      ),
    }

    expect(answers).toEqual({
      anotherToken: { code: 'insufficient_scope' },
      withoutItsScopes: { code: 'insufficient_scope' },
      unknown: { answered: { outcome: 'not_found' } },
      owner: { answered: { outcome: 'cancelling', state: 'running' } },
    })
  })

  it('keeps the receipt of a cancelled copy when its key runs again, as get_operation reads it', async () => {
    const world = await setUp()
    await library(world)
    if (CREATE === undefined) throw new Error('no create_content_version')
    const start = async (key: string) =>
      CREATE.output.parse(
        await invoke(
          handlers,
          CREATE,
          CREATE.input.parse({
            collection: 'docs',
            key,
            from: '1.x',
            mode: 'published',
            idempotencyKey: 'copy-once',
          }),
          world.context(),
        ),
      )
    const first = await start('2.x')
    await handlers.cancel_operation({ id: String(first.receipt?.id) }, world.context())
    await untilDone(world)

    const second = await start('3.x')

    expect(second.receipt?.id).not.toBe(first.receipt?.id)
    expect(await operationOf(world, String(first.receipt?.id))).toMatchObject({
      state: 'failed',
      progress: { job: 'cancelled' },
    })
  })

  it('answers not_cancellable for an operation that runs no job', async () => {
    const world = await setUp()
    if (CREATE === undefined) throw new Error('no create_content_version')
    const empty = CREATE.output.parse(
      await invoke(
        handlers,
        CREATE,
        CREATE.input.parse({ collection: 'docs', key: '2.x', mode: 'empty' }),
        world.context(),
      ),
    )

    expect(
      await handlers.cancel_operation({ id: String(empty.receipt?.id) }, world.context()),
    ).toEqual({ outcome: 'not_cancellable', state: 'succeeded' })
  })

  it('arms its alarm now when cancelled while it waits to retry', async () => {
    const world = await setUp({ wakes: true })
    await library(world)
    const answer = await copy(world, 'published')
    await world.rows(
      `CREATE TRIGGER copy_breaks BEFORE INSERT ON entries WHEN NEW.collection = 'docs@2'
        BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`,
    )
    await runDurableObjectAlarm(world.stub)
    const alarm = () =>
      runInDurableObject(world.stub, (_: SiteStore, state) => state.storage.getAlarm())
    const waiting = (await alarm()) ?? 0

    await handlers.cancel_operation({ id: String(answer.receipt?.id) }, world.context())
    const armed = (await alarm()) ?? Infinity

    expect(waiting - Date.now()).toBeGreaterThan(3_000)
    expect(armed).toBeLessThanOrEqual(Date.now())
  })
})
