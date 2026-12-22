import {
  abandonChangeset,
  createChangeset,
  createDraft,
  deleteEntry,
  OPERATIONS,
  publish,
  siteDefinitionData,
  updateDraft,
  type OperationName,
} from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it, vi } from 'vitest'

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
import { warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-15T12:00:00.000Z')
const ASSET = 'ast_0123456789abcdef0123456789'

const DEFINITION = siteDefinitionData.parse({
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
})

const spec = (name: OperationName) => {
  const found = OPERATIONS.find((operation) => operation.name === name)
  if (found === undefined) throw new Error(`no ${name}`)
  return found
}

async function setUp() {
  const key = `usages-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const context = (): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal: {
        kind: 'token',
        userId: seeded.userId,
        tokenId: seeded.tokenId,
        site: key,
        scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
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
      },
    }
  }
  const call = async (name: OperationName, input: unknown) =>
    Object(await invoke(handlers, spec(name), spec(name).input.parse(input), context()))
  await siteSql(key)
    .prepare(
      `INSERT INTO assets (id, site_id, sha256, format, bytes, original_format, original_bytes, alt,
        filename, created_by, created_at, updated_at)
        VALUES (?1, ?2, ?3, 'image/webp', 1, 'image/png', 1, 'A diagram', 'plan.png', ?4, ?5, ?5)`,
    )
    .bind(ASSET, key, 'a'.repeat(64), seeded.userId, NOW.toISOString())
    .run()
  const stub = env.SITES.get(env.SITES.idFromName(key))
  return { key, call, stub, registry }
}

const page = (title: string, body: string, group = title) =>
  `---\ntitle: ${title}\ngroup: ${group}\n---\n\n${body}\n`

async function draft(
  world: Awaited<ReturnType<typeof setUp>>,
  input: Readonly<Record<string, unknown>>,
) {
  const answer = await world.call('create_draft', createDraft.input.parse(input))
  if (answer.entry === undefined) throw new Error(`not saved: ${JSON.stringify(answer)}`)
  return answer.entry
}

it('lists the uses of an asset that an entry publishes, a draft, a content version and an open ChangeSet hold, and leaves out the trash and an abandoned ChangeSet', async () => {
  const world = await setUp()
  const guide = await draft(world, {
    collection: 'docs',
    locale: 'en',
    slug: 'guide',
    markdown: page('Guide', `Intro.\n\n## Setup\n\nRun it. ![](asset:${ASSET})`),
  })
  await world.call('publish', publish.input.parse({ id: guide.id, version: guide.version }))
  await draft(world, {
    collection: 'docs',
    locale: 'es',
    slug: 'guia',
    markdown: page('Guía', `![Un diagrama](asset:${ASSET})`, 'Guide'),
  })
  await world.call('enable_content_versions', {
    collection: 'docs',
    key: '1.x',
    urlStrategy: 'clean',
  })
  await world.call('create_content_version', {
    collection: 'docs',
    key: '2.x',
    from: '1.x',
    mode: 'published',
  })
  while (
    (await runInDurableObject(world.stub, (_: SiteStore, state) =>
      jobStep(state.storage, env.DB, NOW),
    )) !== null
  );
  await world.registry.refresh(env.DB, { force: true })
  const open = await world.call('create_changeset', createChangeset.input.parse({ title: 'Plan' }))
  const read = await world.call('get_entry', {
    collection: 'docs',
    contentVersion: '1.x',
    locale: 'en',
    slug: 'guide',
    changeset: open.changeset.id,
  })
  await world.call(
    'update_draft',
    updateDraft.input.parse({
      id: guide.id,
      version: read.entry.version,
      changeset: open.changeset.id,
      markdown: page('Guide', `Intro.\n\n## The [plan](asset:${ASSET})\n\nRun it.`),
    }),
  )
  const gone = await draft(world, {
    collection: 'docs',
    contentVersion: '1.x',
    locale: 'en',
    slug: 'gone',
    markdown: page('Gone', `![](asset:${ASSET})`),
  })
  await world.call('delete_entry', deleteEntry.input.parse({ id: gone.id, version: gone.version }))
  const dropped = await world.call(
    'create_changeset',
    createChangeset.input.parse({ title: 'Dropped' }),
  )
  await draft(world, {
    collection: 'docs',
    contentVersion: '1.x',
    locale: 'en',
    slug: 'later',
    markdown: page('Later', `![](asset:${ASSET})`),
    changeset: dropped.changeset.id,
  })
  await world.call('abandon_changeset', abandonChangeset.input.parse({ id: dropped.changeset.id }))

  const listed = await world.call('list_asset_usages', { id: ASSET })
  const spanish = await world.call('list_asset_usages', { id: ASSET, locale: 'es' })

  const shown = (usages: readonly Record<string, unknown>[]) =>
    usages
      .map((usage) => {
        const entry = Object(usage['entry'])
        return {
          state: String(usage['state']),
          contentVersion: entry.contentVersion,
          locale: entry.locale,
          slug: entry.slug,
          path: usage['path'],
          kind: usage['kind'],
          section: usage['section'] === null ? null : Object(usage['section']).heading,
          ownAlt: usage['ownAlt'],
          alt: usage['alt'],
          changeset: usage['changeset'],
        }
      })
      .sort((a, b) =>
        `${a.state}${a.contentVersion}${a.locale}`.localeCompare(
          `${b.state}${b.contentVersion}${b.locale}`,
        ),
      )
  expect(shown(listed.usages)).toEqual([
    {
      state: 'changeset',
      contentVersion: '1.x',
      locale: 'en',
      slug: 'guide',
      path: '/document/nodes/1/3/1/href',
      kind: 'link',
      section: 'The plan',
      ownAlt: null,
      alt: 'A diagram',
      changeset: open.changeset.id,
    },
    {
      state: 'draft',
      contentVersion: '1.x',
      locale: 'es',
      slug: 'guia',
      path: '/document/nodes/0/2/1/src',
      kind: 'image',
      section: null,
      ownAlt: 'Un diagrama',
      alt: 'Un diagrama',
      changeset: null,
    },
    {
      state: 'published',
      contentVersion: '1.x',
      locale: 'en',
      slug: 'guide',
      path: '/document/nodes/2/3/1/src',
      kind: 'image',
      section: 'Setup',
      ownAlt: null,
      alt: 'A diagram',
      changeset: null,
    },
    {
      state: 'published',
      contentVersion: '2.x',
      locale: 'en',
      slug: 'guide',
      path: '/document/nodes/2/3/1/src',
      kind: 'image',
      section: 'Setup',
      ownAlt: null,
      alt: 'A diagram',
      changeset: null,
    },
  ])
  expect(listed.counts).toEqual({ published: 2, draft: 1, changeset: 1 })
  expect(listed.nextCursor).toBeNull()
  expect(shown(spanish.usages).map((usage) => usage.slug)).toEqual(['guia'])
  expect(spanish.counts).toEqual({ published: 0, draft: 1, changeset: 0 })
})

it('pages the uses with a cursor, and refuses one it did not give', async () => {
  const world = await setUp()
  for (const slug of ['one', 'two', 'three']) {
    await draft(world, {
      collection: 'docs',
      locale: 'en',
      slug,
      markdown: page(slug, `![](asset:${ASSET})`),
    })
  }

  const first = await world.call('list_asset_usages', { id: ASSET, limit: 2 })
  const second = await world.call('list_asset_usages', {
    id: ASSET,
    limit: 2,
    cursor: first.nextCursor,
  })

  expect([first.usages.length, second.usages.length, second.nextCursor]).toEqual([2, 1, null])
  expect(new Set([...first.usages, ...second.usages].map((usage) => usage.entry.slug))).toEqual(
    new Set(['one', 'two', 'three']),
  )
  await expect(
    world.call('list_asset_usages', { id: ASSET, cursor: 'bm90IGEgY3Vyc29y' }),
  ).rejects.toThrow('The cursor is not valid for this listing.')
  expect(await world.call('list_asset_usages', { id: 'ast_ffffffffffffffffffffffffff' })).toEqual({
    outcome: 'not_found',
  })
})
