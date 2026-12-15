import {
  contracts,
  defineCollection,
  defineConfig,
  resolveConfig,
  type ResolvedSite,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import * as z from 'zod'

import type { ContentStore } from '../../src/ports.ts'
import { fixedClock } from '../db/support.ts'
import { routed, storeOf } from '../support/store.ts'
import {
  agent,
  ALL_SCOPES,
  BINDING,
  contextFor,
  newTenant,
  type ContextOptions,
} from './support.ts'
import { START } from './world.ts'

const help = defineCollection({
  schema: z.looseObject({ title: z.string().min(1) }),
  routes: { es: '/ayuda/:slug/', en: '/en/help/:slug/' },
  nesting: { maxDepth: 3 },
  contracts: [contracts.internalLinksResolve()],
})

const flat = defineCollection({
  schema: z.looseObject({ title: z.string().min(1) }),
  routes: { es: '/notas/:slug/', en: '/en/notes/:slug/' },
})

const posts = defineCollection({
  schema: z.looseObject({ title: z.string().min(1), date: z.iso.date() }),
  routes: { es: '/blog/:slug/', en: '/en/blog/:slug/' },
  sortBy: 'date',
})

export function helpSite(
  key: string,
  url?: string,
  more: Record<string, ReturnType<typeof defineCollection>> = {},
  localeFallbacks?: Readonly<Record<string, readonly string[]>>,
): ResolvedSite {
  const site = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          locales: ['es', 'en'],
          defaultLocale: 'es',
          collections: { help, notes: flat, posts, ...more },
          ...(url === undefined ? {} : { url }),
          ...(localeFallbacks === undefined ? {} : { localeFallbacks }),
        },
      },
    }),
  ).sites.get(key)
  if (site === undefined) throw new Error(`resolveConfig lost the site ${key}`)
  return site
}

export async function newHelp(
  label: string,
  wrap: (store: ContentStore) => ContentStore = (one) => one,
  url?: string,
  more?: Record<string, ReturnType<typeof defineCollection>>,
) {
  const owner = await newTenant(env.DB, label)
  const tenant = { ...owner, site: helpSite(owner.key, url, more) }
  const time = fixedClock(START)
  const plain = storeOf(env.DB, time.clock)
  const store = wrap(plain)
  const context = (options: Partial<ContextOptions> = {}, over: ContentStore = store) =>
    contextFor(tenant, over, { clock: time.clock, ...options })
  const writer = agent(context())
  const person: ContextOptions['principal'] = {
    kind: 'oauth',
    userId: owner.userId,
    clientId: 'https://hollware.test/admin/oauth-client.json',
    site: owner.key,
    scopes: ALL_SCOPES,
    person: { signIn: 'google', decideWith: null },
  }
  const approver = agent(context({ principal: person }))
  const operator = agent(context({ principal: person, receipts: true }))
  const page = async (slug: string, parent?: string, collection = 'help') => {
    const created = await writer.createDraft({
      collection,
      locale: 'es',
      slug,
      markdown: `---\ntitle: Página ${slug}\n---\n\nTexto de ${slug}.\n`,
      ...(parent === undefined ? {} : { parent }),
    })
    if (created.outcome !== 'saved' || created.entry === undefined) {
      throw new Error(`${slug} was not saved: ${JSON.stringify(created)}`)
    }
    return created.entry
  }
  const current = async (slug: string) => {
    const found = await writer.getEntry({ collection: 'help', locale: 'es', slug })
    if (found.entry === undefined) throw new Error(`${slug} is gone`)
    return found.entry
  }
  const publishAll = async (...slugs: string[]) => {
    for (const slug of slugs) {
      const entry = await current(slug)
      const published = await writer.publish({ id: entry.id, version: entry.version })
      if (published.outcome !== 'published') {
        throw new Error(`${slug} was not published: ${JSON.stringify(published)}`)
      }
    }
  }
  const seen = async (id: string) => {
    const read = await writer.getChangeset({ id })
    if (read.changeset === undefined || read.hash === undefined || read.base === undefined) {
      throw new Error(`no ChangeSet ${id}`)
    }
    return { generation: read.changeset.generation, hash: read.hash, base: read.base }
  }
  const base = async () => (await writer.listReleases({})).base
  return {
    tenant,
    time,
    plain,
    seen,
    base,
    context,
    writer,
    approver,
    operator,
    person,
    reader: context({ view: 'published', principal: BINDING }),
    page,
    current,
    publishAll,
  }
}

export async function rowsOf(site: string) {
  const { results } = await routed(env.DB, site)
    .prepare(
      `SELECT e.slug, e.slug_path, e.position, p.slug AS parent, p.slug_path AS parent_path
       FROM entries AS e LEFT JOIN entries AS p ON p.id = e.parent_id
      WHERE e.site_id = ?1 ORDER BY e.slug_path`,
    )
    .bind(site)
    .all<{
      slug: string
      slug_path: string
      position: number | null
      parent: string | null
      parent_path: string | null
    }>()
  return results
}
