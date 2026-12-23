import { HollwareError, OPERATIONS, type ResolvedSite, siteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { inCandidate } from '../../src/ops/candidate.ts'
import { changesetPlan } from '../../src/ops/changeset-plan.ts'
import { generationOf } from '../../src/ops/generation.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import { previewGrantsOf } from '../../src/preview/grants.ts'
import { plannedReading, writePlan } from '../../src/ops/write-plan.ts'
import { resolvePath } from '../../src/ops/resolve.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import type { ContentStore } from '../../src/ports.ts'
import { createPreviewRpc } from '../../src/rpc/index.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { jobStep } from '../../src/site/jobs.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql, storeOf } from '../support/store.ts'
import { agent, BINDING, warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-14T12:00:00.000Z')

const CREATE = OPERATIONS.find((operation) => operation.name === 'create_content_version')

const ORIGIN = 'https://docs.example'
const SECRET = 'p'.repeat(32)

const DEFINITION = siteDefinitionData.parse({
  url: ORIGIN,
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' }, by: { type: 'string' } } },
      routes: { en: '/docs/:slug/' },
      rules: [{ rule: 'reference', params: { field: 'by', collection: 'notes' } }],
    },
    notes: {
      schema: {
        type: 'object',
        properties: { title: { type: 'string' }, see: { type: 'string' } },
      },
      routes: { en: '/notes/:slug/' },
      rules: [{ rule: 'reference', params: { field: 'see', collection: 'docs' } }],
    },
  },
})

const page = (title: string) => `---\ntitle: ${title}\n---\n\nThe page ${title}.\n`

