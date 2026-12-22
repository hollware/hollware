import { HollwareError, OPERATIONS, siteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { backupKey, backUpSite, type Backup } from '../../src/backup/run.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import { asReader } from '../../src/ops/readers.ts'
import { resolvePath } from '../../src/ops/resolve.ts'
import type { OperationContext } from '../../src/ops/types.ts'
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

const DEFINITION = siteDefinitionData.parse({
  url: 'https://docs.example',
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/docs/:slug/' },
    },
  },
})

const page = (title: string) => `---\ntitle: ${title}\n---\n\nThe page ${title}.\n`

const codeOf = (error: unknown) => (error instanceof HollwareError ? error.code : error)

async function setUp() {
  const key = `delete-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const store = storeOf(env.DB, { now: () => NOW })
  const scopes: Principal['scopes'] = [
    'schema:admin',
    'content:read',
    'content:write',
    'content:publish',
  ]
  const token: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes,
  }
  const person: Principal = {
    kind: 'oauth',
    userId: seeded.userId,
    clientId: 'https://hollware.test/admin/oauth-client.json',
    site: key,
    scopes,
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
  const reader = () => asReader({ ...context(BINDING), view: 'published' })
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
  await publish('docs', 'intro')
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
  await publish('docs', 'only-old')
  await publish('docs', 'fresh')
  const copied = await rows(
    "SELECT slug, id FROM entries WHERE site_id = ?1 AND collection = 'docs@2' ORDER BY slug",
    key,
  )
  return {
    key,
    registry,
    context,
    reader,
    rows,
    writer,
    approver,
    publish,
    copied: Object.fromEntries(copied.map((row) => [String(row['slug']), String(row['id'])])),
  }
}

type World = Awaited<ReturnType<typeof setUp>>

const resolve = (world: World, path: string) => resolvePath({ path }, world.reader())

const stateOf = (world: World, name: string) =>
  world.registry.sites.get(world.key)?.collections.get(name)?.edition?.state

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

async function activated(world: World, id: string) {
  const answer = await world
    .approver()
    .activateChangeset({ id, generation: await approved(world, id) })
  if (answer.outcome !== 'activated') throw new Error(JSON.stringify(answer))
  return answer
}

const REDIRECTS = `SELECT d.collection AS "from", d.from_path AS fromPath, e.collection, e.slug FROM redirects d
  JOIN entries e ON e.id = d.entry_id AND e.site_id = d.site_id
  WHERE d.site_id = ?1 ORDER BY d.collection, d.from_path`

describe('delete_content_version', () => {
  it('tombstones the version and redirects each of its paths to the page with the same pageKey in another, keeping its entries', async () => {
    const world = await setUp()

    const deleted = await world
      .writer()
      .deleteContentVersion({ collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' })

    expect(deleted).toEqual({ outcome: 'updated', version: 5 })
    expect(stateOf(world, 'docs@2')).toBe('deleted')
    expect(await resolve(world, '/docs/2.x/install/')).toEqual({
      outcome: 'redirect',
      collection: 'docs',
      locale: 'en',
      slug: 'setup',
      path: '/docs/setup/',
    })
    expect(await resolve(world, '/docs/2.x/intro/')).toEqual({
      outcome: 'redirect',
      collection: 'docs',
      locale: 'en',
      slug: 'intro',
      path: '/docs/intro/',
    })
    expect(
      await world.rows(
        "SELECT slug, status FROM entries WHERE site_id = ?1 AND collection = 'docs@2' ORDER BY slug",
        world.key,
      ),
    ).toEqual([
      { slug: 'install', status: 'published' },
      { slug: 'intro', status: 'published' },
    ])
  })

  it('keeps a page of another version from going while a link to the deleted one reaches it through its redirect', async () => {
    const world = await setUp()
    const structure = await handlers.get_structure({}, world.context())
    const docs = structure.definition.collections['docs']
    if (docs === undefined) throw new Error('no docs')
    const linked = await handlers.update_site(
      {
        version: structure.version,
        confirm: true,
        definition: {
          ...structure.definition,
          collections: {
            ...structure.definition.collections,
            guides: {
              ...docs,
              schema: { type: 'object', properties: { title: { type: 'string' } } },
              routes: { en: '/guides/:slug/' },
              rules: [{ rule: 'internal-links-resolve', severity: 'error', params: {} }],
            },
          },
        },
      },
      world.context(),
    )
    await world.registry.refresh(env.DB, { force: true })
    const created = await world.writer().createDraft({
      collection: 'guides',
      locale: 'en',
      slug: 'guide',
      markdown:
        '---\ntitle: Guide\n---\n\n[Intro](/docs/2.x/intro/) and [install](/docs/2.x/install/).\n',
    })
    const published = await world.writer().publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    const deleted = await world
      .writer()
      .deleteContentVersion({ collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' })
    const kept = Object.fromEntries(
      (
        await world.rows(
          "SELECT slug, id FROM entries WHERE site_id = ?1 AND collection = 'docs'",
          world.key,
        )
      ).map((row) => [String(row['slug']), String(row['id'])]),
    )

    const intro = await world.writer().unpublish({ id: kept['intro'] ?? '' })
    const setup = await world.writer().unpublish({ id: kept['setup'] ?? '' })

    expect([
      linked.outcome,
      published.outcome,
      deleted.outcome,
      [
        intro.outcome,
        intro.referrers?.map(({ entry, verdict }) => [
          entry.slug,
          verdict.errors.map(({ code, params }) => [
            code,
            params?.['href'],
            params?.['entry'],
            params?.['status'],
          ]),
        ]),
      ],
      [
        setup.outcome,
        setup.referrers?.map(({ entry, verdict }) => [
          entry.slug,
          verdict.errors.map(({ params }) => params?.['href']),
        ]),
      ],
    ]).toEqual([
      'updated',
      'published',
      'updated',
      [
        'blocked',
        [
          [
            'guide',
            [['internal-links-resolve.unpublished', '/docs/2.x/intro/', 'docs/en/intro', 'draft']],
          ],
        ],
      ],
      ['blocked', [['guide', ['/docs/2.x/install/']]]],
    ])
  })

  it('takes the deleted version out of search, which refuses its key', async () => {
    const world = await setUp()
    const found = () =>
      agent(world.reader())
        .search({ query: 'intro', contentVersion: '2.x' })
        .then((answer) => answer.results.map((result) => result.entry.id))
        .catch(codeOf)
    const before = await found()

    await world
      .writer()
      .deleteContentVersion({ collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' })

    expect(before).toEqual([world.copied['intro']])
    expect(await found()).toBe('unknown_content_version')
  })

  it('redirects every page to the one at a path, and drops the other aliases that named it', async () => {
    const world = await setUp()
    await world
      .writer()
      .setContentVersionAlias({ collection: 'docs', alias: 'next', contentVersion: '2.x' })

    const deleted = await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '/docs/intro/',
    })

    expect(deleted.outcome).toBe('updated')
    expect(await resolve(world, '/docs/2.x/install/')).toEqual({
      outcome: 'redirect',
      collection: 'docs',
      locale: 'en',
      slug: 'intro',
      path: '/docs/intro/',
    })
    expect([...(world.registry.sites.get(world.key)?.families.get('docs')?.aliases ?? [])]).toEqual(
      [['stable', 'docs']],
    )
  })

  it('redirects a path to where the page it served last goes, not to where the page that left it went', async () => {
    const world = await setUp()
    const moved = await world
      .writer()
      .moveEntry({ id: world.copied['install'] ?? '', version: 2, slug: 'setup' })
    const there = await world.publish('docs', 'install')
    await world.publish('docs@2', 'install')

    const deleted = await world
      .writer()
      .deleteContentVersion({ collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' })

    expect([moved.outcome, deleted.outcome]).toEqual(['moved', 'updated'])
    expect(await resolve(world, '/docs/2.x/install/')).toMatchObject({
      outcome: 'redirect',
      path: '/docs/install/',
    })
    expect(
      (await world.writer().listRedirects({ collection: 'docs@2' })).redirects
        .map(({ fromPath, toPath, entryId }) => `${fromPath} ${toPath} ${entryId === there}`)
        .toSorted(),
    ).toEqual([
      '/docs/2.x/install/ /docs/install/ true',
      '/docs/2.x/intro/ /docs/intro/ false',
      '/docs/2.x/setup/ /docs/setup/ false',
    ])
    await backUpSite(
      siteSql(world.key),
      env.BACKUPS,
      world.context().site,
      NOW,
      async () => true,
      '2026-01-01T00:00:00.000Z',
    )
    const object = await env.BACKUPS.get(
      backupKey(world.key + '@2026-01-01T00:00:00.000Z', '2026-12-14'),
    )
    const backup: Backup = JSON.parse((await object?.text()) ?? '{}')
    expect(backup.redirects.map(({ fromPath, toPath }) => `${fromPath} ${toPath}`)).toEqual([
      '/docs/install/ /docs/setup/',
      '/docs/2.x/install/ /docs/install/',
      '/docs/2.x/intro/ /docs/intro/',
      '/docs/2.x/setup/ /docs/setup/',
    ])
  })

  it('answers not_found, and says nothing of it, once the page it redirects to is of a version turned private', async () => {
    const world = await setUp()
    await handlers.create_content_version(
      { collection: 'docs', key: '3.x', mode: 'empty' },
      world.context(),
    )
    await world.publish('docs@3', 'secret')
    await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '/docs/3.x/secret/',
    })
    const before = await resolve(world, '/docs/2.x/intro/')
    const listed = async (context: OperationContext) =>
      (await agent(context).listRedirects({ collection: 'docs@2' })).redirects.map(
        (redirect) => redirect.toPath,
      )
    const shown = await listed(world.reader())

    await handlers.update_content_version(
      { collection: 'docs', contentVersion: '3.x', visibility: 'private' },
      world.context(),
    )

    expect([before, await resolve(world, '/docs/2.x/intro/')]).toEqual([
      {
        outcome: 'redirect',
        collection: 'docs@3',
        locale: 'en',
        slug: 'secret',
        path: '/docs/3.x/secret/',
      },
      { outcome: 'not_found' },
    ])
    const secret = ['/docs/3.x/secret/', '/docs/3.x/secret/']
    expect([shown, await listed(world.reader()), await listed(world.context())]).toEqual([
      secret,
      [],
      secret,
    ])
  })

  it('refuses the default version, the last one, an alias, itself, a private one, a path to no page and a version that lacks its pages', async () => {
    const world = await setUp()
    const remove = (contentVersion: string, redirectTo: string) =>
      world
        .writer()
        .deleteContentVersion({ collection: 'docs', contentVersion, redirectTo })
        .then((answer) => answer.problems?.map((one) => [one.path, one.message]) ?? answer)
        .catch(codeOf)
    await handlers.create_content_version(
      { collection: 'docs', key: '3.x', mode: 'empty' },
      world.context(),
    )
    await handlers.create_content_version(
      { collection: 'docs', key: '4.x', mode: 'empty' },
      world.context(),
    )
    await world
      .writer()
      .updateContentVersion({ collection: 'docs', contentVersion: '4.x', visibility: 'private' })

    const refusals = [
      await remove('1.x', '2.x'),
      await remove('2.x', 'stable'),
      await remove('2.x', '2.x'),
      await remove('2.x', '/docs/2.x/intro/'),
      await remove('2.x', '/nowhere/'),
      await remove('2.x', '4.x'),
      await remove('2.x', '3.x'),
    ]
    for (const contentVersion of ['3.x', '4.x']) {
      await world
        .writer()
        .deleteContentVersion({ collection: 'docs', contentVersion, redirectTo: '1.x' })
    }
    await world
      .writer()
      .deleteContentVersion({ collection: 'docs', contentVersion: '2.x', redirectTo: '1.x' })
    const last = await remove('1.x', '/docs/intro/')

    const at = `sites.${world.key}.contentVersions.docs.versions`
    expect(refusals).toEqual([
      [[`${at}.docs`, 'is the default version, which stable names']],
      'invalid_input',
      [[`${at}.docs@2.redirectTo`, 'names the version it deletes']],
      [
        [
          `${at}.docs@2.redirectTo`,
          'is "/docs/2.x/intro/", where the site publishes no page outside the version it deletes',
        ],
      ],
      [
        [
          `${at}.docs@2.redirectTo`,
          'is "/nowhere/", where the site publishes no page outside the version it deletes',
        ],
      ],
      [[`${at}.docs@2.redirectTo`, 'names "4.x", which is private']],
      [
        [
          `${at}.docs@2.redirectTo`,
          'leaves pages with nowhere to go, as "3.x" has none with their pageKey or at their path: en/install, en/intro',
        ],
      ],
    ])
    expect(last).toEqual([[`${at}.docs`, 'is the only version of the collection']])
    expect(stateOf(world, 'docs')).toBe('ready')
  })

  it('waits in a ChangeSet, goes live with it, and a rollback brings the version and its paths back', async () => {
    const world = await setUp()
    const id = (await world.writer().createChangeset({ title: 'Delete 2.x' })).changeset.id

    const recorded = await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '1.x',
      changeset: id,
    })
    const read = await world.writer().getChangeset({ id })
    const waiting = stateOf(world, 'docs@2')
    const live = await activated(world, id)
    const gone = [stateOf(world, 'docs@2'), await world.rows(REDIRECTS, world.key)]
    const { base } = await world.writer().listReleases({})
    const rolled = await world
      .approver()
      .rollbackRelease({ id: live.release?.previousId ?? '', seen: base })

    expect(recorded).toEqual({ outcome: 'recorded', version: 4 })
    expect(read.versions).toEqual([
      {
        collection: 'docs',
        contentVersion: '2.x',
        field: 'redirectTo',
        value: '1.x',
        was: null,
      },
      { collection: 'docs', contentVersion: '2.x', field: 'state', value: 'deleted', was: 'ready' },
    ])
    expect(waiting).toBe('ready')
    expect(gone).toEqual([
      'deleted',
      [
        { from: 'docs', fromPath: 'install', collection: 'docs', slug: 'setup' },
        { from: 'docs@2', fromPath: 'install', collection: 'docs', slug: 'setup' },
        { from: 'docs@2', fromPath: 'intro', collection: 'docs', slug: 'intro' },
      ],
    ])
    expect(rolled.outcome).toBe('rolled_back')
    expect(stateOf(world, 'docs@2')).toBe('ready')
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { from: 'docs', fromPath: 'install', collection: 'docs', slug: 'setup' },
    ])
    expect(await resolve(world, '/docs/2.x/intro/')).toMatchObject({
      outcome: 'ok',
      collection: 'docs@2',
    })
  })

  it.each([
    ['to the page its ChangeSet moves onto that path', true],
    ['past the page its ChangeSet moves off that path', false],
  ] as const)(
    'sends a path of a deleted version that the target has no pageKey for %s',
    async (_, onto) => {
      const world = await setUp()
      const extra = await world.writer().createDraft({
        collection: 'docs@2',
        locale: 'en',
        slug: 'extra',
        markdown: page('extra in 2.x'),
      })
      await world
        .writer()
        .publish({ id: extra.entry?.id ?? '', version: extra.entry?.version ?? 0 })
      const leaving = await world.publish('docs', 'extra')
      const arriving = await world.publish('docs', 'arriving')
      const id = (await world.writer().createChangeset({ title: 'Delete 2.x' })).changeset.id
      const recorded = await world.writer().deleteContentVersion({
        collection: 'docs',
        contentVersion: '2.x',
        redirectTo: '1.x',
        changeset: id,
      })
      const moveTo = async (entry: string, slug: string) => {
        const [row] = await world.rows(
          'SELECT version FROM entries WHERE site_id = ?1 AND id = ?2',
          world.key,
          entry,
        )
        return (
          await world
            .writer()
            .moveEntry({ id: entry, version: Number(row?.['version']), slug, changeset: id })
        ).outcome
      }
      const moves = [await moveTo(leaving, 'elsewhere')]
      if (onto) moves.push(await moveTo(arriving, 'extra'))

      const answer = await world
        .approver()
        .activateChangeset({ id, generation: await approved(world, id) })

      expect([recorded.outcome, moves, answer.outcome]).toEqual([
        'recorded',
        onto ? ['moved', 'moved'] : ['moved'],
        onto ? 'activated' : 'conflict',
      ])
      expect(
        (await world.rows(REDIRECTS, world.key)).filter((row) => row['fromPath'] === 'extra'),
      ).toEqual(
        onto ? [{ from: 'docs@2', fromPath: 'extra', collection: 'docs', slug: 'extra' }] : [],
      )
    },
  )

  it('answers conflict at the activation, and writes nothing, once the version publishes a page the target lacks', async () => {
    const world = await setUp()
    const id = (await world.writer().createChangeset({ title: 'Delete 2.x' })).changeset.id
    await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '1.x',
      changeset: id,
    })
    await world.publish('docs@2', 'late')

    const answer = await world
      .approver()
      .activateChangeset({ id, generation: await approved(world, id) })

    expect(answer.outcome).toBe('conflict')
    expect(stateOf(world, 'docs@2')).toBe('ready')
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { from: 'docs', fromPath: 'install', collection: 'docs', slug: 'setup' },
    ])
  })

  it('sends the clean paths it served through a promotion where its own pages go', async () => {
    const world = await setUp()
    const id = (await world.writer().createChangeset({ title: 'Promote 2.x' })).changeset.id
    await world.writer().setContentVersionAlias({
      collection: 'docs',
      alias: 'stable',
      contentVersion: '2.x',
      changeset: id,
    })
    await activated(world, id)
    const before = await resolve(world, '/docs/only-old/')

    await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      redirectTo: '/docs/intro/',
    })

    expect(before).toMatchObject({ outcome: 'redirect', collection: 'docs', slug: 'only-old' })
    expect(await resolve(world, '/docs/only-old/')).toEqual({
      outcome: 'redirect',
      collection: 'docs@2',
      locale: 'en',
      slug: 'intro',
      path: '/docs/intro/',
    })
    expect(await resolve(world, '/docs/1.x/fresh/')).toEqual({
      outcome: 'redirect',
      collection: 'docs@2',
      locale: 'en',
      slug: 'intro',
      path: '/docs/intro/',
    })
  })
})

describe('the old paths of a version readers did not see', () => {
  const visible = (
    world: World,
    contentVersion: string,
    visibility: 'public' | 'unlisted' | 'private',
  ) =>
    handlers.update_content_version(
      { collection: 'docs', contentVersion, visibility },
      world.context(),
    )
  const promote = async (world: World) => {
    const id = (await world.writer().createChangeset({ title: 'Promote 2.x' })).changeset.id
    await world.writer().setContentVersionAlias({
      collection: 'docs',
      alias: 'stable',
      contentVersion: '2.x',
      changeset: id,
    })
    await activated(world, id)
  }
  const gone = (world: World) =>
    world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '1.x',
      redirectTo: '/docs/intro/',
    })
  const oldPaths = async (world: World) => [
    await resolve(world, '/docs/1.x/only-old/'),
    (await agent(world.reader()).listRedirects({})).redirects
      .map(({ fromPath }) => String(fromPath))
      .toSorted((a, b) => a.localeCompare(b)),
  ]

  it.each([
    ['private', 'not_found'],
    ['unlisted', 'redirect'],
  ] as const)(
    'are listed to nobody after the %s one stops being the default and is deleted',
    async (visibility, named) => {
      const world = await setUp()
      await visible(world, '1.x', visibility)
      await promote(world)
      await gone(world)

      expect(await resolve(world, '/docs/only-old/')).toMatchObject({ outcome: 'not_found' })
      expect(await oldPaths(world)).toEqual([expect.objectContaining({ outcome: named }), []])
    },
  )

  it.each([
    ['public', 'private'],
    ['private', 'public'],
  ] as const)(
    'leave out the one a ChangeSet gave a page as it took the version from %s to %s and promoted another',
    async (was, visibility) => {
      const world = await setUp()
      await visible(world, '1.x', was)
      const changeset = (await world.writer().createChangeset({ title: 'Hide 1.x' })).changeset.id
      const read = await world
        .writer()
        .getEntry({ collection: 'docs', locale: 'en', slug: 'intro' })
      await world.writer().moveEntry({
        id: read.entry?.id ?? '',
        version: read.entry?.version ?? 0,
        slug: 'never-public',
        changeset,
      })
      await world.writer().updateContentVersion({
        collection: 'docs',
        contentVersion: '1.x',
        visibility,
        changeset,
      })
      await world.writer().setContentVersionAlias({
        collection: 'docs',
        alias: 'stable',
        contentVersion: '2.x',
        changeset,
      })
      await activated(world, changeset)

      expect(await resolve(world, '/docs/never-public/')).toMatchObject({ outcome: 'not_found' })
      const { redirects } = await agent(world.reader()).listRedirects({})
      expect(redirects.filter(({ collection }) => collection === 'docs@2')).toEqual([])
    },
  )

  it('stay so, as nothing makes a deleted version visible', async () => {
    const world = await setUp()
    await promote(world)
    await visible(world, '1.x', 'private')
    const waiting = (await world.writer().createChangeset({ title: 'Show 1.x' })).changeset.id
    const show = (changeset?: string) =>
      world.writer().updateContentVersion({
        collection: 'docs',
        contentVersion: '1.x',
        visibility: 'public',
        ...(changeset === undefined ? {} : { changeset }),
      })
    await show(waiting)
    const generation = await approved(world, waiting)
    await gone(world)
    const { version, definition } = await handlers.get_structure({}, world.context())
    const family = definition.contentVersions['docs']
    const one = family?.versions['docs']
    if (family === undefined || one === undefined) throw new Error('no docs')
    const set = await handlers.update_site(
      {
        version,
        confirm: false,
        definition: {
          ...definition,
          contentVersions: {
            docs: {
              ...family,
              versions: { ...family.versions, docs: { ...one, visibility: 'public' } },
            },
          },
        },
      },
      world.context(),
    )
    const late = await world.approver().activateChangeset({ id: waiting, generation })
    const other = (await world.writer().createChangeset({ title: 'Show it' })).changeset.id

    expect([
      (await show()).outcome,
      (await show(other)).outcome,
      set.outcome,
      late.outcome,
    ]).toEqual(['invalid', 'invalid', 'invalid', 'void'])
    expect(await oldPaths(world)).toEqual([
      expect.objectContaining({ outcome: 'not_found' }),
      ['/docs/fresh/', '/docs/only-old/', '/docs/setup/'],
    ])
  })

  it.each(['private', 'unlisted'] as const)(
    'keep working when a ChangeSet opened before the deletion would make the version %s',
    async (visibility) => {
      const world = await setUp()
      await promote(world)
      const waiting = (await world.writer().createChangeset({ title: 'Hide 1.x' })).changeset.id
      await world.writer().updateContentVersion({
        collection: 'docs',
        contentVersion: '1.x',
        visibility,
        changeset: waiting,
      })
      await gone(world)
      const generation = await approved(world, waiting)

      const late = await world.approver().activateChangeset({ id: waiting, generation })

      expect(late.outcome).toBe('conflict')
      expect(await resolve(world, '/docs/1.x/only-old/')).toMatchObject({ outcome: 'redirect' })
    },
  )

  it('stay where the deletion sent them, whatever a later ChangeSet changes', async () => {
    const world = await setUp()
    await promote(world)
    await gone(world)
    const intro = await world
      .writer()
      .getEntry({ collection: 'docs@2', locale: 'en', slug: 'intro' })
    await world.writer().unpublish({ id: intro.entry?.id ?? '' })
    const changeset = (await world.writer().createChangeset({ title: 'Label 2.x' })).changeset.id
    await world.writer().updateContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      label: { en: 'Two' },
      changeset,
    })
    const generation = await approved(world, changeset)

    const answer = await world.approver().activateChangeset({ id: changeset, generation })

    expect(answer.outcome).toBe('activated')
  })

  it.each([
    ['private', 'unlisted', 'conflict'],
    ['private', 'public', 'conflict'],
    ['unlisted', 'public', 'conflict'],
    ['public', 'unlisted', 'activated'],
  ] as const)(
    'are not told by a ChangeSet that takes the version from %s to %s and deletes it: %s',
    async (was, visibility, outcome) => {
      const world = await setUp()
      await promote(world)
      await visible(world, '1.x', was)
      const changeset = (await world.writer().createChangeset({ title: 'Both' })).changeset.id
      await world.writer().updateContentVersion({
        collection: 'docs',
        contentVersion: '1.x',
        visibility,
        changeset,
      })
      await world.writer().deleteContentVersion({
        collection: 'docs',
        contentVersion: '1.x',
        redirectTo: '/docs/intro/',
        changeset,
      })
      const generation = await approved(world, changeset)

      const answer = await world.approver().activateChangeset({ id: changeset, generation })

      expect(answer.outcome).toBe(outcome)
    },
  )
})

describe('restore_content_version', () => {
  async function released(world: World) {
    const id = (await world.writer().createChangeset({ title: 'A release' })).changeset.id
    await world.writer().createDraft({
      collection: 'docs@2',
      locale: 'en',
      slug: 'extra',
      markdown: page('extra'),
      changeset: id,
    })
    return (await activated(world, id)).release?.id ?? ''
  }

  async function edit(world: World, collection: string, markdown: string) {
    const read = await world.writer().getEntry({ collection, locale: 'en', slug: 'intro' })
    const id = read.entry?.id ?? ''
    const saved = await world
      .writer()
      .updateDraft({ id, version: read.entry?.version ?? 0, markdown })
    await world.writer().publish({ id, version: saved.entry?.version ?? 0 })
  }

  const markdownOf = async (world: World, collection: string, slug: string) =>
    (await agent(world.reader()).getEntry({ collection, locale: 'en', slug })).entry?.markdown

  it('brings the pages and redirects of one version back to a release, and no other', async () => {
    const world = await setUp()
    const release = await released(world)
    await edit(world, 'docs@2', page('intro, edited in 2.x'))
    await edit(world, 'docs', page('intro, edited in 1.x'))
    const install = world.copied['install'] ?? ''
    const read = await world
      .writer()
      .getEntry({ collection: 'docs@2', locale: 'en', slug: 'install' })
    await world
      .writer()
      .moveEntry({ id: install, version: read.entry?.version ?? 0, slug: 'set-up' })
    const fresh = await world.writer().getEntry({ collection: 'docs', locale: 'en', slug: 'fresh' })
    await world
      .writer()
      .moveEntry({ id: fresh.entry?.id ?? '', version: fresh.entry?.version ?? 0, slug: 'fresher' })

    const restored = await world
      .approver()
      .restoreContentVersion({ collection: 'docs', contentVersion: '2.x', release })

    expect(restored.outcome).toBe('restored')
    expect(new Set(restored.restored)).toEqual(new Set([install, world.copied['intro']]))
    expect(await markdownOf(world, 'docs@2', 'intro')).toBe(page('intro'))
    expect(await markdownOf(world, 'docs', 'intro')).toBe(page('intro, edited in 1.x'))
    expect(await world.rows(REDIRECTS, world.key)).toEqual([
      { from: 'docs', fromPath: 'fresh', collection: 'docs', slug: 'fresher' },
      { from: 'docs', fromPath: 'install', collection: 'docs', slug: 'setup' },
    ])
    expect(await resolve(world, '/docs/2.x/install/')).toMatchObject({
      outcome: 'ok',
      slug: 'install',
    })
  })

  it('is for a person, and refuses an archived version, a deleted one and a release of no site', async () => {
    const world = await setUp()
    const release = await released(world)
    const restore = (principal: 'token' | 'person', contentVersion: string, at = release) =>
      (principal === 'token' ? world.writer() : world.approver())
        .restoreContentVersion({ collection: 'docs', contentVersion, release: at })
        .then((answer) => answer.outcome)
        .catch(codeOf)

    const byToken = await restore('token', '2.x')
    const elsewhere = await restore('person', '2.x', 'rel_01JAB3XQ8ZK4M6N2P5R7S9T0VX')
    await world
      .writer()
      .updateContentVersion({ collection: 'docs', contentVersion: '2.x', maintenance: 'archived' })
    const archived = await restore('person', '2.x')
    await world
      .writer()
      .updateContentVersion({ collection: 'docs', contentVersion: '2.x', maintenance: 'supported' })
    await world.writer().deleteContentVersion({
      collection: 'docs',
      contentVersion: '2.x',
      redirectTo: '/docs/intro/',
    })
    const fix = await world
      .approver()
      .restoreContentVersion({ collection: 'docs', contentVersion: '2.x', release })
      .catch((error: unknown) => Reflect.get(Object(error), 'fix'))
    const deleted = await restore('person', '2.x')

    expect(fix).toBe(
      'When a ChangeSet deleted it, roll the site back with rollback_release to the release before that one, which brings it back with its paths and undoes whatever went live since.',
    )
    expect([byToken, elsewhere, archived, deleted]).toEqual([
      'insufficient_scope',
      'not_found',
      'archived',
      'invalid_input',
    ])
  })
})
