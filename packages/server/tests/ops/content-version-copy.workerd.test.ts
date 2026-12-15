import {
  createChangeset,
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
} from '@hollware/core'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { handlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { copyStep } from '../../src/versions/copy.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql, storeOf } from '../support/store.ts'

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

async function setUp(options: { readonly wakes?: boolean } = {}) {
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
      },
    }
  }
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const stub = env.SITES.get(env.SITES.idFromName(key))
  const sql = siteSql(key)
  const step = () =>
    runInDurableObject(stub, (_: SiteStore, state) => copyStep(state.storage, env.DB, NOW))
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

async function copy(world: World, mode: 'published' | 'drafts', key = '2.x', from = '1.x') {
  if (CREATE === undefined) throw new Error('no create_content_version')
  const answer: unknown = await invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection: 'docs', key, from, mode }),
    world.context(),
  )
  return CREATE.output.parse(answer)
}

async function untilDone(world: World) {
  let steps = 0
  while (await world.step()) steps += 1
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
    { phase: 'entries', copied: 0, total: null },
  ])
  expect(copying?.progress).toEqual({ phase: 'redirects', copied: 4, total: 4 })
  expect([ended?.state, ended?.outcome, ended?.answer, ended?.progress]).toEqual([
    'succeeded',
    'updated',
    { outcome: 'updated', version: 4 },
    { phase: 'finish', copied: 4, total: 4 },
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

it('resumes after a step that throws, from the batch it was copying, and copies each entry once', async () => {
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

  const broken = await world.step().then(
    () => 'stepped',
    (error: unknown) => String(error),
  )
  const before = await world.rows(
    "SELECT count(*) AS entries FROM entries WHERE site_id = ?1 AND collection = 'docs@2'",
    world.key,
  )
  await world.rows('DROP TRIGGER copy_breaks')
  await untilDone(world)

  expect(broken).toContain('the disk is full')
  expect(before).toEqual([{ entries: 50 }])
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

it('fails its receipt, and readies nothing, when the version is no longer preparing at its end', async () => {
  const world = await setUp()
  await library(world)
  const answer = await copy(world, 'published')
  await world.step()
  await world.step()
  const structure = await handlers.get_structure({}, world.context())
  const family = structure.definition.contentVersions['docs']
  const { 'docs@2': _copy, ...collections } = structure.definition.collections
  if (family === undefined) throw new Error('docs has no versions')
  const { 'docs@2': _version, ...versions } = family.versions
  await handlers.update_site(
    {
      version: structure.version,
      definition: {
        ...structure.definition,
        collections,
        contentVersions: { docs: { ...family, versions } },
      },
      confirm: true,
    },
    world.context(),
  )

  const more = await world.step()

  const after = await handlers.get_structure({}, world.context())
  expect(more).toBe(true)
  expect(after.version).toBe(structure.version + 1)
  expect(after.definition.contentVersions['docs']?.versions['docs@2']).toBeUndefined()
  expect(
    (await handlers.get_operation({ id: String(answer.receipt?.id) }, world.context())).operation,
  ).toMatchObject({ state: 'failed', outcome: 'conflict', answer: { code: 'conflict' } })
  expect(await world.step()).toBe(false)
})

it('stops at its next step when the version went away while it copies its entries', async () => {
  const world = await setUp()
  await library(world)
  await copy(world, 'published')
  const structure = await handlers.get_structure({}, world.context())
  const family = structure.definition.contentVersions['docs']
  if (family === undefined) throw new Error('docs has no versions')
  const { 'docs@2': _version, ...versions } = family.versions
  const { 'docs@2': _copy, ...collections } = structure.definition.collections
  await handlers.update_site(
    {
      version: structure.version,
      definition: {
        ...structure.definition,
        collections,
        contentVersions: { docs: { ...family, versions } },
      },
      confirm: true,
    },
    world.context(),
  )

  await world.step()

  expect(
    await world.rows(
      "SELECT state, copied, (SELECT count(*) FROM entries WHERE collection = 'docs@2') AS entries FROM content_version_jobs",
    ),
  ).toEqual([{ state: 'failed', copied: 0, entries: 0 }])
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
    const [job] = await world.rows('SELECT state FROM content_version_jobs')
    if (job?.['state'] !== 'running') break
    await runDurableObjectAlarm(world.stub)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  expect(answer.outcome).toBe('preparing')
  expect(await world.rows('SELECT state, copied FROM content_version_jobs')).toEqual([
    { state: 'done', copied: 4 },
  ])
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
