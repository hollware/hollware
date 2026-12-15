import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
  SITE_KEY,
} from '../v0.1/support/harness.ts'
import {
  BLOG,
  expectOutcome,
  field,
  HELP,
  isRecord,
  type Site,
  openSite,
} from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site

beforeAll(async () => {
  site = await openSite(server)
  const structure = await site.agent.call('get_structure', {})
  const definition = field(structure.output, 'definition')
  if (!isRecord(definition)) throw new Error(JSON.stringify(structure.output).slice(0, 600))
  expectOutcome(
    await site.agent.call('update_site', {
      version: Number(structure.output['version']),
      definition: { ...definition, localeFallbacks: { en: ['es'] } },
    }),
    'updated',
  )
})

afterAll(async () => {
  await server.close()
})

async function overHttp(path: string): Promise<unknown> {
  const response = await server.fetch(`${HOLLWARE_URL}${path}`, {
    headers: { authorization: `Bearer ${await seedOwnerToken(server)}` },
  })
  return response.json()
}

function listed(answer: unknown): [unknown, Set<string>] {
  const entries = field(answer, 'entries')
  return [
    field(answer, 'locales'),
    new Set(
      Array.isArray(entries)
        ? entries.map(
            (entry) => `${String(field(entry, 'locale'))}:${String(field(entry, 'slug'))}`,
          )
        : [],
    ),
  ]
}

describe('AC-2.2-6: a locale with no entry reads the one of the locale it falls back to, as the site says', () => {
  it('answers a site the entry, the path and the listing of the fallback with fallbackFor, and an agent the locale alone', async () => {
    const rpc = await site.rpc()

    const entry = await rpc.getEntry(SITE_KEY, 'help', 'cuenta', 'en')
    const alone = await rpc.getEntry(SITE_KEY, 'help', 'cuenta', 'en', { fallback: false })
    const path = await rpc.resolvePath(SITE_KEY, '/en/help/cuenta/')
    const help = await rpc.listEntries(SITE_KEY, 'help', { locale: 'en' })
    const blog = await rpc.listEntries(SITE_KEY, 'blog', { locale: 'en' })
    const overMcp = await site.agent.call('get_entry', {
      collection: 'help',
      locale: 'en',
      slug: 'cuenta',
    })
    const asked = await site.agent.call('get_entry', {
      collection: 'help',
      locale: 'en',
      slug: 'cuenta',
      fallback: true,
    })
    const resolved = await overHttp('/v1/resolve?path=/en/help/cuenta/')
    const unresolved = await overHttp('/v1/resolve?path=/en/help/cuenta/&fallback=false')

    expect([field(entry, 'entry', 'locale'), field(entry, 'fallbackFor')]).toEqual(['es', 'en'])
    expect(alone.outcome).toBe('not_found')
    expect(path).toEqual({
      outcome: 'ok',
      collection: 'help',
      locale: 'es',
      slug: 'cuenta',
      path: '/ayuda/cuenta/',
      fallbackFor: 'en',
    })
    expect(listed(help)).toEqual([['en', 'es'], new Set(HELP.map((page) => `es:${page.slug}`))])
    expect(listed(blog)).toEqual([['en', 'es'], new Set(BLOG.en.map((slug) => `en:${slug}`))])
    expect(overMcp.output['outcome']).toBe('not_found')
    expect([field(asked.output, 'entry', 'locale'), asked.output['fallbackFor']]).toEqual([
      'es',
      'en',
    ])
    expect([resolved, field(unresolved, 'outcome')]).toEqual([path, 'not_found'])
  })
})
