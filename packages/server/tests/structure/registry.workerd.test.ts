import type { SiteDefinitionInput } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createSiteRegistry } from '../../src/structure/registry.ts'

const BLOG: SiteDefinitionInput = {
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    posts: {
      schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
      routes: { en: '/blog/:slug/' },
    },
  },
}

const withStyle = (styleGuide: string): SiteDefinitionInput => ({ ...BLOG, styleGuide })

function key(name: string): string {
  return `${name}-${crypto.randomUUID().slice(0, 8)}`
}

async function write(site: string, definition: unknown, version: number) {
  await env.DB.prepare(
    `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, ?2, ?3, 'now', 'now')
     ON CONFLICT (id) DO UPDATE SET definition = excluded.definition, version = excluded.version`,
  )
    .bind(site, definition === null ? null : JSON.stringify(definition), version)
    .run()
}

function clock(start = 0) {
  let now = start
  return { now: () => new Date(now), advance: (ms: number) => (now += ms) }
}

describe('the registry of sites', () => {
  it('serves the sites of D1 with a definition, and leaves out one without or in the trash', async () => {
    const [served, bare, trashed] = [key('served'), key('bare'), key('trashed')]
    await write(served, BLOG, 1)
    await write(bare, null, 0)
    await write(trashed, BLOG, 2)
    await env.DB.prepare("UPDATE sites SET deleted_at = 'now' WHERE id = ?").bind(trashed).run()
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })

    await registry.refresh(env.DB)

    expect(registry.sites.get(served)?.collections.get('posts')?.routes).toEqual({
      en: '/blog/:slug/',
    })
    expect([
      registry.keys.has(served),
      registry.keys.has(bare),
      registry.keys.has(trashed),
    ]).toEqual([true, false, false])
  })

  it('compiles a site again when its version moves, once its poll is stale', async () => {
    const site = key('moving')
    await write(site, withStyle('One.'), 1)
    const time = clock()
    const registry = createSiteRegistry({ now: time.now, log: () => undefined, pollMs: 1000 })
    await registry.refresh(env.DB)
    const first = registry.sites.get(site)

    await write(site, withStyle('Two.'), 2)
    await registry.refresh(env.DB)
    expect(registry.sites.get(site)).toBe(first)

    time.advance(1000)
    await registry.refresh(env.DB)
    expect(registry.sites.get(site)?.styleGuide).toBe('Two.')

    const second = registry.sites.get(site)
    time.advance(1000)
    await registry.refresh(env.DB)
    expect(registry.sites.get(site)).toBe(second)
  })

  it('keeps the last good copy of a site whose definition stops compiling, and logs it', async () => {
    const site = key('broken')
    await write(site, withStyle('Good.'), 1)
    const logs: object[] = []
    const registry = createSiteRegistry({
      now: () => new Date(0),
      log: (entry) => logs.push(entry),
    })
    await registry.refresh(env.DB)

    await write(site, { ...BLOG, defaultLocale: 'fr' }, 2)
    await registry.refresh(env.DB, { force: true })

    expect(registry.sites.get(site)?.styleGuide).toBe('Good.')
    expect(logs).toEqual([
      expect.objectContaining({ kind: 'site_definition_invalid', site, version: 2 }),
    ])
  })

  it('serves a site whose stored IndexNow names a secret, with IndexNow off, and logs it', async () => {
    const site = key('old-indexnow')
    const stored = {
      ...BLOG,
      url: 'https://example.com',
      events: { webhooks: [], indexNow: { key: 'INDEXNOW_KEY' } },
    }
    await write(site, stored, 1)
    const kept = key('new-indexnow')
    await write(
      kept,
      { ...stored, events: { webhooks: [], indexNow: { key: 'a1b2c3d4e5f60718' } } },
      1,
    )
    const logs: object[] = []
    const registry = createSiteRegistry({
      now: () => new Date(0),
      log: (entry) => logs.push(entry),
    })

    await registry.refresh(env.DB)

    expect(registry.sites.get(site)?.events.indexNow).toBe(null)
    expect(registry.sites.get(kept)?.events.indexNow).toEqual({ key: 'a1b2c3d4e5f60718' })
    const ours = logs.filter((entry) => [site, kept].includes(String(Reflect.get(entry, 'site'))))
    expect(ours).toEqual([expect.objectContaining({ kind: 'indexnow_off', site })])
  })

  it('moves a 0.x config once, as version 1 with a change of no actor, over a bare row only', async () => {
    const [bare, defined] = [key('moved'), key('kept')]
    await write(bare, null, 0)
    await write(defined, withStyle('Mine.'), 4)
    const seed = { [bare]: withStyle('Config.'), [defined]: withStyle('Config.') }
    const registry = createSiteRegistry({ seed, now: () => new Date(0), log: () => undefined })

    await registry.refresh(env.DB)
    await registry.refresh(env.DB, { force: true })

    expect(registry.sites.get(bare)?.styleGuide).toBe('Config.')
    expect(registry.sites.get(defined)?.styleGuide).toBe('Mine.')
    const changes = await env.DB.prepare(
      'SELECT site_id, version, actor_user_id, before FROM site_changes WHERE site_id IN (?1, ?2)',
    )
      .bind(bare, defined)
      .all()
    expect(changes.results).toEqual([
      { site_id: bare, version: 1, actor_user_id: null, before: null },
    ])
  })

  it('reads the tag of a served site from D1 at each call: the version of its definition and its content version', async () => {
    const site = key('tagged')
    await write(site, BLOG, 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    await registry.refresh(env.DB)
    const first = await registry.readTag(env.DB, env.DB, site)

    await env.DB.prepare('UPDATE sites SET content_version = content_version + 1 WHERE id = ?')
      .bind(site)
      .run()

    expect(first).toBe('1.0')
    expect(await registry.readTag(env.DB, env.DB, site)).toBe('1.1')
  })

  it('gives no tag to a site whose definition moved since its last refresh, nor to one it does not serve', async () => {
    const [moved, bare] = [key('moved'), key('untagged')]
    await write(moved, BLOG, 1)
    await write(bare, null, 0)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    await registry.refresh(env.DB)

    await write(moved, withStyle('Two.'), 2)

    expect(await registry.readTag(env.DB, env.DB, moved)).toBeUndefined()
    expect(await registry.readTag(env.DB, env.DB, bare)).toBeUndefined()
  })
})
