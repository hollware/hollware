import { OPERATIONS, siteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import { jobStep } from '../../src/site/jobs.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedSite } from '../support/sites.ts'
import { storeOf } from '../support/store.ts'
import { PRICING } from './block-world.ts'
import { agent, warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-14T12:00:00.000Z')

const CREATE = OPERATIONS.find((operation) => operation.name === 'create_content_version')

const DEFINITION = siteDefinitionData.parse({
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/docs/:slug/' },
    },
  },
  blocks: {
    pricing: {
      ...PRICING,
      revision: 1,
      slots: { default: { markdown: true } },
      allowedIn: { collections: ['docs'], topLevel: true },
    },
  },
})

const page = (lead: string, ...plans: readonly string[]) =>
  `---\ntitle: Guide\n---\n\n${lead}\n\n## Plans\n\n${plans.map((plan) => `::pricing{plan="${plan}" :cost="10"}\nFor ${plan}.\n::\n`).join('\n')}`

async function setUp() {
  const key = `blocks-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const store = storeOf(env.DB, { now: () => NOW })
  const token: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
  }
  const context = (receipts = false): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal: token,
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
  const writer = () => agent(context())
  const read = async (collection: string, more: { changeset?: string; published?: boolean } = {}) =>
    writer().getEntry({
      collection,
      locale: 'en',
      slug: 'guide',
      formats: ['markdown'],
      blocks: true,
      ...more,
    })
  const live = async (collection: string, markdown: string) => {
    const found = await read(collection)
    const saved = await writer().updateDraft({
      id: found.entry?.id ?? '',
      version: found.entry?.version ?? 0,
      markdown,
    })
    if (saved.outcome !== 'saved') throw new Error(JSON.stringify(saved))
    const published = await writer().publish({
      id: found.entry?.id ?? '',
      version: saved.entry?.version ?? 0,
    })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    return (await read(collection, { published: true })).entry?.revision ?? ''
  }
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const created = await writer().createDraft({
    collection: 'docs',
    locale: 'en',
    slug: 'guide',
    markdown: page('Lead.', 'pro'),
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  const first = await writer().publish({ id: created.entry.id, version: created.entry.version })
  if (first.outcome !== 'published') throw new Error(JSON.stringify(first))
  if (CREATE === undefined) throw new Error('no create_content_version')
  await invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection: 'docs', key: '2.x', from: '1.x', mode: 'published' }),
    context(true),
  )
  const stub = env.SITES.get(env.SITES.idFromName(key))
  while (
    (await runInDurableObject(stub, (_: SiteStore, state) =>
      jobStep(state.storage, env.DB, NOW),
    )) !== null
  );
  await registry.refresh(env.DB, { force: true })
  return { writer, read, live }
}

const idsOf = (blocks: readonly { readonly id: string }[] | undefined) =>
  (blocks ?? []).map((block) => block.id)

describe('the ids of blocks across versions of the content', () => {
  it('copies the ids with each revision into a new version, and a port keeps them', async () => {
    const w = await setUp()
    const one = await w.read('docs', { published: true })
    const two = await w.read('docs@2', { published: true })
    const fix = await w.live('docs@2', page('Lead.', 'pro', 'team'))
    const fixed = await w.read('docs@2', { published: true })
    const changeset = (await w.writer().createChangeset({ title: 'Port' })).changeset.id

    const ported = await w.writer().portChange({ revision: fix, to: ['1.x'], changeset })
    const proposed = await w.read('docs', { changeset })

    expect(idsOf(one.blocks)).toHaveLength(1)
    expect(idsOf(two.blocks)).toEqual(idsOf(one.blocks))
    expect(ported.outcome).toBe('ported')
    expect(proposed.entry?.markdown).toContain('For team.')
    expect(idsOf(fixed.blocks).slice(0, 1)).toEqual(idsOf(one.blocks))
    expect(idsOf(proposed.blocks)).toEqual(idsOf(fixed.blocks))
  })
})
