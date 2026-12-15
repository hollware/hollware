import { siteDefinitionData } from '@hollware/core'
import { env } from 'cloudflare:workers'

import type { Principal } from '../../src/auth/types.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedSite } from '../support/sites.ts'
import { routed, storeOf } from '../support/store.ts'
import { agent } from './support.ts'

export const NOW = new Date('2026-12-15T12:00:00.000Z')

export const DEFINITION = {
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/docs/:slug/' },
    },
  },
}

export const LIVE = {
  revision: 1,
  label: {},
  items: [
    { id: 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VW', depth: 0, label: { en: 'Home' }, link: { path: '/' } },
  ],
}

export async function setUp(definition: unknown = DEFINITION) {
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
  return {
    key,
    seeded,
    person,
    store,
    define,
    context,
    writer,
    draft,
    published,
    opened,
    approver,
    approved,
    live,
  }
}