async function setUp(wrap: (store: ContentStore) => ContentStore = (store) => store) {
  const key = `promote-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const store = wrap(storeOf(env.DB, { now: () => NOW }))
  const token: Principal = {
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
    scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
    person: { signIn: 'google', decideWith: null },
  }
  const context = (principal: Principal = token, receipts = false): OperationContext => {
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
  const reader = (): OperationContext => ({
    ...context(BINDING),
    view: 'published',
    reader: true,
  })
  const sql = siteSql(key)
  const rows = async (query: string, ...params: unknown[]) =>
    (
      await sql
        .prepare(query)
        .bind(...params)
        .all()
    ).results
  const writer = () => agent(context())
  const approver = () => agent(context(person))
  const publish = async (collection: string, slug: string) => {
    const created = await writer().createDraft({
      collection,
      locale: 'en',
      slug,
      markdown: page(slug),
    })
    const published = await writer().publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    return created.entry?.id ?? ''
  }
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const intro = await publish('docs', 'intro')
  const install = await publish('docs', 'install')
  if (CREATE === undefined) throw new Error('no create_content_version')
  await invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection: 'docs', key: '2.x', mode: 'published' }),
    context(token, true),
  )
  const stub = env.SITES.get(env.SITES.idFromName(key))
  while (
    (await runInDurableObject(stub, (_: SiteStore, state) =>
      jobStep(state.storage, env.DB, NOW),
    )) !== null
  );
  await registry.refresh(env.DB, { force: true })
  const moved = await writer().moveEntry({ id: install, version: 2, slug: 'setup' })
  if (moved.outcome !== 'moved') throw new Error(JSON.stringify(moved))
  const onlyOld = await publish('docs', 'only-old')
  await publish('docs', 'fresh')
  const copied = await rows(
    "SELECT slug, id FROM entries WHERE site_id = ?1 AND collection = 'docs@2' ORDER BY slug",
    key,
  )
  return {
    key,
    registry,
    context,
    person,
    reader,
    rows,
    sql,
    writer,
    approver,
    publish,
    intro,
    onlyOld,
    copied: Object.fromEntries(copied.map((row) => [String(row['slug']), String(row['id'])])),
  }
}

type World = Awaited<ReturnType<typeof setUp>>

const reading =
  (read: string[], texts: string[][] = []) =>
  (store: ContentStore): ContentStore => ({
    ...store,
    linksTo: async (...args) => {
      texts.push([...args[1].keys])
      const found = await store.linksTo(...args)
      read.push(...found.map(({ id }) => id))
      return found
    },
    referencingIn: async (...args) => {
      const found = await store.referencingIn(...args)
      read.push(...found.map(({ id }) => id))
      return found
    },
  })

async function linking(world: World, href: string, warning = false) {
  const structure = await handlers.get_structure({}, world.context())
  const notes = structure.definition.collections['notes']
  if (notes === undefined) throw new Error('no notes')
  await handlers.update_site(
    {
      version: structure.version,
      confirm: true,
      definition: {
        ...structure.definition,
        collections: {
          ...structure.definition.collections,
          notes: {
            ...notes,
            rules: [
              ...(notes.rules ?? []),
              {
                rule: 'internal-links-resolve',
                severity: warning ? 'warning' : 'error',
                params: {},
              },
            ],
          },
        },
      },
    },
    world.context(),
  )
  await world.registry.refresh(env.DB, { force: true })
  const note = await world.writer().createDraft({
    collection: 'notes',
    locale: 'en',
    slug: 'linked',
    markdown: `---\ntitle: Linked\n${warning ? 'see: only-old\n' : ''}---\n\nRead [the old page](${href}).\n`,
  })
  const published = await world
    .writer()
    .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
  if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
}

const hrefs = (
  referrers:
    | readonly {
        entry: { slug: string }
        verdict: { errors: readonly { code?: string; params?: Record<string, unknown> }[] }
      }[]
    | undefined,
) =>
  referrers?.map(({ entry, verdict }) => [
    entry.slug,
    verdict.errors.map(({ code, params }) => `${code} ${String(params?.['href'])}`),
  ])

async function promotion(world: World) {
  const id = (await world.writer().createChangeset({ title: 'Promote 2.x' })).changeset.id
  for (const slug of ['fresh', 'brand-new']) {
    const saved = await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug,
      markdown: page(`${slug} in 2.x`),
      changeset: id,
    })
    if (saved.outcome !== 'saved') throw new Error(JSON.stringify(saved))
  }
  const moved = await world.writer().setContentVersionAlias({
    collection: 'docs',
    alias: 'stable',
    contentVersion: '2.x',
    changeset: id,
  })
  const deprecated = await world.writer().updateContentVersion({
    collection: 'docs',
    contentVersion: '1.x',
    maintenance: 'deprecated',
    changeset: id,
  })
  return { id, moved, deprecated }
}

async function approved(world: World, id: string) {
  const asked = await world.writer().requestReview({ changeset: id })
  const read = await world.writer().getChangeset({ id })
  const seen = {
    generation: read.changeset?.generation ?? -1,
    hash: read.hash ?? '',
    base: read.base ?? { releaseId: null, activationSeq: -1 },
  }
  const decided = await world
    .approver()
    .approveReview({ id: asked.changesetReview?.id ?? '', seen })
  if (decided.outcome !== 'approved') throw new Error(JSON.stringify(decided))
  return seen.generation
}

async function versionedNotes(
  world: World,
  visibility: 'private' | 'unlisted' | 'public',
  severity: 'error' | 'warning' = 'error',
) {
  const structure = await handlers.get_structure({}, world.context())
  const docs = structure.definition.contentVersions?.['docs']
  const plain = structure.definition.collections['notes']
  if (docs === undefined || plain === undefined) throw new Error('no docs versions or notes')
  const notes = {
    ...plain,
    routes: { en: '/notes/:contentVersion/:slug/' },
    rules: [
      ...(plain.rules ?? []),
      { rule: 'internal-links-resolve', severity, params: {} },
      { rule: 'images-have-alt', severity: 'warning' as const, params: {} },
    ],
  }
  const first = docs.versions['docs']
  const second = docs.versions['docs@2']
  if (first === undefined || second === undefined) throw new Error('no versions to copy')
  const versioned = await handlers.update_site(
    {
      version: structure.version,
      confirm: true,
      definition: {
        ...structure.definition,
        collections: {
          ...structure.definition.collections,
          notes,
          'notes@2': notes,
          pages: { ...notes, routes: { en: '/pages/:slug/' } },
          home: { ...notes, singleton: true, routes: { en: '/' } },
        },
        contentVersions: {
          ...structure.definition.contentVersions,
          notes: {
            ...docs,
            aliases: { stable: first.key },
            versions: {
              notes: { ...first, state: 'ready' },
              'notes@2': { ...second, state: 'ready', visibility },
            },
          },
        },
      },
    },
    world.context(),
  )
  await world.registry.refresh(env.DB, { force: true })
  const outcomes = new Set<string>()
  for (const [slug, markdown] of [
    ['linking', '---\ntitle: Linking\n---\n\nSee [fresh](/docs/fresh/).\n'],
    ['naming', '---\ntitle: Naming\nsee: fresh\n---\n\nSee fresh.\n'],
  ] as const) {
    const note = await world
      .writer()
      .createDraft({ collection: 'notes@2', locale: 'en', slug, markdown })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    outcomes.add(published.outcome)
  }
  const [fresh] = await world.rows(
    "SELECT id FROM entries WHERE collection = 'docs' AND slug = 'fresh'",
  )
  return { versioned, outcomes, fresh: String(fresh?.['id']) }
}

function defaultOf(world: World) {
  const site = world.registry.sites.get(world.key)
  return {
    stable: site?.families.get('docs')?.aliases.get('stable'),
    maintenance: site?.collections.get('docs')?.edition?.maintenance,
  }
}

const PUBLISHED_MARKDOWN = `SELECT r.markdown FROM entries e
  JOIN revisions r ON r.id = e.published_rev AND r.site_id = e.site_id WHERE e.id = ?1`

const REDIRECTS = `SELECT d.from_path AS fromPath, e.collection, e.slug FROM redirects d
  JOIN entries e ON e.id = d.entry_id AND e.site_id = d.site_id
  WHERE d.site_id = ?1 AND d.collection = 'docs@2' ORDER BY d.from_path`

describe('a ChangeSet that promotes a content version', () => {
  it('keeps the paths readers knew, whatever it does to the pages of the outgoing version', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const { entry } = await world.writer().getEntry({
      collection: 'docs',
      locale: 'en',
      slug: 'only-old',
    })
    await world.writer().moveEntry({
      id: world.onlyOld,
      version: entry?.version ?? 0,
      slug: 'only-renamed',
      changeset: id,
    })
    await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'never-seen',
      markdown: page('never seen'),
      changeset: id,
    })

    const generation = await approved(world, id)
    const answer = await world.approver().activateChangeset({ id, generation })

    expect(answer.outcome).toBe('activated')
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { fromPath: 'only-old', collection: 'docs', slug: 'only-renamed' },
      { fromPath: 'setup', collection: 'docs@2', slug: 'install' },
    ])
  })

  it('keeps a path readers knew though the ChangeSet puts a page of the new default there and unpublishes it', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const page = world.copied['intro'] ?? ''
    const held = await world
      .writer()
      .getEntry({ collection: 'docs@2', locale: 'en', slug: 'intro' })
    const moved = await world.writer().moveEntry({
      id: page,
      version: held.entry?.version ?? 0,
      slug: 'only-old',
      changeset: id,
    })
    const left = await world.writer().unpublish({ id: page, changeset: id })

    const generation = await approved(world, id)
    const answer = await world.approver().activateChangeset({ id, generation })

    expect([moved.outcome, left.outcome, answer.outcome]).toEqual([
      'moved',
      'unpublished',
      'activated',
    ])
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { fromPath: 'intro', collection: 'docs', slug: 'intro' },
      { fromPath: 'only-old', collection: 'docs', slug: 'only-old' },
      { fromPath: 'setup', collection: 'docs@2', slug: 'install' },
    ])
  })

  it('leaves to the new default the redirects it has, over the paths of the outgoing version too', async () => {
    const world = await setUp()
    const move = async (id: string, version: number, slug: string) => {
      const moved = await world.writer().moveEntry({ id, version, slug })
      if (moved.outcome !== 'moved') throw new Error(JSON.stringify(moved))
    }
    const over = await world.publish('docs@2', 'only-old')
    await move(over, 2, 'renamed')
    const off = await world.publish('docs@2', 'late')
    await move(off, 2, 'later')
    await world.writer().unpublish({ id: off })
    const { id } = await promotion(world)

    const generation = await approved(world, id)
    const answer = await world.approver().activateChangeset({ id, generation })

    expect(answer.outcome).toBe('activated')
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { fromPath: 'late', collection: 'docs@2', slug: 'later' },
      { fromPath: 'only-old', collection: 'docs@2', slug: 'renamed' },
      { fromPath: 'setup', collection: 'docs@2', slug: 'install' },
    ])
  })

  it('leaves a redirect of the new default where it was sent, though that page has a twin there', async () => {
    const world = await setUp()
    await world.rows(
      `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
       VALUES ('rdr_CHOSEN', ?1, 'docs@2', 'en', 'chosen', 'chosen', ?2, 'now', 'now')`,
      world.key,
      world.intro,
    )
    const { id } = await promotion(world)

    const generation = await approved(world, id)
    const answer = await world.approver().activateChangeset({ id, generation })

    expect(answer.outcome).toBe('activated')
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { fromPath: 'chosen', collection: 'docs', slug: 'intro' },
      { fromPath: 'only-old', collection: 'docs', slug: 'only-old' },
      { fromPath: 'setup', collection: 'docs@2', slug: 'install' },
    ])
  })

  it('keeps the default where it is while a published page of another collection needs a page the new one lacks', async () => {
    const world = await setUp()
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'note',
      markdown: '---\ntitle: Note\nsee: only-old\n---\n\nA note.\n',
    })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug: 'only-old',
      markdown: page('only old, not yet in 2.x'),
    })
    const { id } = await promotion(world)
    const generation = await approved(world, id)

    const activated = await world.approver().activateChangeset({ id, generation })
    const direct = await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })
    const structure = await handlers.get_structure({}, world.context())
    const docs = structure.definition.contentVersions?.['docs']
    if (docs === undefined) throw new Error('docs has no versions')
    const replaced = await handlers.update_site(
      {
        version: structure.version,
        confirm: false,
        definition: {
          ...structure.definition,
          contentVersions: {
            docs: {
              ...docs,
              aliases: { stable: '2.x' },
            },
          },
        },
      },
      world.context(),
    )

    expect([
      published.outcome,
      activated.outcome,
      activated.failedEntry,
      direct.outcome,
      replaced.outcome,
    ]).toEqual(['published', 'blocked', note.entry?.id, 'invalid', 'invalid'])
    expect(defaultOf(world).stable).toBe('docs')
  })

  it('moves the default when the ChangeSet itself takes the reference out of the page that needs the old one', async () => {
    const world = await setUp()
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'note',
      markdown: '---\ntitle: Note\nsee: only-old\n---\n\nA note.\n',
    })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const { id } = await promotion(world)
    const fixed = await world.writer().updateDraft({
      id: note.entry?.id ?? '',
      version: published.entry?.version ?? 0,
      markdown: '---\ntitle: Note\n---\n\nA note.\n',
      changeset: id,
    })
    const generation = await approved(world, id)

    const activated = await world.approver().activateChangeset({ id, generation })

    expect([fixed.outcome, activated.outcome, defaultOf(world).stable]).toEqual([
      'saved',
      'activated',
      'docs@2',
    ])
  })

  it('checks the pages that reference a collection given versions at once, with a default that lacks their page', async () => {
    const world = await setUp()
    const publishNote = async (slug: string, markdown: string, collection = 'notes') => {
      const draft = await world.writer().createDraft({ collection, locale: 'en', slug, markdown })
      return world
        .writer()
        .publish({ id: draft.entry?.id ?? '', version: draft.entry?.version ?? 0 })
    }
    await publishNote('ada', '---\ntitle: Ada\n---\n\nAda.\n')
    const by = await publishNote('by-ada', '---\ntitle: By Ada\nby: ada\n---\n\nBy Ada.\n', 'docs')
    const structure = await handlers.get_structure({}, world.context())
    const docs = structure.definition.contentVersions?.['docs']
    const plain = structure.definition.collections['notes']
    if (docs === undefined || plain === undefined) throw new Error('no docs versions or notes')
    const notes = { ...plain, routes: { en: '/notes/:contentVersion/:slug/' } }
    const version = (name: string) => docs.versions[name.replace('notes', 'docs')]
    const first = version('notes')
    const second = version('notes@2')
    if (first === undefined || second === undefined) throw new Error('no versions to copy')

    const replaced = await handlers.update_site(
      {
        version: structure.version,
        confirm: false,
        definition: {
          ...structure.definition,
          collections: { ...structure.definition.collections, notes, 'notes@2': notes },
          contentVersions: {
            ...structure.definition.contentVersions,
            notes: {
              ...docs,
              aliases: { stable: second.key },
              versions: {
                notes: { ...first, state: 'ready' },
                'notes@2': { ...second, state: 'ready' },
              },
            },
          },
        },
      },
      world.context(),
    )

    expect([by.outcome, replaced]).toEqual([
      'published',
      {
        outcome: 'invalid',
        problems: [expect.objectContaining({ path: `sites.${world.key}.contentVersions` })],
      },
    ])
  })

  it('checks the pages that reference a collection whose versions are taken away, back to its first one', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const activated = await world
      .approver()
      .activateChangeset({ id, generation: await approved(world, id) })
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'note',
      markdown: '---\ntitle: Note\nsee: brand-new\n---\n\nA note.\n',
    })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const structure = await handlers.get_structure({}, world.context())
    const { 'docs@2': _second, docs, ...others } = structure.definition.collections
    const { docs: _family, ...families } = structure.definition.contentVersions ?? {}
    if (docs === undefined) throw new Error('no docs')

    const removed = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...others,
            docs: {
              ...docs,
              routes: Object.fromEntries(
                Object.entries(docs.routes).map(([locale, route]) => [
                  locale,
                  route.replace(':contentVersion/', ''),
                ]),
              ),
            },
          },
          contentVersions: families,
        },
      },
      world.context(),
    )

    expect([activated.outcome, published.outcome, removed]).toEqual([
      'activated',
      'published',
      {
        outcome: 'invalid',
        problems: [expect.objectContaining({ path: `sites.${world.key}.contentVersions` })],
      },
    ])
  })

  it('takes the versions away past a page of the first one whose reference to it was already broken', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const activated = await world
      .approver()
      .activateChangeset({ id, generation: await approved(world, id) })
    const draft = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'pointer',
      markdown: '---\ntitle: Pointer\nsee: brand-new\n---\n\nA pointer.\n',
    })
    const pointer = await world
      .writer()
      .publish({ id: draft.entry?.id ?? '', version: draft.entry?.version ?? 0 })
    const structure = await handlers.get_structure({}, world.context())
    const { 'docs@2': _second, docs, ...others } = structure.definition.collections
    const { docs: _family, ...families } = structure.definition.contentVersions ?? {}
    if (docs === undefined) throw new Error('no docs')

    const removed = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...others,
            docs: {
              ...docs,
              routes: Object.fromEntries(
                Object.entries(docs.routes).map(([locale, route]) => [
                  locale,
                  route.replace(':contentVersion/', ''),
                ]),
              ),
              rules: [
                ...(docs.rules ?? []),
                {
                  id: 'see',
                  rule: 'reference',
                  severity: 'error',
                  params: { field: 'see', collection: 'docs' },
                },
              ],
            },
          },
          contentVersions: families,
        },
      },
      world.context(),
    )

    expect([activated.outcome, pointer.outcome, removed.outcome]).toEqual([
      'activated',
      'published',
      'updated',
    ])
  })

  it('checks a page that references the old default though it no longer fits its collection', async () => {
    const world = await setUp()
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'note',
      markdown: '---\ntitle: Note\nsee: only-old\n---\n\nA note.\n',
    })
    await world.writer().publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const reshape = async (change: (notes: Record<string, unknown>) => Record<string, unknown>) => {
      const structure = await handlers.get_structure({}, world.context())
      const notes = structure.definition.collections['notes']
      if (notes === undefined) throw new Error('no notes')
      return handlers.update_site(
        {
          version: structure.version,
          confirm: true,
          definition: {
            ...structure.definition,
            collections: {
              ...structure.definition.collections,
              notes: { ...notes, ...change(notes) },
            },
          },
        },
        world.context(),
      )
    }
    const move = () =>
      world
        .writer()
        .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })

    const smaller = await reshape(() => ({ maxMarkdownBytes: 10 }))
    const tooLong = await move()
    const required = await reshape(() => ({
      maxMarkdownBytes: null,
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          see: { type: 'string' },
          extra: { type: 'string' },
        },
        required: ['extra'],
      },
    }))
    const unfit = await move()

    expect([smaller.outcome, tooLong.outcome, required.outcome, unfit.outcome]).toEqual([
      'updated',
      'invalid',
      'updated',
      'invalid',
    ])
  })

  it('checks a page whose reference the Markdown spells with a YAML escape, kept as written', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const notes = structure.definition.collections['notes']
    if (notes === undefined) throw new Error('no notes')
    await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            notes: {
              ...notes,
              maxMarkdownBytes: 100,
              rules: [
                ...(notes.rules ?? []),
                {
                  id: 'hint',
                  rule: 'reference',
                  severity: 'warning' as const,
                  params: { field: 'hint', collection: 'docs' },
                },
              ],
            },
          },
        },
      },
      world.context(),
    )
    const outcomes = new Set<string>()
    for (const index of Array.from({ length: 20 }, (_, at) => at)) {
      const filler = await world.writer().createDraft({
        collection: 'notes',
        locale: 'en',
        slug: `filler-${index}`,
        markdown: '---\ntitle: Filler\nhint: only-old\n---\n\nFiller.\n',
      })
      const shown = await world
        .writer()
        .publish({ id: filler.entry?.id ?? '', version: filler.entry?.version ?? 0 })
      outcomes.add(shown.outcome)
    }
    const asked = await world.writer().unpublish({ id: world.onlyOld })
    const markdown =
      '---\ntitle: Note\nsee: "only\\x2dold"\n---\n\n[x][ref] [x][ref] [x][ref]\n\n[ref]: https://example.com\n'
    const note = await world
      .writer()
      .createDraft({ collection: 'notes', locale: 'en', slug: 'note', markdown })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const [stored] = await world.rows(PUBLISHED_MARKDOWN, note.entry?.id)

    const moved = await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })

    expect([
      [...outcomes],
      asked.outcome,
      new Set(
        asked.referrers?.flatMap(({ verdict }) => [
          ...verdict.errors.map(({ contract, path }) => `error ${contract} ${path}`),
          ...verdict.warnings.map(({ contract, path }) => `warning ${contract} ${path}`),
        ]),
      ),
      asked.referrers?.length,
      published.outcome,
      String(stored?.['markdown']).includes('only-old'),
      moved.outcome,
    ]).toEqual([
      ['published'],
      'needs_acknowledgement',
      new Set(['warning hint /frontmatter/hint']),
      20,
      'published',
      false,
      'invalid',
    ])
  })

  it('reads no Markdown of the pages whose references name another page or another collection, to unpublish one', async () => {
    const read: string[] = []
    const texts: string[][] = []
    const world = await setUp(reading(read, texts))
    const outcomes = new Set<string>()
    const publishDraft = async (collection: string, slug: string, markdown: string) => {
      const draft = await world.writer().createDraft({ collection, locale: 'en', slug, markdown })
      const published = await world
        .writer()
        .publish({ id: draft.entry?.id ?? '', version: draft.entry?.version ?? 0 })
      outcomes.add(published.outcome)
    }
    for (const index of Array.from({ length: 25 }, (_, at) => at)) {
      await publishDraft('notes', `note-${index}`, '---\ntitle: Note\nsee: intro\n---\n\nA note.\n')
    }
    await world.publish('notes', 'only-old')
    await publishDraft('docs', 'by-only', '---\ntitle: By\nby: only-old\n---\n\nBy only-old.\n')
    read.length = 0
    texts.length = 0

    const off = await world.writer().unpublish({ id: world.onlyOld })

    expect([[...outcomes], off.outcome, read, texts]).toEqual([
      ['published'],
      'unpublished',
      [],
      [],
    ])
  })

  it('reads no page whose reference field holds a number or true where a slug of digits leaves', async () => {
    const read: string[] = []
    const world = await setUp(reading(read))
    const structure = await handlers.get_structure({}, world.context())
    const notes = structure.definition.collections['notes']
    if (notes === undefined) throw new Error('no notes')
    await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            notes: {
              ...notes,
              rules: [
                ...(notes.rules ?? []),
                {
                  id: 'hint',
                  rule: 'reference',
                  severity: 'error' as const,
                  params: { field: 'hint', collection: 'docs' },
                },
              ],
            },
          },
        },
      },
      world.context(),
    )
    const outcomes = new Set<string>()
    const digits = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: '1',
      markdown: '---\ntitle: One\n---\n\nOne.\n',
    })
    const one = digits.entry?.id ?? ''
    const shown = await world.writer().publish({ id: one, version: digits.entry?.version ?? 0 })
    outcomes.add(shown.outcome)
    for (const [slug, hint] of Object.entries({ number: '1', truth: 'true', list: '[1, true]' })) {
      const note = await world.writer().createDraft({
        collection: 'notes',
        locale: 'en',
        slug,
        markdown: `---\ntitle: Note\nhint: ${hint}\n---\n\nA note.\n`,
      })
      const published = await world
        .writer()
        .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
      outcomes.add(published.outcome)
    }
    read.length = 0

    const off = await world.writer().unpublish({ id: one })

    expect([[...outcomes], off.outcome, read]).toEqual([['published'], 'unpublished', []])
  })

  it('keeps a page that a published reference spells with a YAML escape from being unpublished or renamed', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const notes = structure.definition.collections['notes']
    if (notes === undefined) throw new Error('no notes')
    await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            notes: { ...notes, maxMarkdownBytes: 100 },
          },
        },
      },
      world.context(),
    )
    const markdown =
      '---\ntitle: Note\nsee: "only\\x2dold"\n---\n\n[x][ref] [x][ref] [x][ref]\n\n[ref]: https://example.com\n'
    const note = await world
      .writer()
      .createDraft({ collection: 'notes', locale: 'en', slug: 'note', markdown })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const [stored] = await world.rows(PUBLISHED_MARKDOWN, note.entry?.id)

    const renamed = await world
      .writer()
      .moveEntry({ id: world.onlyOld, version: 2, slug: 'only-renamed' })
    const off = await world.writer().unpublish({ id: world.onlyOld })

    expect([
      published.outcome,
      String(stored?.['markdown']).includes('only-old'),
      renamed.outcome,
      renamed.referrers?.map(({ entry }) => entry.slug),
      off.outcome,
      off.referrers?.map(({ entry }) => entry.slug),
    ]).toEqual(['published', false, 'blocked', ['note'], 'blocked', ['note']])
  })

  it.each([
    ['private', 'unpublished', []],
    ['unlisted', 'blocked', ['linking', 'naming']],
    ['public', 'blocked', ['linking', 'naming']],
  ] as const)(
    'unpublishes a public page past what the pages of a %s version link to or name, or not',
    async (visibility, outcome, referrers) => {
      const world = await setUp()
      const { versioned, outcomes, fresh } = await versionedNotes(world, visibility)

      const off = await world.writer().unpublish({ id: fresh })

      expect([
        versioned.outcome,
        [...outcomes],
        off.outcome,
        (off.referrers ?? []).map(({ entry }) => entry.slug).toSorted(),
      ]).toEqual(['updated', ['published'], outcome, referrers])
    },
  )

  it.each([
    ['private', 'public', ['linking', 'naming'], 'blocked', 'published'],
    ['public', 'private', [], 'activated', 'draft'],
  ] as const)(
    'reads what the pages of a version link to or name by the site a ChangeSet that makes it %s %s leaves',
    async (from, to, referrers, outcome, status) => {
      const world = await setUp()
      const { fresh } = await versionedNotes(world, from)
      const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
      await world.writer().updateContentVersion({
        collection: 'notes',
        contentVersion: '2.x',
        visibility: to,
        changeset: id,
      })
      const staged = await world.writer().unpublish({ id: fresh, changeset: id })
      const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
      const generation = await approved(world, id)

      const activated = await agent(
        await inCandidate(world.context(world.person), id),
      ).activateChangeset({ id, generation })

      const [left] = await world.rows('SELECT status FROM entries WHERE id = ?1', fresh)

      expect([
        staged.outcome,
        (read.referrers ?? []).map(({ entry }) => entry.slug).toSorted(),
        activated.outcome,
        left?.['status'],
      ]).toEqual(['unpublished', referrers, outcome, status])
    },
  )

  it('shows a version only while what its pages link to or name stays published, changed at once or in a ChangeSet', async () => {
    const world = await setUp()
    const { fresh } = await versionedNotes(world, 'private')
    const off = await world.writer().unpublish({ id: fresh })
    const notes = { collection: 'notes', contentVersion: '2.x' } as const

    const shown = await world.writer().updateContentVersion({ ...notes, visibility: 'public' })
    const naming = await world
      .writer()
      .getEntry({ collection: 'notes@2', locale: 'en', slug: 'naming' })
    const saved = await world.writer().updateDraft({
      id: naming.entry?.id ?? '',
      version: naming.entry?.version ?? 0,
      markdown: '---\ntitle: Naming\n---\n\nSees nothing.\n',
    })
    await world.writer().publish({ id: naming.entry?.id ?? '', version: saved.entry?.version ?? 0 })
    const again = await world.writer().updateContentVersion({ ...notes, visibility: 'public' })
    const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
    await world.writer().updateContentVersion({ ...notes, visibility: 'unlisted', changeset: id })
    const generation = await approved(world, id)
    const activated = await agent(
      await inCandidate(world.context(world.person), id),
    ).activateChangeset({ id, generation })

    expect([
      off.outcome,
      shown.outcome,
      [...(shown.problems ?? []), ...(again.problems ?? [])].map(({ message }) => message),
      activated.outcome,
    ]).toEqual([
      'unpublished',
      'invalid',
      [
        'would leave notes@2/en/naming with a reference or a link to a page readers cannot open',
        'would leave notes@2/en/linking with a reference or a link to a page readers cannot open',
      ],
      'blocked',
    ])
  })

  it('opens a version in a ChangeSet by the pages that ChangeSet leaves published', async () => {
    const world = await setUp()
    const { fresh } = await versionedNotes(world, 'private')
    const ids = new Map<string, string>()
    for (const [slug, markdown] of [
      ['destino', page('destino')],
      ['enlace', '---\ntitle: Enlace\n---\n\nSee [destino](/notes/2.x/destino/).\n'],
    ] as const) {
      const note = await world
        .writer()
        .createDraft({ collection: 'notes@2', locale: 'en', slug, markdown })
      const published = await world
        .writer()
        .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
      if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
      ids.set(slug, note.entry?.id ?? '')
    }
    const open = async (stage: (id: string) => Promise<{ outcome: string }>) => {
      const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
      await world.writer().updateContentVersion({
        collection: 'notes',
        contentVersion: '2.x',
        visibility: 'public',
        changeset: id,
      })
      const staged = await stage(id)
      const generation = await approved(world, id)
      const activated = await agent(
        await inCandidate(world.context(world.person), id),
      ).activateChangeset({ id, generation })
      return [staged.outcome, activated.outcome, activated.failedEntry ?? null]
    }

    const away = await open((id) =>
      world.writer().unpublish({ id: ids.get('destino') ?? '', changeset: id }),
    )
    const off = await world.writer().unpublish({ id: fresh })
    const read = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'fresh' })
    const back = await open((id) =>
      world.writer().updateDraft({
        id: fresh,
        version: read.entry?.version ?? 0,
        markdown: page('fresh again'),
        changeset: id,
      }),
    )

    expect([away, off.outcome, back]).toEqual([
      ['unpublished', 'blocked', ids.get('enlace')],
      'unpublished',
      ['saved', 'activated', null],
    ])
  })

  async function copyWithSibling(visibility: 'public' | 'private') {
    const world = await setUp()
    await versionedNotes(world, visibility)
    const page = await world.writer().createDraft({
      collection: 'notes@2',
      locale: 'en',
      slug: 'guide',
      markdown: '---\ntitle: Guide\n---\n\nRead [naming](/notes/2.x/naming/).\n',
    })
    const saved = await world
      .writer()
      .publish({ id: page.entry?.id ?? '', version: page.entry?.version ?? 0 })
    expect(saved.outcome).toBe('published')
    if (CREATE === undefined) throw new Error('no create_content_version')
    await invoke(
      handlers,
      CREATE,
      CREATE.input.parse({
        collection: 'notes',
        key: '3.x',
        from: '2.x',
        mode: 'published',
        visibility: 'public',
      }),
      world.context(undefined, true),
    )
    const stub = env.SITES.get(env.SITES.idFromName(world.key))
    while (
      (await runInDurableObject(stub, (_: SiteStore, state) =>
        jobStep(state.storage, env.DB, NOW),
      )) !== null
    );
    await world.registry.refresh(env.DB, { force: true })
    const structure = await handlers.get_structure({}, world.context())
    expect(structure.definition.contentVersions?.['notes']?.versions['notes@3']?.state).toBe(
      'ready',
    )
    const read = await world
      .writer()
      .getEntry({ collection: 'notes@3', locale: 'en', slug: 'guide', formats: ['html'] })
    expect(read.entry?.html).toContain('/notes/3.x/naming/')
    return { world, guide: page.entry?.id ?? '' }
  }

  it.each(['private', 'public'] as const)(
    'keeps the source of a rewritten link in a %s sibling',
    async (visibility) => {
      const { world, guide } = await copyWithSibling(visibility)
      const quiet = await world.writer().unpublish({ id: guide })
      expect(quiet.outcome).toBe('unpublished')
      const source = await world
        .writer()
        .getEntry({ collection: 'notes@2', locale: 'en', slug: 'naming' })
      const id = source.entry?.id ?? ''
      const off = await world.writer().unpublish({ id })
      expect([off.outcome, off.referrers?.map(({ entry }) => entry.collection)]).toEqual([
        'blocked',
        ['notes@3'],
      ])
      if (visibility === 'private') {
        const rename = await world
          .writer()
          .moveEntry({ id, version: source.entry?.version ?? 0, slug: 'changed' })
        expect(rename.outcome).toBe('blocked')
      }
    },
  )

  it('keeps a public copy off the default route when it needs a private sibling rewrite', async () => {
    const { world } = await copyWithSibling('private')
    const moved = await world
      .writer()
      .setContentVersionAlias({ collection: 'notes', alias: 'stable', contentVersion: '3.x' })
    expect(moved.outcome).toBe('invalid')
  })

  it.each(['private', 'public'] as const)(
    'opens a copy by the pages the ChangeSet leaves in its %s sibling',
    async (visibility) => {
      const { world, guide } = await copyWithSibling(visibility)
      await world.writer().unpublish({ id: guide })
      const copied = { collection: 'notes', contentVersion: '3.x' }
      await world.writer().updateContentVersion({ ...copied, visibility: 'private' })
      const id = (await world.writer().createChangeset({ title: 'Open copy' })).changeset.id
      await world.writer().updateContentVersion({ ...copied, visibility: 'public', changeset: id })
      const page = await world.writer().getEntry({
        collection: visibility === 'private' ? 'notes@2' : 'notes@3',
        locale: 'en',
        slug: 'naming',
      })
      const off = await world.writer().unpublish({ id: page.entry?.id ?? '', changeset: id })
      const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
      const activated = await goLive(world, id)
      expect([off.outcome, hrefs(read.referrers), activated.outcome]).toEqual([
        'unpublished',
        ...(visibility === 'private'
          ? [[['guide', ['internal-links-resolve.missing /notes/2.x/naming/']]], 'blocked']
          : [[], 'activated']),
      ])
    },
  )

  it('keeps the default while an incoming link needs a page that only it serves', async () => {
    const world = await setUp()
    await linking(world, '/docs/only-old/')
    const moved = await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })
    expect(moved.outcome).toBe('invalid')
  })

  it.each(['private', 'public'] as const)(
    'checks a republished guide after its twin disappears with a %s source',
    async (visibility) => {
      const { world } = await copyWithSibling(visibility)
      const get = async (slug: string) =>
        (await world.writer().getEntry({ collection: 'notes@3', locale: 'en', slug })).entry
      const guide = await get('guide')
      const naming = await get('naming')
      const edit = await world.writer().updateDraft({
        id: guide?.id ?? '',
        version: guide?.version ?? 0,
        markdown: '---\ntitle: Edited\n---\n\nRead [naming](/notes/2.x/naming/).\n',
      })
      const asked = await world.writer().requestReview({
        id: guide?.id ?? '',
        version: edit.entry?.version ?? 0,
        unpublish: [{ id: naming?.id ?? '', version: naming?.version ?? 0 }],
      })
      expect([edit.outcome, asked.outcome]).toEqual([
        'saved',
        visibility === 'public' ? 'pending_review' : 'blocked',
      ])
    },
  )

  async function defaultGuide(severity: 'error' | 'warning', collection = 'notes') {
    const world = await setUp()
    await versionedNotes(world, 'private', severity)
    const page = await world.writer().createDraft({
      collection,
      locale: 'en',
      slug: 'guide',
      markdown:
        '---\ntitle: Guide\n---\n\nRead [naming](/notes/2.x/naming/).\n\n![](/images/edge.png)\n',
    })
    return { world, input: { id: page.entry?.id ?? '', version: page.entry?.version ?? 0 } }
  }

  it.each(['notes', 'pages'])(
    'keeps a draft in %s offline when it links directly to a private page',
    async (collection) => {
      const { world, input } = await defaultGuide('error', collection)
      const blocked = await world.writer().publish(input)
      expect([blocked.outcome, blocked.entry?.status]).toEqual(['blocked', 'draft'])
    },
  )

  it('accepts a link to the singleton arriving with a page and its own link to itself', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    const create = async (collection: string, markdown: string) => {
      const { entry } = await world
        .writer()
        .createDraft({ collection, locale: 'en', slug: collection, markdown })
      return { id: entry?.id ?? '', version: entry?.version ?? 0 }
    }
    const home = await create('home', page('Home') + '\n[Home](/)\n')
    const guide = await create('pages', page('Guide') + '\n[Home](/)\n')
    const result = await world.writer().publish({ ...guide, group: [home] })
    expect(result.outcome).toBe('published')
  })

  it('returns the pending review on a repeated request for one versioned page', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    const { entry } = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'another',
      markdown: page('Another'),
    })
    const input = { id: entry?.id ?? '', version: entry?.version ?? 0 }
    const first = await world.writer().requestReview(input)
    const again = await world.writer().requestReview(input)
    expect([first.outcome, again.outcome, again.review?.id]).toEqual([
      'pending_review',
      'pending_review',
      first.review?.id,
    ])
  })

  it('does not offer a group that retires another page as a review of one page', async () => {
    const { world, input } = await defaultGuide('warning')
    const other = await world
      .writer()
      .getEntry({ collection: 'docs', locale: 'en', slug: 'only-old' })
    const acknowledgeWarnings = [
      { contract: 'images-have-alt', path: '/body' },
      { contract: 'internal-links-resolve', path: '/body' },
    ]
    const group = await world.writer().requestReview({
      ...input,
      acknowledgeWarnings,
      unpublish: [{ id: other.entry?.id ?? '', version: other.entry?.version ?? 0 }],
    })
    const single = await world.writer().requestReview({ ...input, acknowledgeWarnings })
    expect([group.outcome, single.outcome]).toEqual(['pending_review', 'conflict'])
  })

  it('confirms warnings on different members of a publication together', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private', 'warning')
    const create = async (slug: string, body: string) => {
      const { entry } = await world.writer().createDraft({
        collection: 'notes',
        locale: 'en',
        slug,
        markdown: page(slug) + '\n' + body + '\n',
      })
      return { id: entry?.id ?? '', version: entry?.version ?? 0 }
    }
    const input = {
      ...(await create('cover', '![](/images/edge.png)')),
      group: [await create('inside', '[Naming](/notes/2.x/naming/)')],
    }
    const asked = await world.writer().publish(input)
    const acknowledgeWarnings =
      asked.verdict?.warnings.map(({ contract, path }) => ({ contract, path })) ?? []
    expect(acknowledgeWarnings.map((w) => w.contract)).toEqual([
      'images-have-alt',
      'internal-links-resolve',
    ])
    expect((await world.writer().publish({ ...input, acknowledgeWarnings })).outcome).toBe(
      'published',
    )
  })

  it('carries acknowledged reader warnings into the scheduled publication', async () => {
    const { world, input } = await defaultGuide('warning')
    const schedule = { ...input, publishAt: new Date(NOW.getTime() + 3600000).toISOString() }
    const asked = await world.writer().publish(schedule)
    expect(asked.outcome).toBe('needs_acknowledgement')
    const acknowledgeWarnings =
      asked.verdict?.warnings.map(({ contract, path }) => ({ contract, path })) ?? []
    expect(acknowledgeWarnings).toEqual([
      { contract: 'images-have-alt', path: '/body' },
      { contract: 'internal-links-resolve', path: '/body' },
    ])
    const saved = await world.writer().publish({ ...schedule, acknowledgeWarnings })
    expect([saved.outcome, saved.verdict?.warnings]).toEqual(['scheduled', asked.verdict?.warnings])
    const job = await siteSql(world.key)
      .prepare('SELECT acknowledged FROM schedules WHERE entry_id=?1')
      .bind(input.id)
      .first<string>('acknowledged')
    expect(JSON.parse(job ?? '[]')).toEqual(acknowledgeWarnings)
  })

  it('rechecks the rendered link when its twin retires just before publication', async () => {
    const { world } = await copyWithSibling('private')
    const read = async (slug: string) =>
      (await world.writer().getEntry({ collection: 'notes@3', locale: 'en', slug })).entry
    const twin = await read('naming')
    await world.writer().unpublish({ id: (await read('guide'))?.id ?? '' })
    const guide = await read('guide')
    const context = world.context()
    let first = true
    const writer = agent({
      ...context,
      store: {
        ...context.store,
        publishGroup: async (...args) => {
          if (first) {
            first = false
            expect((await world.writer().unpublish({ id: twin?.id ?? '' })).outcome).toBe(
              'unpublished',
            )
          }
          return context.store.publishGroup(...args)
        },
      },
    })
    const result = await writer.publish({ id: guide?.id ?? '', version: guide?.version ?? 0 })
    expect([first, result.outcome]).toEqual([false, 'blocked'])
  })

  it('checks a review of a copy even when no page is leaving', async () => {
    const { world } = await copyWithSibling('private')
    const read = async (slug: string) =>
      (await world.writer().getEntry({ collection: 'notes@3', locale: 'en', slug })).entry
    for (const slug of ['guide', 'naming']) {
      const page = await read(slug)
      expect((await world.writer().unpublish({ id: page?.id ?? '' })).outcome).toBe('unpublished')
    }
    const guide = await read('guide')
    const twin = await read('naming')
    const input = { id: guide?.id ?? '', version: guide?.version ?? 0 }
    const alone = await world.writer().requestReview(input)
    const together = await world
      .writer()
      .requestReview({ ...input, group: [{ id: twin?.id ?? '', version: twin?.version ?? 0 }] })
    const partial = await world
      .approver()
      .approveReview({ id: together.review?.id ?? '', exclude: [twin?.id ?? ''] })
    expect([alone.outcome, together.outcome, partial.outcome]).toEqual([
      'blocked',
      'pending_review',
      'blocked',
    ])
  })

  it('checks incoming links when the retiring default and its replacement swap visibility', async () => {
    const world = await setUp()
    await linking(world, '/docs/only-old/')
    const docs = { collection: 'docs', contentVersion: '2.x' }
    await world.approver().updateContentVersion({ ...docs, visibility: 'private' })
    const changeset = (await world.writer().createChangeset({ title: 'Swap' })).changeset.id
    await world.writer().updateContentVersion({ ...docs, visibility: 'public', changeset })
    await world.writer().setContentVersionAlias({ ...docs, alias: 'stable', changeset })
    await world
      .writer()
      .updateContentVersion({ ...docs, contentVersion: '1.x', visibility: 'private', changeset })
    expect((await goLive(world, changeset)).outcome).toBe('blocked')
  })

  it('protects a staged guide losing the published twin that rewrites a private link', async () => {
    const { world } = await copyWithSibling('private')
    const id = (await world.writer().createChangeset({ title: 'Hide twin' })).changeset.id
    const get = async (slug: string) =>
      (await world.writer().getEntry({ collection: 'notes@3', locale: 'en', slug })).entry
    const guide = await get('guide')
    const page = await get('naming')
    const edited = await world.writer().updateDraft({
      id: guide?.id ?? '',
      version: guide?.version ?? 0,
      markdown: '---\ntitle: Updated\n---\n\nRead [naming](/notes/2.x/naming/).\n',
      changeset: id,
    })
    const off = await world.writer().unpublish({ id: page?.id ?? '', changeset: id })
    const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
    const activated = await goLive(world, id)
    expect([edited.outcome, off.outcome, hrefs(read.referrers), activated.outcome]).toEqual([
      'saved',
      'unpublished',
      [['guide', ['internal-links-resolve.missing /notes/2.x/naming/']]],
      'blocked',
    ])
  })

  it('opens a public copy with a link to a private sibling and protects the copy readers follow', async () => {
    const { world } = await copyWithSibling('private')
    const sibling = await world
      .writer()
      .getEntry({ collection: 'notes@3', locale: 'en', slug: 'naming' })
    const off = await world.writer().unpublish({ id: sibling.entry?.id ?? '' })
    expect([off.outcome, off.referrers?.map(({ entry }) => entry.slug)]).toEqual([
      'blocked',
      ['guide'],
    ])
  })

  it('falls back to the next redirect by slug after a move drops the exact path', async () => {
    const world = await setUp()
    for (const path of ['one/old', 'two/old', 'three/old']) {
      await world.sql
        .prepare(
          "INSERT INTO redirects (id,site_id,collection,locale,from_slug,from_path,entry_id,created_at,updated_at) VALUES (?1,?2,'docs','en','old',?3,?4,?5,?5)",
        )
        .bind(crypto.randomUUID(), world.key, path, world.intro, NOW.toISOString())
        .run()
    }
    const context = world.reader()
    const plan = writePlan({ was: context.site, site: context.site, view: 'published' })
    const reader = plannedReading(context, {
      ...plan,
      dropped: new Set(['docs/en/path:one/old', 'docs/en/path:two/old']),
    })
    expect(
      await reader.store.redirectOf(world.key, {
        collection: 'docs',
        locale: 'en',
        slug: 'old',
        slugPath: 'one/old',
      }),
    ).toMatchObject({ exact: false, fromPath: 'three/old' })
  })

  it('shows a version only while its links and references reach versions readers can open', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    const note = await world.writer().createDraft({
      collection: 'notes@2',
      locale: 'en',
      slug: 'profundo',
      markdown: '---\ntitle: Profundo\n---\n\nSee [intro](/docs/2.x/intro/).\n',
    })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })

    const hidden = await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      visibility: 'private',
    })
    const shown = await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
    })

    expect([
      published.outcome,
      hidden.outcome,
      shown.outcome,
      (shown.problems ?? []).map(({ message }) => message),
    ]).toEqual([
      'published',
      'updated',
      'invalid',
      ['would leave notes@2/en/profundo with a reference or a link to a page readers cannot open'],
    ])
  })

  it('shows a version only while the collection its references name is open to readers', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    const linking = await world
      .writer()
      .getEntry({ collection: 'notes@2', locale: 'en', slug: 'linking' })
    const saved = await world.writer().updateDraft({
      id: linking.entry?.id ?? '',
      version: linking.entry?.version ?? 0,
      markdown: '---\ntitle: Linking\n---\n\nNo link.\n',
    })
    await world
      .writer()
      .publish({ id: linking.entry?.id ?? '', version: saved.entry?.version ?? 0 })

    const hidden = await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      visibility: 'private',
    })
    const shown = await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
    })

    expect([
      hidden.outcome,
      shown.outcome,
      (shown.problems ?? []).map(({ message }) => message),
    ]).toEqual([
      'updated',
      'invalid',
      ['would leave notes@2/en/naming with a reference or a link to a page readers cannot open'],
    ])
  })

  it('opens a version in a ChangeSet that renames the page its links reach', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    const destino = await world.writer().createDraft({
      collection: 'notes@2',
      locale: 'en',
      slug: 'destino',
      markdown: page('destino'),
    })
    const first = await world
      .writer()
      .publish({ id: destino.entry?.id ?? '', version: destino.entry?.version ?? 0 })
    const enlace = await world.writer().createDraft({
      collection: 'notes@2',
      locale: 'en',
      slug: 'enlace',
      markdown: '---\ntitle: Enlace\n---\n\nSee [destino](/notes/2.x/destino/).\n',
    })
    await world
      .writer()
      .publish({ id: enlace.entry?.id ?? '', version: enlace.entry?.version ?? 0 })
    const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
      changeset: id,
    })
    const moved = await world.writer().moveEntry({
      id: destino.entry?.id ?? '',
      version: first.entry?.version ?? 0,
      slug: 'nuevo',
      changeset: id,
    })
    const generation = await approved(world, id)

    const activated = await agent(
      await inCandidate(world.context(world.person), id),
    ).activateChangeset({ id, generation })

    expect([moved.outcome, activated.outcome]).toEqual(['moved', 'activated'])
  })

  it.each([
    ['1.x', '---\ntitle: Naming again\nsee: fresh\n---\n\nSee fresh.\n'],
    ['2.x', '---\ntitle: Naming again\n---\n\nSee [intro](/docs/2.x/intro/).\n'],
  ])(
    'opens no version in a ChangeSet that changes a page of it to reach the hidden docs %s',
    async (hidden, markdown) => {
      const world = await setUp()
      await versionedNotes(world, 'private')
      for (const slug of ['linking', 'naming']) {
        const read = await world.writer().getEntry({ collection: 'notes@2', locale: 'en', slug })
        const saved = await world.writer().updateDraft({
          id: read.entry?.id ?? '',
          version: read.entry?.version ?? 0,
          markdown: `---\ntitle: ${slug}\n---\n\nNothing.\n`,
        })
        await world
          .writer()
          .publish({ id: read.entry?.id ?? '', version: saved.entry?.version ?? 0 })
      }
      const hid = await world.writer().updateContentVersion({
        collection: 'docs',
        contentVersion: hidden,
        visibility: 'private',
      })
      const naming = await world
        .writer()
        .getEntry({ collection: 'notes@2', locale: 'en', slug: 'naming' })
      const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
      await world.writer().updateContentVersion({
        collection: 'notes',
        contentVersion: '2.x',
        visibility: 'public',
        changeset: id,
      })
      const staged = await world.writer().updateDraft({
        id: naming.entry?.id ?? '',
        version: naming.entry?.version ?? 0,
        markdown,
        changeset: id,
      })
      const generation = await approved(world, id)

      const activated = await agent(
        await inCandidate(world.context(world.person), id),
      ).activateChangeset({ id, generation })

      expect([hid.outcome, staged.outcome, activated.outcome, activated.failedEntry]).toEqual([
        'updated',
        'saved',
        'blocked',
        naming.entry?.id,
      ])
    },
  )

  it('keeps a page a link reaches through a redirect from being unpublished, though a private version routes that path', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const updated = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: Object.fromEntries(
            Object.entries(structure.definition.collections).map(([name, collection]) => [
              name,
              name.startsWith('docs') ? { ...collection, nesting: { maxDepth: 2 } } : collection,
            ]),
          ),
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
    await world.publish('docs', 'secret')
    const child = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'nested',
      markdown: page('nested'),
      parent: 'secret',
    })
    const published = await world
      .writer()
      .publish({ id: child.entry?.id ?? '', version: child.entry?.version ?? 0 })
    await linking(world, '/docs/secret/nested/')
    const moved = await world.writer().moveEntry({
      id: child.entry?.id ?? '',
      version: published.entry?.version ?? 0,
      slug: 'renamed',
      parent: null,
    })
    if (CREATE === undefined) throw new Error('no create_content_version')
    const made = await invoke(
      handlers,
      CREATE,
      CREATE.input.parse({
        collection: 'docs',
        key: 'secret',
        mode: 'empty',
        visibility: 'private',
      }),
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })

    const off = await world.writer().unpublish({ id: child.entry?.id ?? '' })

    expect([
      updated.outcome,
      published.outcome,
      moved.outcome,
      made,
      off.outcome,
      hrefs(off.referrers),
    ]).toMatchObject([
      'updated',
      'published',
      'moved',
      { outcome: 'updated' },
      'blocked',
      [['linked', ['internal-links-resolve.missing /docs/secret/nested/']]],
    ])
  })

  it('takes a page off in a ChangeSet that hides its version only while no page readers open answers its links', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const updated = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          locales: ['en', 'es'],
          localeFallbacks: { es: ['en'] },
          collections: Object.fromEntries(
            Object.entries(structure.definition.collections).map(([name, collection]) => [
              name,
              {
                ...collection,
                routes: {
                  ...collection.routes,
                  es: `/es${String(collection.routes['en'])}`,
                },
              },
            ]),
          ),
        },
      },
      world.context(),
    )
    if (updated.outcome !== 'updated') throw new Error(JSON.stringify(updated))
    await world.registry.refresh(env.DB, { force: true })
    const spanish = await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'es',
      slug: 'intro',
      markdown: page('intro es'),
    })
    const published = await world
      .writer()
      .publish({ id: spanish.entry?.id ?? '', version: spanish.entry?.version ?? 0 })
    await linking(world, '/es/docs/2.x/intro/')
    const id = (await world.writer().createChangeset({ title: 'Hide 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      visibility: 'private',
      changeset: id,
    })
    const retired = await world.writer().unpublish({ id: spanish.entry?.id ?? '', changeset: id })
    const generation = await approved(world, id)

    const activated = await agent(
      await inCandidate(world.context(world.person), id),
    ).activateChangeset({ id, generation })

    expect([updated, published.outcome, retired.outcome, activated.outcome]).toMatchObject([
      { outcome: 'updated' },
      'published',
      'unpublished',
      'blocked',
    ])
  })

  const goLive = async (world: World, id: string) => {
    const generation = await approved(world, id)
    return agent(await inCandidate(world.context(world.person), id)).activateChangeset({
      id,
      generation,
    })
  }

  const note = async (world: World, collection: string, slug: string, markdown: string) => {
    const created = await world.writer().createDraft({ collection, locale: 'en', slug, markdown })
    const published = await world
      .writer()
      .publish({ id: created.entry?.id ?? '', version: created.entry?.version ?? 0 })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    return { id: created.entry?.id ?? '', version: published.entry?.version ?? 0 }
  }

  it('opens no version in a ChangeSet that adds a page to it whose link readers cannot follow, and get_changeset names it', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      visibility: 'private',
    })
    const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
      changeset: id,
    })
    const added = await world.writer().createDraft({
      collection: 'notes@2',
      locale: 'en',
      slug: 'nueva',
      markdown: '---\ntitle: Nueva\n---\n\nSee [intro](/docs/2.x/intro/).\n',
      changeset: id,
    })
    const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })

    const activated = await goLive(world, id)

    expect([
      added.outcome,
      hrefs(read.referrers),
      activated.outcome,
      activated.failedEntry,
    ]).toEqual([
      'saved',
      [['nueva', ['internal-links-resolve.missing /docs/2.x/intro/']]],
      'blocked',
      added.entry?.id,
    ])
  })

  it('keeps a ChangeSet from going live that takes a page off past a promotion that writes no redirect', async () => {
    const world = await setUp()
    await linking(world, '/docs/setup/')
    const { id } = await promotion(world)
    const [setup] = await world.rows(
      "SELECT id FROM entries WHERE collection = 'docs' AND slug = 'setup'",
    )
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      visibility: 'unlisted',
      changeset: id,
    })
    const retired = await world.writer().unpublish({ id: String(setup?.['id']), changeset: id })

    const activated = await goLive(world, id)

    expect([retired.outcome, activated.outcome]).toEqual(['unpublished', 'blocked'])
  })

  it('opens no version in a ChangeSet whose new page moves away from the path a link reaches', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    const viejo = await note(
      world,
      'notes@2',
      'viejo',
      '---\ntitle: Viejo\n---\n\nSee [old](/docs/only-old/).\n',
    )
    const renamed = await world.writer().moveEntry({ id: world.onlyOld, version: 2, slug: 'old' })
    const off = await world.writer().unpublish({ id: world.onlyOld })
    const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
      changeset: id,
    })
    const born = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'only-old',
      markdown: page('only-old again'),
      changeset: id,
    })
    const moved = await world.writer().moveEntry({
      id: born.entry?.id ?? '',
      version: born.entry?.version ?? 0,
      slug: 'newer',
      changeset: id,
    })

    const activated = await goLive(world, id)

    expect([renamed.outcome, off.outcome, moved.outcome, activated]).toMatchObject([
      'moved',
      'unpublished',
      'moved',
      { outcome: 'blocked', failedEntry: viejo.id },
    ])
  })

  it('shows a version again only while what its pages link to or name stays published', async () => {
    const world = await setUp()
    const { fresh } = await versionedNotes(world, 'private')
    const saved = await handlers.get_structure({}, world.context())
    const { 'notes@2': _gone, ...collections } = saved.definition.collections
    const notes = saved.definition.contentVersions?.['notes']
    if (notes === undefined) throw new Error('no notes versions')
    const { 'notes@2': _version, ...versions } = notes.versions
    const removed = await handlers.update_site(
      {
        version: saved.version,
        confirm: true,
        definition: {
          ...saved.definition,
          collections,
          contentVersions: { ...saved.definition.contentVersions, notes: { ...notes, versions } },
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
    const off = await world.writer().unpublish({ id: fresh })
    const current = await handlers.get_structure({}, world.context())
    const second = notes.versions['notes@2']
    if (second === undefined) throw new Error('no notes@2')

    const back = await handlers.update_site(
      {
        version: current.version,
        confirm: true,
        definition: {
          ...saved.definition,
          contentVersions: {
            ...saved.definition.contentVersions,
            notes: {
              ...notes,
              versions: { ...notes.versions, 'notes@2': { ...second, visibility: 'public' } },
            },
          },
        },
      },
      world.context(),
    )

    expect([removed.outcome, off.outcome, back.outcome]).toEqual([
      'updated',
      'unpublished',
      'invalid',
    ])
  })

  it('opens a version in a ChangeSet that deletes the version its pages link to, by the redirect it writes', async () => {
    const world = await setUp()
    await versionedNotes(world, 'private')
    await note(
      world,
      'notes@2',
      'profundo',
      '---\ntitle: Profundo\n---\n\nSee [intro](/docs/2.x/intro/).\n',
    )
    const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
      changeset: id,
    })
    const deleted = await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '/docs/intro/',
      changeset: id,
    })

    const activated = await goLive(world, id)

    expect([deleted.outcome, activated.outcome]).toEqual(['recorded', 'activated'])
  })

  it('takes a page off in a promotion that puts a redirect over a dead one at its path', async () => {
    const world = await setUp()
    await linking(world, '/docs/setup/')
    const dead = await note(world, 'docs@2', 'setup', page('setup in 2.x'))
    await world.writer().moveEntry({ id: dead.id, version: dead.version, slug: 'other' })
    await world.writer().unpublish({ id: dead.id })
    const { id } = await promotion(world)
    const [setup] = await world.rows(
      "SELECT id FROM entries WHERE collection = 'docs' AND slug = 'setup'",
    )
    const retired = await world.writer().unpublish({ id: String(setup?.['id']), changeset: id })

    const activated = await goLive(world, id)

    expect([retired.outcome, activated.outcome]).toEqual(['unpublished', 'activated'])
  })

  const nested = async (world: World) => {
    const structure = await handlers.get_structure({}, world.context())
    await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: Object.fromEntries(
            Object.entries(structure.definition.collections).map(([name, collection]) => [
              name,
              name.startsWith('docs') ? { ...collection, nesting: { maxDepth: 2 } } : collection,
            ]),
          ),
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
  }

  const redirected = async (world: World, collection: string, path: string) =>
    (
      await world.rows(
        'SELECT entry_id AS entry FROM redirects WHERE collection = ?1 AND from_path = ?2',
        collection,
        path,
      )
    ).map((row) => row['entry'])

  it('sends a path a promotion leaves to the page a deletion in the same ChangeSet sends its version to', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const deleted = await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      redirectTo: '/docs/2.x/intro/',
      changeset: id,
    })

    const activated = await goLive(world, id)

    expect([
      deleted.outcome,
      activated.outcome,
      await redirected(world, 'docs@2', 'only-old'),
    ]).toEqual(['recorded', 'activated', [world.copied['intro']]])
  })

  const versionOf = async (world: World, id: string) =>
    Number((await world.rows('SELECT version FROM entries WHERE id = ?1', id))[0]?.['version'])

  it('keeps the redirect a page of the new default leaves where it moves in the ChangeSet that promotes it, though it was taken off', async () => {
    const world = await setUp()
    const other = await note(world, 'docs@2', 'only-old', page('only-old, another page in 2.x'))
    await world.writer().unpublish({ id: other.id })
    const { id } = await promotion(world)
    const revised = await world.writer().updateDraft({
      id: other.id,
      version: await versionOf(world, other.id),
      markdown: page('only-old, back in 2.x'),
      changeset: id,
    })
    const moved = await world.writer().moveEntry({
      id: other.id,
      version: revised.entry?.version ?? 0,
      slug: 'renamed',
      changeset: id,
    })

    const activated = await goLive(world, id)

    expect([
      moved.outcome,
      activated.outcome,
      await redirected(world, 'docs@2', 'only-old'),
    ]).toEqual(['moved', 'activated', [other.id]])
  })

  it('sends to the old default a path of it whose redirect a move of the ChangeSet that promotes takes', async () => {
    const world = await setUp()
    const other = await note(world, 'docs@2', 'only-old', page('only-old, another page in 2.x'))
    await world.writer().moveEntry({ id: other.id, version: other.version, slug: 'elsewhere' })
    const { id } = await promotion(world)
    const intro = world.copied['intro'] ?? ''
    const moved = await world.writer().moveEntry({
      id: intro,
      version: await versionOf(world, intro),
      slug: 'only-old',
      changeset: id,
    })
    const off = await world.writer().unpublish({ id: intro, changeset: id })

    const activated = await goLive(world, id)

    expect([
      moved.outcome,
      off.outcome,
      activated.outcome,
      await redirected(world, 'docs@2', 'only-old'),
    ]).toEqual(['moved', 'unpublished', 'activated', [world.onlyOld]])
  })

  it('opens no version in a ChangeSet whose rename takes the redirect a link of it follows', async () => {
    const world = await setUp()
    await nested(world)
    await versionedNotes(world, 'private')
    await world.publish('docs', 'a')
    await world.publish('docs', 'b')
    const child = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'old',
      markdown: page('old'),
      parent: 'a',
    })
    const shown = await world
      .writer()
      .publish({ id: child.entry?.id ?? '', version: child.entry?.version ?? 0 })
    const linked = await note(
      world,
      'notes@2',
      'enlazada',
      '---\ntitle: Enlazada\n---\n\nSee [old](/docs/a/old/).\n',
    )
    const away = await world.writer().moveEntry({
      id: child.entry?.id ?? '',
      version: shown.entry?.version ?? 0,
      slug: 'away',
      parent: null,
    })
    const id = (await world.writer().createChangeset({ title: 'Notes 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'notes',
      contentVersion: '2.x',
      visibility: 'public',
      changeset: id,
    })
    await world.publish('docs', 'spare')
    const fresh = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'spare' })
    const taken = await world.writer().moveEntry({
      id: fresh.entry?.id ?? '',
      version: fresh.entry?.version ?? 0,
      slug: 'old',
      parent: 'b',
      changeset: id,
    })
    const off = await world.writer().unpublish({ id: fresh.entry?.id ?? '', changeset: id })

    const activated = await goLive(world, id)

    expect([away.outcome, taken.outcome, off.outcome, activated]).toMatchObject([
      'moved',
      'moved',
      'unpublished',
      { outcome: 'blocked', failedEntry: linked.id },
    ])
  })

  it('activates no ChangeSet whose move of a draft takes the redirect a link of a published page follows', async () => {
    const world = await setUp()
    await nested(world)
    await world.publish('docs', 'a')
    await world.publish('docs', 'b')
    const child = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'old',
      markdown: page('old'),
      parent: 'a',
    })
    const shown = await world
      .writer()
      .publish({ id: child.entry?.id ?? '', version: child.entry?.version ?? 0 })
    await linking(world, '/docs/a/old/')
    const [linked] = await world.rows(
      "SELECT id FROM entries WHERE collection = 'notes' AND slug = 'linked'",
    )
    const away = await world.writer().moveEntry({
      id: child.entry?.id ?? '',
      version: shown.entry?.version ?? 0,
      slug: 'away',
      parent: null,
    })
    await world
      .writer()
      .createDraft({ collection: 'docs', locale: 'en', slug: 'spare', markdown: page('spare') })
    const id = (await world.writer().createChangeset({ title: 'Spare' })).changeset.id
    const fresh = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'spare' })
    const taken = await world.writer().moveEntry({
      id: fresh.entry?.id ?? '',
      version: fresh.entry?.version ?? 0,
      slug: 'old',
      parent: 'b',
      changeset: id,
    })

    const activated = await goLive(world, id)

    expect([away.outcome, taken.outcome, activated]).toMatchObject([
      'moved',
      'moved',
      { outcome: 'blocked', failedEntry: linked?.['id'] },
    ])
  })

  it('sends to the old default a path of it whose redirect a later move of the ChangeSet that promotes takes', async () => {
    const world = await setUp()
    const other = await note(world, 'docs@2', 'only-old', page('only-old, another page in 2.x'))
    const { id } = await promotion(world)
    const away = await world
      .writer()
      .moveEntry({ id: other.id, version: other.version, slug: 'away', changeset: id })
    const spare = await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug: 'spare',
      markdown: page('spare'),
    })
    const taken = await world.writer().moveEntry({
      id: spare.entry?.id ?? '',
      version: spare.entry?.version ?? 0,
      slug: 'only-old',
      changeset: id,
    })

    const activated = await goLive(world, id)

    expect([
      away.outcome,
      taken.outcome,
      activated.outcome,
      await redirected(world, 'docs@2', 'only-old'),
    ]).toEqual(['moved', 'moved', 'activated', [world.onlyOld]])
  })

  it('keeps the warning and the error of one note across both referrer passes', async () => {
    const world = await setUp()
    await linking(world, '/docs/1.x/fresh/', true)
    const { id } = await promotion(world)
    const fresh = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'fresh' })
    await world.writer().unpublish({ id: fresh.entry?.id ?? '', changeset: id })
    const preview = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
    expect(preview.referrers).toMatchObject([
      {
        entry: { slug: 'linked' },
        verdict: {
          ok: false,
          errors: [{ path: '/frontmatter/see' }],
          warnings: [{ path: '/body' }],
        },
      },
    ])
  })

  it('keeps a historical redirect of the outgoing default after promotion', async () => {
    const world = await setUp()
    const target = await world.publish('docs', 'historical')
    await world.writer().moveEntry({ id: target, version: 2, slug: 'current' })
    const { id } = await promotion(world)
    const live = await goLive(world, id)
    expect([live.outcome, await redirected(world, 'docs@2', 'historical')]).toEqual([
      'activated',
      [target],
    ])
  })

  const linkedTo = async (world: World, href: string) => {
    await linking(world, href)
    const [linked] = await world.rows(
      "SELECT id FROM entries WHERE collection = 'notes' AND slug = 'linked'",
    )
    return String(linked?.['id'])
  }

  it('activates no ChangeSet whose later move takes the redirect its rename leaves a link of a published page', async () => {
    const world = await setUp()
    const linked = await linkedTo(world, '/docs/fresh/')
    const fresh = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'fresh' })
    const id = (await world.writer().createChangeset({ title: 'Fresh' })).changeset.id
    const away = await world.writer().moveEntry({
      id: fresh.entry?.id ?? '',
      version: fresh.entry?.version ?? 0,
      slug: 'away',
      changeset: id,
    })
    const spare = await world.writer().createDraft({
      collection: 'docs',
      locale: 'en',
      slug: 'spare',
      markdown: page('spare'),
    })
    const taken = await world.writer().moveEntry({
      id: spare.entry?.id ?? '',
      version: spare.entry?.version ?? 0,
      slug: 'fresh',
      changeset: id,
    })

    const preview = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
    const activated = await goLive(world, id)
    expect(preview.referrers).toMatchObject([{ entry: { id: linked }, verdict: { ok: false } }])

    expect([away.outcome, taken.outcome, activated]).toMatchObject([
      'moved',
      'moved',
      { outcome: 'blocked', failedEntry: linked },
    ])
  })

  it('blocks a direct draft move that would remove a published redirect', async () => {
    const world = await setUp()
    const linked = await linkedTo(world, '/docs/fresh/')
    const fresh = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'fresh' })
    await world
      .writer()
      .moveEntry({ id: fresh.entry?.id ?? '', version: fresh.entry?.version ?? 0, slug: 'away' })
    const spare = await world
      .writer()
      .createDraft({ collection: 'docs', locale: 'en', slug: 'spare', markdown: page('spare') })
    const moved = await world
      .writer()
      .moveEntry({ id: spare.entry?.id ?? '', version: spare.entry?.version ?? 0, slug: 'fresh' })
    expect(moved).toMatchObject({ outcome: 'blocked', referrers: [{ entry: { id: linked } }] })
  })

  it.each([{ slug: 'nuevo' }, { parent: 'folder' }])(
    'blocks a ChangeSet move %j that overwrites a published redirect',
    async (destination) => {
      const world = await setUp()
      await nested(world)
      await world.publish('docs', 'folder')
      const linked = await linkedTo(world, '/docs/fresh/')
      const fresh = await world
        .writer()
        .getEntry({ collection: 'docs', locale: 'en', slug: 'fresh' })
      const renamed = await world.writer().moveEntry({
        id: fresh.entry?.id ?? '',
        version: fresh.entry?.version ?? 0,
        slug: 'cobros',
      })
      const again = await world.publish('docs', 'fresh')
      const off = await world.writer().unpublish({ id: again })
      const id = (await world.writer().createChangeset({ title: 'Again' })).changeset.id
      const moved = await world.writer().moveEntry({
        id: again,
        version: await versionOf(world, again),
        ...destination,
        changeset: id,
      })

      const activated = await goLive(world, id)

      expect([renamed.outcome, off.outcome, moved.outcome, activated]).toMatchObject([
        'moved',
        'unpublished',
        'moved',
        { outcome: 'blocked', failedEntry: linked },
      ])
    },
  )

  it('deletes no version once the site published anything since its redirects were planned', async () => {
    let race: (() => Promise<unknown>) | null = null
    const world = await setUp((store) => ({
      ...store,
      redirectPlan: async (...args) => {
        const planned = await store.redirectPlan(...args)
        const run = race
        race = null
        await run?.()
        return planned
      },
    }))
    race = () => note(world, 'docs@2', 'late', page('late in 2.x'))

    const deleted = await world
      .writer()
      .deleteContentVersion({ collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' })

    expect([deleted.outcome, await redirected(world, 'docs@2', 'late')]).toEqual(['conflict', []])
  })

  it.each([
    [
      'promotes a version and takes a page off',
      async (world: World) => {
        await linking(world, '/docs/setup/')
        const { id } = await promotion(world)
        const [setup] = await world.rows(
          "SELECT id FROM entries WHERE collection = 'docs' AND slug = 'setup'",
        )
        await world.writer().unpublish({ id: String(setup?.['id']), changeset: id })
        return id
      },
    ],
    [
      'deletes a version',
      async (world: World) => {
        const id = (await world.writer().createChangeset({ title: 'Delete 2.x' })).changeset.id
        await world.writer().deleteContentVersion({
          collection: 'docs',
          contentVersion: '2.x',
          redirectTo: '/docs/intro/',
          changeset: id,
        })
        return id
      },
    ],
    [
      'renames a page with a child',
      async (world: World) => {
        await nested(world)
        const before = await world.publish('docs', 'start')
        const kid = await world.writer().createDraft({
          collection: 'docs',
          locale: 'en',
          slug: 'child',
          markdown: page('child'),
          parent: 'start',
        })
        await world.writer().publish({ id: kid.entry?.id ?? '', version: kid.entry?.version ?? 0 })
        await world.writer().moveEntry({ id: kid.entry?.id ?? '', version: 2, slug: 'kid' })
        await world.writer().moveEntry({ id: before, version: 2, slug: 'begin' })
        const id = (await world.writer().createChangeset({ title: 'Rename' })).changeset.id
        const intro = await world
          .writer()
          .getEntry({ collection: 'docs', locale: 'en', slug: 'intro' })
        await world.writer().moveEntry({
          id: world.intro,
          version: intro.entry?.version ?? 0,
          slug: 'start',
          changeset: id,
        })
        const child = await world.writer().createDraft({
          collection: 'docs',
          locale: 'en',
          slug: 'child',
          markdown: page('child'),
          parent: 'intro',
        })
        await world
          .writer()
          .publish({ id: child.entry?.id ?? '', version: child.entry?.version ?? 0 })
        return id
      },
    ],
  ])('writes the redirects its checks read, in a ChangeSet that %s', async (_, stage) => {
    const world = await setUp()
    const id = await stage(world)
    const context = await inCandidate(world.context(world.person), id)
    const generation = await generationOf(context, id)
    if (generation === null) throw new Error('no generation')
    const plan = await changesetPlan(context, id, generation, NOW.toISOString())
    const stored =
      'SELECT collection, locale, from_path AS path, from_slug AS slug, entry_id AS entry FROM redirects ORDER BY 1, 2, 3'
    const before = await world.rows(stored)

    const activated = await goLive(world, id)

    const after = await world.rows(stored)
    const key = (row: Record<string, unknown>) =>
      `${String(row['collection'])}/${String(row['locale'])}/${String(row['path'])}`
    const was = new Map(before.map((row) => [key(row), row['entry']]))
    const written = after
      .filter((row) => was.get(key(row)) !== row['entry'])
      .map((row) => `${key(row)} ${String(row['entry'])}`)
    const assumed = [...(plan?.redirects ?? new Map())].map(
      ([path, { entryId }]) => [path, plan?.retargets.get(entryId) ?? entryId] as const,
    )
    const retargeted = before
      .filter((row) => plan?.retargets.has(String(row['entry'])) === true)
      .map((row) => [key(row), plan?.retargets.get(String(row['entry']))] as const)
    const planned = [...new Map([...retargeted, ...assumed])]
      .filter(([path, entry]) => was.get(path) !== entry)
      .map(([path, entry]) => `${path} ${String(entry)}`)

    const kept = new Set(after.map(key))
    const place = (row: Record<string, unknown>) =>
      `${String(row['collection'])}/${String(row['locale'])}/`
    const removed = before.filter((row) => !kept.has(key(row))).map(key)
    const dropped = before
      .filter(
        (row) =>
          !planned.some((line) => line.startsWith(`${key(row)} `)) &&
          (plan?.dropped.has(`${place(row)}path:${String(row['path'])}`) === true ||
            plan?.dropped.has(`${place(row)}slug:${String(row['slug'])}`) === true),
      )
      .map(key)

    expect(activated.outcome).toBe('activated')
    expect(assumed.length).toBeGreaterThan(0)
    expect(written.toSorted((x, y) => x.localeCompare(y))).toEqual(
      planned.toSorted((x, y) => x.localeCompare(y)),
    )
    expect(removed.toSorted((x, y) => x.localeCompare(y))).toEqual(
      dropped.toSorted((x, y) => x.localeCompare(y)),
    )
  })

  it.each([
    ['link', 'naming'],
    ['reference', 'linking'],
  ])(
    'deletes a copy that would show a page whose %s reaches what readers cannot open',
    async (_, other) => {
      const world = await setUp()
      const { fresh } = await versionedNotes(world, 'private')
      const [quiet] = await world.rows(
        "SELECT id FROM entries WHERE collection = 'notes@2' AND slug = ?1",
        other,
      )
      const hushed = await world.writer().unpublish({ id: String(quiet?.['id']) })
      await world.writer().unpublish({ id: fresh })
      if (CREATE === undefined) throw new Error('no create_content_version')

      const started = await invoke(
        handlers,
        CREATE,
        CREATE.input.parse({
          collection: 'notes',
          key: '3.x',
          from: '2.x',
          mode: 'published',
          visibility: 'public',
        }),
        world.context(undefined, true),
      )
      const stub = env.SITES.get(env.SITES.idFromName(world.key))
      while (
        (await runInDurableObject(stub, (_: SiteStore, state) =>
          jobStep(state.storage, env.DB, NOW),
        )) !== null
      );
      const jobs = await world.rows(
        "SELECT j.state, j.failure, o.state AS receipt FROM jobs AS j JOIN operations AS o ON o.id = j.operation_id WHERE j.kind = 'content_version_copy' AND j.target = 'notes@3'",
      )
      const structure = await handlers.get_structure({}, world.context())

      expect([
        hushed.outcome,
        structure.definition.contentVersions?.['notes']?.versions['notes@3']?.state,
      ]).toEqual(['unpublished', 'deleted'])
      expect([started, jobs]).toMatchObject([
        { outcome: 'preparing' },
        [
          {
            state: 'failed',
            failure:
              'The copy would show readers a page whose reference or link reaches no page they can open.',
            receipt: 'failed',
          },
        ],
      ])
    },
  )

  it.each(['intro', 'fresh', 'setup'])(
    'takes %s off in a ChangeSet that promotes a version where the same path reaches another page',
    async (slug) => {
      const world = await setUp()
      await linking(world, `/docs/${slug}/`)
      const { id } = await promotion(world)
      const [page] = await world.rows(
        "SELECT id FROM entries WHERE collection = 'docs' AND slug = ?1",
        slug,
      )
      const retired = await world.writer().unpublish({ id: String(page?.['id']), changeset: id })
      const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
      const generation = await approved(world, id)

      const activated = await agent(
        await inCandidate(world.context(world.person), id),
      ).activateChangeset({ id, generation })

      expect([retired.outcome, read.referrers, activated.outcome]).toEqual([
        'unpublished',
        [],
        'activated',
      ])
    },
  )

  it('judges a link of a page a ChangeSet changes by the other paths of a version too', async () => {
    const world = await setUp()
    await linking(world, '/docs/1.x/only-old/')
    const id = (await world.writer().createChangeset({ title: 'Edit and retire' })).changeset.id
    await world.writer().unpublish({ id: world.onlyOld, changeset: id })
    const note = await world
      .writer()
      .getEntry({ collection: 'notes', locale: 'en', slug: 'linked', changeset: id })

    await world.writer().updateDraft({
      id: note.entry?.id ?? '',
      version: note.entry?.version ?? 0,
      markdown: '---\ntitle: Linked again\n---\n\nRead [the old page](/docs/1.x/only-old/).\n',
      changeset: id,
    })

    const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })

    expect(read.items?.map(({ entry, checks }) => [entry.slug, checks])).toEqual([
      ['linked', { errors: 1, warnings: 0 }],
      ['only-old', null],
    ])
  })

  it('judges a rename again by the definition that a change made while it was written', async () => {
    const race: { run: (() => Promise<unknown>) | null } = { run: null }
    const world = await setUp((store) => ({
      ...store,
      moveEntry: async (...args) => {
        const run = race.run
        race.run = null
        await run?.()
        return store.moveEntry(...args)
      },
    }))
    const structure = await handlers.get_structure({}, world.context())
    const notes = structure.definition.collections['notes']
    if (notes === undefined) throw new Error('no notes')
    const plain = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: { ...structure.definition.collections, notes: { ...notes, rules: [] } },
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'naming',
      markdown: '---\ntitle: Naming\nsee: only-old\n---\n\nSee it.\n',
    })
    await world.writer().publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    race.run = async () => {
      const now = await handlers.get_structure({}, world.context())
      return handlers.update_site(
        { version: now.version, confirm: true, definition: structure.definition },
        world.context(),
      )
    }

    const renamed = await world
      .writer()
      .moveEntry({ id: world.onlyOld, version: 2, slug: 'only-renamed' })

    expect([
      plain.outcome,
      renamed.outcome,
      renamed.referrers?.map(({ entry }) => entry.slug),
      race.run,
    ]).toEqual(['updated', 'blocked', ['naming'], null])
  })

  it('unpublishes and moves the default past published pages of a deleted version that need what goes, reading none', async () => {
    const read: string[] = []
    const world = await setUp(reading(read))
    const structure = await handlers.get_structure({}, world.context())
    const docs = structure.definition.contentVersions?.['docs']
    const plain = structure.definition.collections['notes']
    if (docs === undefined || plain === undefined) throw new Error('no docs versions or notes')
    const notes = {
      ...plain,
      routes: { en: '/notes/:contentVersion/:slug/' },
      rules: [
        ...(plain.rules ?? []),
        { rule: 'internal-links-resolve', severity: 'error' as const, params: {} },
      ],
    }
    const first = docs.versions['docs']
    const second = docs.versions['docs@2']
    if (first === undefined || second === undefined) throw new Error('no versions to copy')
    const versioned = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: { ...structure.definition.collections, notes, 'notes@2': notes },
          contentVersions: {
            ...structure.definition.contentVersions,
            notes: {
              ...docs,
              aliases: { stable: first.key },
              versions: {
                notes: { ...first, state: 'ready' },
                'notes@2': { ...second, state: 'ready' },
              },
            },
          },
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
    const outcomes = new Set<string>()
    const publishNote = async (slug: string, markdown: string) => {
      await world.publish('notes', slug)
      const note = await world
        .writer()
        .createDraft({ collection: 'notes@2', locale: 'en', slug, markdown })
      const published = await world
        .writer()
        .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
      outcomes.add(published.outcome)
    }
    for (const index of Array.from({ length: 21 }, (_, at) => at)) {
      await publishNote(`note-${index}`, '---\ntitle: Note\nsee: only-old\n---\n\nA note.\n')
    }
    await publishNote('other', '---\ntitle: Other\n---\n\nSee [fresh](/docs/fresh/).\n')
    const deleted = await handlers.delete_content_version(
      { collection: 'notes', contentVersion: second.key, redirectTo: first.key },
      world.context(world.person),
    )
    await world.registry.refresh(env.DB, { force: true })
    const [fresh] = await world.rows(
      "SELECT id FROM entries WHERE collection = 'docs' AND slug = 'fresh'",
    )
    read.length = 0

    const off = await world.writer().unpublish({ id: String(fresh?.['id']) })
    const moved = await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })

    expect([
      versioned.outcome,
      [...outcomes],
      deleted.outcome,
      off.outcome,
      moved.outcome,
      read,
    ]).toEqual(['updated', ['published'], 'updated', 'unpublished', 'updated', []])
  })

  it('moves the default past pages whose references were already broken, to their own version or one named', async () => {
    const world = await setUp()
    const publishDraft = async (collection: string, slug: string, markdown: string) => {
      const draft = await world.writer().createDraft({ collection, locale: 'en', slug, markdown })
      return world
        .writer()
        .publish({ id: draft.entry?.id ?? '', version: draft.entry?.version ?? 0 })
    }
    const pointer = await publishDraft(
      'docs@2',
      'pointer',
      '---\ntitle: Pointer\nsee: only-old\n---\n\nA pointer.\n',
    )
    const structure = await handlers.get_structure({}, world.context())
    const second = structure.definition.collections['docs@2']
    if (second === undefined) throw new Error('no docs@2')
    const ruled = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            'docs@2': {
              ...second,
              schema: {
                type: 'object',
                properties: { title: { type: 'string' }, by: { type: 'string' } },
                required: ['extra'],
              },
              rules: [
                ...(second.rules ?? []),
                {
                  id: 'see',
                  rule: 'reference',
                  severity: 'error',
                  params: { field: 'see', collection: 'docs' },
                },
              ],
            },
          },
        },
      },
      world.context(),
    )

    const moved = await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })

    expect([pointer.outcome, ruled.outcome, moved.outcome]).toEqual([
      'published',
      'updated',
      'updated',
    ])
  })

  it('moves two defaults at once past a page that warns of one and was already broken to its own version', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const docs = structure.definition.contentVersions?.['docs']
    const plain = structure.definition.collections['notes']
    const second = structure.definition.collections['docs@2']
    if (docs === undefined || plain === undefined || second === undefined) {
      throw new Error('no docs versions, notes or docs@2')
    }
    const notes = { ...plain, routes: { en: '/notes/:contentVersion/:slug/' } }
    const first = docs.versions['docs']
    const next = docs.versions['docs@2']
    if (first === undefined || next === undefined) throw new Error('no versions to copy')
    const warned = {
      ...second,
      rules: [
        {
          rule: 'reference',
          severity: 'warning' as const,
          params: { field: 'by', collection: 'notes' },
        },
      ],
    }
    const family = (stable: string) => ({
      ...docs,
      aliases: { stable },
      versions: {
        notes: { ...first, state: 'ready' as const },
        'notes@2': { ...next, state: 'ready' as const },
      },
    })
    const versioned = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            notes,
            'notes@2': notes,
            'docs@2': warned,
          },
          contentVersions: { ...structure.definition.contentVersions, notes: family(first.key) },
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
    await world.publish('notes', 'ada')
    const draft = await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug: 'pointer',
      markdown: '---\ntitle: Pointer\nby: ada\nsee: only-old\n---\n\nA pointer.\n',
    })
    const pointer = await world
      .writer()
      .publish({ id: draft.entry?.id ?? '', version: draft.entry?.version ?? 0 })
    const current = await handlers.get_structure({}, world.context())

    const moved = await handlers.update_site(
      {
        version: current.version,
        confirm: true,
        definition: {
          ...current.definition,
          collections: {
            ...current.definition.collections,
            'docs@2': {
              ...warned,
              rules: [
                ...warned.rules,
                {
                  id: 'see',
                  rule: 'reference',
                  severity: 'error',
                  params: { field: 'see', collection: 'docs' },
                },
              ],
            },
          },
          contentVersions: {
            ...current.definition.contentVersions,
            docs: { ...docs, aliases: { stable: next.key } },
            notes: family(next.key),
          },
        },
      },
      world.context(),
    )

    expect([versioned.outcome, pointer.outcome, moved.outcome]).toEqual([
      'updated',
      'published',
      'updated',
    ])
  })

  it('unpublishes a page that references itself, and one whose referrer the ChangeSet fixes', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const notes = structure.definition.collections['notes']
    if (notes === undefined) throw new Error('no notes')
    await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            notes: {
              ...notes,
              schema: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  see: { type: 'string' },
                  again: { type: 'string' },
                },
              },
              rules: [
                ...(notes.rules ?? []),
                {
                  id: 'again',
                  rule: 'reference',
                  severity: 'error',
                  params: { field: 'again', collection: 'notes' },
                },
              ],
            },
          },
        },
      },
      world.context(),
    )
    const loop = await world.publish('notes', 'loop')
    const again = await world.writer().updateDraft({
      id: loop,
      version: 2,
      markdown: '---\ntitle: Loop\nagain: "lo\\x6fp"\n---\n\nA loop.\n',
    })
    const looped = await world.writer().publish({ id: loop, version: again.entry?.version ?? 0 })
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'note',
      markdown: '---\ntitle: Note\nsee: only-old\n---\n\nA note.\n',
    })
    const published = await world
      .writer()
      .publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const off = await world.writer().unpublish({ id: loop })
    const id = (await world.writer().createChangeset({ title: 'Retire only-old' })).changeset.id
    const fixed = await world.writer().updateDraft({
      id: note.entry?.id ?? '',
      version: published.entry?.version ?? 0,
      markdown: '---\ntitle: Note\n---\n\nA note.\n',
      changeset: id,
    })
    const retired = await world.writer().unpublish({ id: world.onlyOld, changeset: id })
    const generation = await approved(world, id)

    const activated = await world.approver().activateChangeset({ id, generation })

    expect([
      looped.outcome,
      fixed.outcome,
      retired.outcome,
      off.outcome,
      activated.outcome,
    ]).toEqual(['published', 'saved', 'unpublished', 'unpublished', 'activated'])
  })

  it('moves the default and unpublishes past a page that names the slug only in its text, whatever its collection asks', async () => {
    const world = await setUp()
    const note = await world.writer().createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'note',
      markdown: '---\ntitle: Note\n---\n\nSee only-old.\n',
    })
    await world.writer().publish({ id: note.entry?.id ?? '', version: note.entry?.version ?? 0 })
    const structure = await handlers.get_structure({}, world.context())
    const notes = structure.definition.collections['notes']
    if (notes === undefined) throw new Error('no notes')
    const required = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            notes: {
              ...notes,
              schema: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  see: { type: 'string' },
                  extra: { type: 'string' },
                },
                required: ['extra'],
              },
            },
          },
        },
      },
      world.context(),
    )

    const moved = await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'stable', contentVersion: '2.x' })

    const off = await world.writer().unpublish({ id: world.onlyOld })

    expect([required.outcome, moved.outcome, off.outcome]).toEqual([
      'updated',
      'updated',
      'unpublished',
    ])
  })

  it('keeps a page of the default from being unpublished while a link reaches it by the path of its version', async () => {
    const world = await setUp()
    await linking(world, '/docs/1.x/only-old/')

    const off = await world.writer().unpublish({ id: world.onlyOld })

    expect([off.outcome, hrefs(off.referrers)]).toEqual([
      'blocked',
      [['linked', ['internal-links-resolve.unpublished /docs/1.x/only-old/']]],
    ])
  })

  it('keeps a ChangeSet that promotes a version and unpublishes the page a link reaches by its clean path from going live', async () => {
    const world = await setUp()
    await linking(world, '/docs/only-old/')
    const { id } = await promotion(world)
    const retired = await world.writer().unpublish({ id: world.onlyOld, changeset: id })
    const read = await agent(await inCandidate(world.context(), id)).getChangeset({ id })
    const generation = await approved(world, id)

    const activated = await agent(
      await inCandidate(world.context(world.person), id),
    ).activateChangeset({ id, generation })

    expect([
      retired.outcome,
      hrefs(read.referrers),
      activated.outcome,
      defaultOf(world).stable,
    ]).toEqual([
      'unpublished',
      [['linked', ['internal-links-resolve.unpublished /docs/only-old/']]],
      'blocked',
      'docs',
    ])
  })

  it('records the move of an alias and the state of a version, which get_changeset lists, without changing the site', async () => {
    const world = await setUp()
    const before = await world.writer().createChangeset({ title: 'Promote 2.x' })
    const generation = before.changeset.generation

    const { id, moved, deprecated } = await promotion(world)
    const read = await world.writer().getChangeset({ id })
    const again = await world.writer().getChangeset({ id: before.changeset.id })

    expect([moved, deprecated]).toEqual([
      { outcome: 'recorded', version: 4 },
      { outcome: 'recorded', version: 4 },
    ])
    expect(read.versions).toEqual([
      { collection: 'docs', contentVersion: '2.x', alias: 'stable', was: '1.x' },
      {
        collection: 'docs',
        contentVersion: '1.x',
        field: 'maintenance',
        value: 'deprecated',
        was: 'supported',
      },
    ])
    expect(read.changeset?.generation).toBe(generation + 4)
    expect(again.versions).toEqual([])
    expect(defaultOf(world)).toEqual({ stable: 'docs', maintenance: 'supported' })
  })

  it('refuses to record in a ChangeSet that is not open', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    await world.writer().abandonChangeset({ id })

    const refused = await world
      .writer()
      .setContentVersionAlias({
        collection: 'docs',
        alias: 'latest',
        contentVersion: '2.x',
        changeset: id,
      })
      .catch((error: unknown) => (error instanceof HollwareError ? error.code : error))

    expect(refused).toBe('invalid_input')
    expect(
      await world.rows("SELECT path FROM changeset_versions WHERE path LIKE '%latest%'"),
    ).toEqual([])
  })

  it('puts the new default, the states and the entries live in one release, and redirects the old clean paths', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const generation = await approved(world, id)

    const activated = await world.approver().activateChangeset({ id, generation })
    const resolve = (path: string) => resolvePath({ path }, world.reader())

    expect(activated.outcome).toBe('activated')
    expect(defaultOf(world)).toEqual({ stable: 'docs@2', maintenance: 'deprecated' })
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { fromPath: 'only-old', collection: 'docs', slug: 'only-old' },
      { fromPath: 'setup', collection: 'docs@2', slug: 'install' },
    ])
    expect(await resolve('/docs/setup/')).toEqual({
      outcome: 'redirect',
      collection: 'docs@2',
      locale: 'en',
      slug: 'install',
      path: '/docs/install/',
    })
    expect(await resolve('/docs/only-old/')).toEqual({
      outcome: 'redirect',
      collection: 'docs',
      locale: 'en',
      slug: 'only-old',
      path: '/docs/1.x/only-old/',
    })
    expect(await resolve('/docs/brand-new/')).toMatchObject({
      outcome: 'ok',
      collection: 'docs@2',
      slug: 'brand-new',
    })
    expect(
      await world.rows(
        `SELECT c.path, c.before, c.after, c.seq <= r.seq AS inRelease FROM definition_changes c
          JOIN releases r ON r.id = ?2 WHERE c.site_id = ?1 ORDER BY c.path`,
        world.key,
        activated.release?.id,
      ),
    ).toEqual([
      {
        path: '["contentVersions","docs","aliases","stable"]',
        before: '"1.x"',
        after: '"2.x"',
        inRelease: 1,
      },
      {
        path: '["contentVersions","docs","versions","docs","maintenance"]',
        before: '"supported"',
        after: '"deprecated"',
        inRelease: 1,
      },
    ])
    expect(
      await world.rows(
        "SELECT kind FROM outbox WHERE site_id = ?1 AND kind = 'site.changed'",
        world.key,
      ),
    ).toHaveLength(4)
  })

  it('brings the default, the states and the clean paths back with a rollback of the release', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const generation = await approved(world, id)
    const activated = await world.approver().activateChangeset({ id, generation })
    const { base } = await world.writer().listReleases({})

    const rolled = await world.approver().rollbackRelease({
      id: activated.release?.previousId ?? '',
      seen: base,
    })

    expect(rolled.outcome).toBe('rolled_back')
    expect(defaultOf(world)).toEqual({ stable: 'docs', maintenance: 'supported' })
    expect(await world.rows(REDIRECTS, world.key)).toEqual([])
    expect(await resolvePath({ path: '/docs/only-old/' }, world.reader())).toMatchObject({
      outcome: 'ok',
      collection: 'docs',
      slug: 'only-old',
      path: '/docs/only-old/',
    })
    expect(
      await world.rows(
        "SELECT slug, status FROM entries WHERE site_id = ?1 AND collection = 'docs@2' AND slug IN ('brand-new', 'fresh') ORDER BY slug",
        world.key,
      ),
    ).toEqual([
      { slug: 'brand-new', status: 'draft' },
      { slug: 'fresh', status: 'draft' },
    ])
  })

  it('tells in each event whether readers see the page once it is written, live or back', async () => {
    const world = await setUp()
    const id = (await world.writer().createChangeset({ title: 'Hide 2.x' })).changeset.id
    const read = await world
      .writer()
      .getEntry({ collection: 'docs@2', locale: 'en', slug: 'intro', changeset: id })
    await world.writer().updateDraft({
      id: read.entry?.id ?? '',
      version: read.entry?.version ?? 0,
      markdown: page('hidden'),
      changeset: id,
    })
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      visibility: 'private',
      changeset: id,
    })
    const last = async () => {
      const [row] = await world.rows(
        'SELECT payload FROM outbox WHERE site_id = ?1 AND entry_id = ?2 ORDER BY rowid DESC LIMIT 1',
        world.key,
        read.entry?.id,
      )
      const { kind, url, listed } = JSON.parse(String(row?.['payload']))
      return [kind, url, listed]
    }
    const generation = await approved(world, id)
    const activated = await world.approver().activateChangeset({ id, generation })
    const hidden = await last()
    const { base } = await world.writer().listReleases({})
    await world.approver().rollbackRelease({ id: activated.release?.previousId ?? '', seen: base })

    expect([hidden, await last()]).toEqual([
      ['entry.published', null, false],
      ['entry.published', 'https://docs.example/docs/2.x/intro/', true],
    ])
  })

  it('gives the address of a page it takes back while readers still open it', async () => {
    const world = await setUp()
    const docs = { collection: 'docs', contentVersion: '2.x' } as const
    await world.approver().updateContentVersion({ ...docs, visibility: 'private' })
    const id = (await world.writer().createChangeset({ title: 'Show 2.x' })).changeset.id
    await world.writer().updateContentVersion({ ...docs, visibility: 'public', changeset: id })
    const made = await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug: 'news',
      markdown: page('news'),
      changeset: id,
    })
    const generation = await approved(world, id)
    const activated = await world.approver().activateChangeset({ id, generation })
    const { base } = await world.writer().listReleases({})
    await world.approver().rollbackRelease({ id: activated.release?.previousId ?? '', seen: base })
    const rows = await world.rows(
      'SELECT payload FROM outbox WHERE site_id = ?1 AND entry_id = ?2 ORDER BY rowid',
      world.key,
      made.entry?.id,
    )

    const told = rows.map(({ payload }) => {
      const { kind, url, listed } = JSON.parse(String(payload))
      return [kind, url, listed]
    })
    expect(told).toEqual([
      ['entry.published', 'https://docs.example/docs/2.x/news/', true],
      ['entry.unpublished', 'https://docs.example/docs/2.x/news/', true],
    ])
  })

  it('takes a page back as readers knew it, when it shows the version and renames the page too', async () => {
    const world = await setUp()
    const docs = { collection: 'docs', contentVersion: '2.x' } as const
    const unpublishes = async (from: 'private' | 'unlisted', to: 'public', slug: string) => {
      await world.approver().updateContentVersion({ ...docs, visibility: from })
      const id = (await world.writer().createChangeset({ title: 'Show 2.x' })).changeset.id
      const read = await world
        .writer()
        .getEntry({ collection: 'docs@2', locale: 'en', slug, changeset: id })
      const entry = { id: read.entry?.id ?? '', version: read.entry?.version ?? 0, changeset: id }
      await world.writer().moveEntry({ ...entry, slug: `${slug}-renamed` })
      await world.writer().unpublish({ id: entry.id, changeset: id })
      await world.writer().updateContentVersion({ ...docs, visibility: to, changeset: id })
      const generation = await approved(world, id)
      const done = await world.approver().activateChangeset({ id, generation })
      const [row] = await world.rows(
        "SELECT payload FROM outbox WHERE site_id = ?1 AND entry_id = ?2 AND kind = 'entry.unpublished'",
        world.key,
        entry.id,
      )
      const { url, listed, path, entry: told } = JSON.parse(String(row?.['payload']))
      return [done.outcome, told.slug, path, url, listed]
    }

    expect([
      await unpublishes('private', 'public', 'intro'),
      await unpublishes('unlisted', 'public', 'install'),
    ]).toEqual([
      ['activated', 'intro', '/docs/2.x/intro/', null, false],
      [
        'activated',
        'install',
        '/docs/2.x/install/',
        'https://docs.example/docs/2.x/install/',
        false,
      ],
    ])
  })

  it('rolls back a release that archived a version with a last edit of it, the version first', async () => {
    const world = await setUp()
    const id = (await world.writer().createChangeset({ title: 'Last edit of 1.x' })).changeset.id
    const read = await world
      .writer()
      .getEntry({ collection: 'docs', locale: 'en', slug: 'intro', changeset: id })
    await world.writer().updateDraft({
      id: world.intro,
      version: read.entry?.version ?? 0,
      markdown: page('intro, for the last time'),
      changeset: id,
    })
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      maintenance: 'archived',
      changeset: id,
    })
    const generation = await approved(world, id)
    const activated = await world.approver().activateChangeset({ id, generation })
    const { base } = await world.writer().listReleases({})

    const rolled = await world.approver().rollbackRelease({
      id: activated.release?.previousId ?? '',
      seen: base,
    })
    const live = await agent(world.reader()).getEntry({
      collection: 'docs',
      locale: 'en',
      slug: 'intro',
    })

    expect([activated.outcome, rolled.outcome]).toEqual(['activated', 'rolled_back'])
    expect(defaultOf(world)).toEqual({ stable: 'docs', maintenance: 'supported' })
    expect(live.entry?.markdown).toBe(page('intro'))
  })

  it('rolls back to the state a version had at the release, between two releases that change it', async () => {
    const world = await setUp()
    const release = async (maintenance: 'deprecated' | 'supported') => {
      const id = (await world.writer().createChangeset({ title: maintenance })).changeset.id
      await world.writer().updateContentVersion({
        collection: 'docs',
        contentVersion: '2.x',
        maintenance,
        changeset: id,
      })
      return world.approver().activateChangeset({ id, generation: await approved(world, id) })
    }
    await release('deprecated')
    const second = await release('supported')
    const { base } = await world.writer().listReleases({})

    const rolled = await world.approver().rollbackRelease({
      id: second.release?.previousId ?? '',
      seen: base,
    })

    expect(rolled.outcome).toBe('rolled_back')
    expect(
      world.registry.sites.get(world.key)?.collections.get('docs@2')?.edition?.maintenance,
    ).toBe('deprecated')
  })

  it('tells in a rollback no URL of a version that went private after the Worker read the site', async () => {
    const world = await setUp()
    const id = (await world.writer().createChangeset({ title: 'Another intro' })).changeset.id
    const read = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'intro' })
    await world.writer().updateDraft({
      id: world.intro,
      version: read.entry?.version ?? 0,
      markdown: page('another intro'),
      changeset: id,
    })
    const activated = await world
      .approver()
      .activateChangeset({ id, generation: await approved(world, id) })
    const behind = world.approver()
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      visibility: 'private',
    })
    const { base } = await world.writer().listReleases({})

    const rolled = await behind.rollbackRelease({
      id: activated.release?.previousId ?? '',
      seen: base,
    })

    const [last] = await world.rows(
      "SELECT payload FROM outbox WHERE site_id = ?1 AND kind = 'entry.published' ORDER BY rowid DESC LIMIT 1",
      world.key,
    )
    expect(rolled.outcome).toBe('rolled_back')
    expect(JSON.parse(String(last?.['payload']))).toMatchObject({
      entry: { id: world.intro },
      url: null,
      listed: false,
    })
    expect(world.registry.sites.get(world.key)?.collections.get('docs')?.edition?.visibility).toBe(
      'private',
    )
  })

  it('rolls back a release that took a version out of the archive, its entries first', async () => {
    const world = await setUp()
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      maintenance: 'archived',
    })
    const id = (await world.writer().createChangeset({ title: 'Back from the archive' })).changeset
      .id
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      maintenance: 'supported',
      changeset: id,
    })
    const activated = await world
      .approver()
      .activateChangeset({ id, generation: await approved(world, id) })
    const read = await world
      .writer()
      .getEntry({ collection: 'docs@2', locale: 'en', slug: 'intro' })
    const edited = await world.writer().updateDraft({
      id: world.copied['intro'] ?? '',
      version: read.entry?.version ?? 0,
      markdown: page('intro, edited in 2.x'),
    })
    await world
      .writer()
      .publish({ id: world.copied['intro'] ?? '', version: edited.entry?.version ?? 0 })
    const { base } = await world.writer().listReleases({})

    const rolled = await world.approver().rollbackRelease({
      id: activated.release?.previousId ?? '',
      seen: base,
    })
    const live = await agent(world.reader()).getEntry({
      collection: 'docs@2',
      locale: 'en',
      slug: 'intro',
    })

    expect([activated.outcome, rolled.outcome]).toEqual(['activated', 'rolled_back'])
    expect(
      world.registry.sites.get(world.key)?.collections.get('docs@2')?.edition?.maintenance,
    ).toBe('archived')
    expect(live.entry?.markdown).toBe(page('intro'))
  })

  it('answers conflict and writes nothing when the definition moves while the activation is written', async () => {
    let moves = false
    const world = await setUp((store) => ({
      ...store,
      activateChangeset: async (site, write) => {
        if (moves) {
          await siteSql(site)
            .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
            .bind(site)
            .run()
        }
        return store.activateChangeset(site, write)
      },
    }))
    const { id } = await promotion(world)
    const generation = await approved(world, id)
    moves = true

    const activated = await world.approver().activateChangeset({ id, generation })

    expect(activated.outcome).toBe('conflict')
    expect(await world.rows(REDIRECTS, world.key)).toEqual([])
    expect(
      await world.rows(
        "SELECT json_extract(definition, '$.contentVersions.docs.aliases.stable') AS stable FROM sites",
      ),
    ).toEqual([{ stable: '1.x' }])
    expect(await world.rows("SELECT status FROM entries WHERE slug = 'brand-new'")).toEqual([
      { status: 'draft' },
    ])
  })

  it('voids the approval once the site changes what the ChangeSet changes in the definition', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const generation = await approved(world, id)
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      maintenance: 'prerelease',
    })

    const activated = await world.approver().activateChangeset({ id, generation })

    expect([activated.outcome, activated.reason]).toEqual(['void', 'changed'])
  })

  it('reads the preview of a ChangeSet over RPC with the default it makes', async () => {
    const world = await setUp()
    const { id } = await promotion(world)
    const clock = { now: () => NOW }
    const minter = agent({ ...world.context(), previews: previewGrantsOf(env.DB, clock, SECRET) })
    const made = await minter.previewChangeset({ id })
    const ticket = new URL(made.url ?? ORIGIN).searchParams.get('hollware-preview') ?? ''
    const sites = new Map<string, ResolvedSite>()
    const preview = createPreviewRpc(
      {
        sites,
        refresh: () => {
          sites.set(world.key, world.context().site)
          return Promise.resolve()
        },
        handlers,
        clock,
        log: () => {},
      },
      { DB: env.DB, SITES: env.SITES, HOLLWARE_SECRET: SECRET },
    )
    const opened = await preview.redeem(world.key, ticket, ORIGIN)

    const read = await preview.resolvePath(
      { site: world.key, session: opened.session, origin: ORIGIN },
      '/docs/brand-new/',
    )

    expect([read.outcome, read.contentVersion, 'path' in read ? read.path : null]).toEqual([
      'ok',
      '2.x',
      '/docs/brand-new/',
    ])
  })
})
