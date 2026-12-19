import { HollwareError, type SiteDefinitionInput } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { D1Like } from '../../src/db/d1.ts'
import { handlers } from '../../src/ops/index.ts'
import { createReadCache, createRpc } from '../../src/rpc/index.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry, type SiteRegistry } from '../../src/structure/registry.ts'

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

async function write(site: string, definition: unknown, version: number, createdAt = 'now') {
  await env.DB.prepare(
    `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'now')
     ON CONFLICT (id) DO UPDATE SET definition = excluded.definition, version = excluded.version`,
  )
    .bind(site, definition === null ? null : JSON.stringify(definition), version, createdAt)
    .run()
}

function around(
  statement: D1PreparedStatement,
  first: () => Promise<unknown>,
  then: () => Promise<unknown> = async () => undefined,
): D1PreparedStatement {
  return new Proxy(statement, {
    get: (target, name) => {
      if (name === 'bind') {
        return (...values: unknown[]) => around(target.bind(...values), first, then)
      }
      if (name === 'all') {
        return async () => {
          await first()
          const results = await target.all()
          await then()
          return results
        }
      }
      const value: unknown = Reflect.get(target, name)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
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

  it('stops serving a site D1 puts in the trash at its next version', async () => {
    const site = key('trashed-same')
    await write(site, BLOG, 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    await registry.refresh(env.DB)
    const before = registry.keys.has(site)

    await env.DB.prepare("UPDATE sites SET deleted_at = 'now', version = 2 WHERE id = ?1")
      .bind(site)
      .run()
    await registry.refresh(env.DB, { force: true })

    expect([before, registry.keys.has(site)]).toEqual([true, false])
  })

  it('serves the definition of a site made again that one cold refresh read, not the one another read before', async () => {
    const site = key('made-again-cold')
    await write(site, withStyle('One.'), 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    const paused = (
      reached: () => void,
      gate: Promise<unknown>,
      read: 'after' | 'before',
    ): D1Like => ({
      prepare: (query) => {
        if (!query.includes('WHERE id IN')) return env.DB.prepare(query)
        const pause = async () => {
          reached()
          await gate
        }
        return read === 'after'
          ? around(env.DB.prepare(query), async () => undefined, pause)
          : around(env.DB.prepare(query), pause)
      },
      batch: (statements) => env.DB.batch(statements),
    })
    const [listed, listedGate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const [read, readGate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const listing = registry.refresh(paused(listed.resolve, listedGate.promise, 'before'))
    await listed.promise
    const reading = registry.refresh(paused(read.resolve, readGate.promise, 'after'), {
      force: true,
    })
    await read.promise
    await env.DB.prepare('DELETE FROM sites WHERE id = ?1').bind(site).run()
    await write(site, withStyle('Two.'), 1, 'again')

    listedGate.resolve()
    await listing
    readGate.resolve()
    await reading

    expect(registry.sites.get(site)?.styleGuide).toBe('Two.')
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

  it.for([
    ['trashed', "deleted_at = 'now', version = version + 1"],
    ['left without a definition', 'definition = NULL, version = version + 1'],
  ] as const)(
    'serves no site %s between the two reads of a cold refresh, nor by another refresh that read it meanwhile, and logs nothing',
    async ([, change]) => {
      const site = key('between')
      await write(site, BLOG, 1)
      const logs: object[] = []
      const registry = createSiteRegistry({
        now: () => new Date(0),
        log: (entry) => {
          if (Reflect.get(entry, 'site') === site) logs.push(entry)
        },
      })
      const served: boolean[] = []
      const changing: D1Like = {
        prepare: (query) =>
          query.includes('WHERE id IN')
            ? around(env.DB.prepare(query), async () => {
                await registry.refresh(env.DB, { force: true })
                served.push(registry.keys.has(site))
                await env.DB.prepare(`UPDATE sites SET ${change} WHERE id = ?1`).bind(site).run()
              })
            : env.DB.prepare(query),
        batch: (statements) => env.DB.batch(statements),
      }

      await registry.refresh(changing)

      expect([served, registry.keys.has(site), registry.sites.has(site), logs]).toEqual([
        [true],
        false,
        false,
        [],
      ])
    },
  )

  it('keeps the newer version another refresh compiled while its own read of the definition was on its way', async () => {
    const site = key('overtaken')
    await write(site, withStyle('One.'), 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    const late: D1Like = {
      prepare: (query) =>
        query.includes('WHERE id IN')
          ? around(
              env.DB.prepare(query),
              async () => undefined,
              async () => {
                await write(site, withStyle('Two.'), 2)
                await registry.refresh(env.DB, { force: true })
              },
            )
          : env.DB.prepare(query),
      batch: (statements) => env.DB.batch(statements),
    }

    await registry.refresh(late)

    expect(registry.sites.get(site)?.styleGuide).toBe('Two.')
  })

  it.for([
    [
      'trashed before its read of the definition, and restored and read by a refresh after it',
      "deleted_at = 'now', version = 2",
      'deleted_at = NULL, version = 3',
      'One.',
    ],
    [
      'read live, then trashed and read by a refresh after it',
      'version = 1',
      "deleted_at = 'now', version = 2",
      undefined,
    ],
  ] as const)(
    'serves a site %s as the newer refresh read it',
    async ([, first, then, expected]) => {
      const site = key('raced')
      await write(site, withStyle('One.'), 1)
      const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
      const change = (set: string) =>
        env.DB.prepare(`UPDATE sites SET ${set} WHERE id = ?1`).bind(site).run()
      const late: D1Like = {
        prepare: (query) =>
          query.includes('WHERE id IN')
            ? around(
                env.DB.prepare(query),
                () => change(first),
                async () => {
                  await change(then)
                  await registry.refresh(env.DB, { force: true })
                },
              )
            : env.DB.prepare(query),
        batch: (statements) => env.DB.batch(statements),
      }

      await registry.refresh(late)

      expect([registry.keys.has(site), registry.sites.get(site)?.styleGuide]).toEqual([
        expected !== undefined,
        expected,
      ])
    },
  )

  it('reads no definition when no site moved since its last refresh', async () => {
    const site = key('still')
    await write(site, BLOG, 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    const asked: string[] = []
    const alone: D1Like = {
      prepare: (query) => {
        asked.push(query)
        return query.endsWith('FROM sites')
          ? env.DB.prepare(`${query} WHERE id = ?1`).bind(site)
          : env.DB.prepare(query)
      },
      batch: (statements) => env.DB.batch(statements),
    }
    await registry.refresh(alone)
    const first = asked.length

    await registry.refresh(alone, { force: true })

    expect([registry.keys.has(site), asked.slice(first)]).toEqual([
      true,
      ['SELECT id, version FROM sites'],
    ])
  })

  describe('a cached read, as the definition moves under it', () => {
    async function reader(
      site: string,
      moving: (content: D1Like, registry: SiteRegistry) => Promise<void>,
      ran: (
        queries: readonly string[],
        content: D1Like,
        registry: SiteRegistry,
      ) => Promise<void> = async () => undefined,
    ) {
      await write(site, withStyle('One.'), 1)
      const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
      await registry.refresh(env.DB)
      const content = siteDb(env, site)
      const asked: string[] = []
      const SITES = new Proxy(env.SITES, {
        get: (target, name) => {
          if (name !== 'get') {
            const value: unknown = Reflect.get(target, name)
            return typeof value === 'function' ? value.bind(target) : value
          }
          return (id: DurableObjectId) => ({
            run: async (...args: Parameters<SiteStore['run']>) => {
              const queries = args[1].map((statement) => statement.query)
              asked.push(...queries)
              const answered = await target.get(id).run(...args)
              if (move) await ran(queries, content, registry)
              return answered
            },
          })
        },
      })
      let move = false
      const rpc = createRpc(
        {
          sites: registry.sites,
          handlers,
          clock: clock(),
          log: () => undefined,
          refresh: (db, options) => registry.refresh(db, options),
          isCurrent: registry.isCurrent,
          reads: {
            cache: createReadCache(),
            tag: async (db, held, one) => {
              const tag = await registry.readTag(db, held, one)
              if (move) await moving(content, registry)
              return tag
            },
          },
        },
        { DB: env.DB, SITES },
      )
      const read = async () =>
        rpc.describeSite(site).then(
          ({ site: described }) => described.styleGuide,
          (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
        )
      const first = await read()
      move = true
      return { first, read, asked }
    }

    it('answers by the definition it serves, which moved after the read tag was read', async () => {
      const site = key('cached-moved')
      const { first, read } = await reader(site, async (content, registry) => {
        await write(site, withStyle('Two.'), 2)
        await content.prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(site).run()
        await registry.refresh(env.DB, { force: true })
      })

      expect([first, await read()]).toEqual(['One.', 'Two.'])
    })

    it('answers unavailable when the site holds a newer definition than the one it kept the answer by', async () => {
      const site = key('cached-held')
      const { first, read } = await reader(site, async (content) => {
        await content.prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(site).run()
      })

      expect([first, await read()]).toEqual(['One.', 'unavailable'])
    })

    it.for([
      ['a newer definition', 'version = 2'],
      ['no definition, in the trash', "deleted_at = 'now', version = 2"],
    ] as const)(
      'answers unavailable when the registry takes %s after the last read of the version the site holds',
      async ([, change]) => {
        const site = key('cached-after')
        let moved = false
        const { first, read } = await reader(
          site,
          async () => undefined,
          async (queries, content, registry) => {
            if (moved || !queries.includes('SELECT version FROM sites WHERE id = ?1')) return
            moved = true
            await env.DB.prepare(`UPDATE sites SET ${change} WHERE id = ?1`).bind(site).run()
            await content.prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(site).run()
            await registry.refresh(env.DB, { force: true })
          },
        )

        expect([first, await read(), moved]).toEqual(['One.', 'unavailable', true])
      },
    )

    it('asks the site the version it holds once per read, kept or not', async () => {
      const site = key('cached-asked')
      const { first, read, asked } = await reader(site, async () => undefined)
      await read()

      expect(first).toBe('One.')
      expect(asked.filter((query) => query === 'SELECT version FROM sites WHERE id = ?1')).toEqual([
        'SELECT version FROM sites WHERE id = ?1',
        'SELECT version FROM sites WHERE id = ?1',
      ])
    })
  })

  it('reads the tag of a served site from D1 at each call: the version of its definition and its content version', async () => {
    const site = key('tagged')
    await write(site, BLOG, 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    await registry.refresh(env.DB)
    const content = siteDb(env, site)
    const first = await registry.readTag(env.DB, content, site)

    await content
      .prepare('UPDATE sites SET content_version = content_version + 1 WHERE id = ?')
      .bind(site)
      .run()

    expect(first).toBe('1.0')
    expect(await registry.readTag(env.DB, content, site)).toBe('1.1')
  })

  it('answers a read by the definition D1 holds before its poll is stale, cached or not', async () => {
    const site = key('read-fresh')
    await write(site, withStyle('One.'), 1)
    const time = clock()
    const bindings = { DB: env.DB, SITES: env.SITES }
    const reader = async (cached: boolean) => {
      const registry = createSiteRegistry({ now: time.now, log: () => undefined, pollMs: 60_000 })
      await registry.refresh(env.DB)
      return createRpc(
        {
          sites: registry.sites,
          handlers,
          clock: time,
          log: () => undefined,
          refresh: (db, options) => registry.refresh(db, options),
          isCurrent: registry.isCurrent,
          ...(cached
            ? {
                reads: {
                  cache: createReadCache(),
                  tag: (db, content, one) => registry.readTag(db, content, one),
                },
              }
            : {}),
        },
        bindings,
      )
    }
    const readers = [await reader(true), await reader(false)]
    const styles = async () =>
      Promise.all(readers.map(async (rpc) => (await rpc.describeSite(site)).site.styleGuide))
    const before = await styles()

    await write(site, withStyle('Two.'), 2)

    expect([before, await styles()]).toEqual([
      ['One.', 'One.'],
      ['Two.', 'Two.'],
    ])
    const codeOf = async (read: Promise<unknown>) =>
      read.then(
        () => 'answered',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )
    expect(await Promise.all(readers.map((rpc) => codeOf(rpc.describeSite('missing'))))).toEqual([
      'invalid_input',
      'invalid_input',
    ])

    await siteDb(env, site)
      .prepare(
        "INSERT INTO sites (id, version, created_at, updated_at) VALUES (?1, 3, 'now', 'now') ON CONFLICT (id) DO UPDATE SET version = 3",
      )
      .bind(site)
      .run()

    expect(await Promise.all(readers.map((rpc) => codeOf(rpc.describeSite(site))))).toEqual([
      'unavailable',
      'unavailable',
    ])
  })

  it('answers no read whose content the site changed its definition under, nor keeps it', async () => {
    const site = key('read-under')
    await write(site, withStyle('One.'), 1)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    await registry.refresh(env.DB)
    const content = siteDb(env, site)
    await content.prepare('UPDATE sites SET version = 1 WHERE id = ?1').bind(site).run()
    let moving = true
    const rpc = createRpc(
      {
        sites: registry.sites,
        handlers: {
          ...handlers,
          describe_site: async (input, context) => {
            const answered = await handlers.describe_site(input, context)
            if (moving) {
              await content.prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(site).run()
            }
            return answered
          },
          get_entry: async (input, context) => {
            if (moving) {
              await content.prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(site).run()
            }
            return handlers.get_entry(input, context)
          },
        },
        clock: clock(),
        log: () => undefined,
        reads: {
          cache: createReadCache(),
          tag: (db, held, one) => registry.readTag(db, held, one),
        },
      },
      { DB: env.DB, SITES: env.SITES },
    )
    const read = async () =>
      rpc.describeSite(site).then(
        ({ site: described }) => described.styleGuide,
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

    const failed = async () =>
      rpc.getEntry(site, 'missing', 'missing', 'en').then(
        () => 'answered',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

    const under = await read()
    await content.prepare('UPDATE sites SET version = 1 WHERE id = ?1').bind(site).run()
    const failedUnder = await failed()
    moving = false
    await content.prepare('UPDATE sites SET version = 1 WHERE id = ?1').bind(site).run()

    expect([under, failedUnder, await read(), await failed()]).toEqual([
      'unavailable',
      'unavailable',
      'One.',
      'unknown_collection',
    ])
  })

  it('gives no tag to a site whose definition moved since its last refresh, nor to one it does not serve', async () => {
    const [moved, bare] = [key('moved'), key('untagged')]
    await write(moved, BLOG, 1)
    await write(bare, null, 0)
    const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
    await registry.refresh(env.DB)

    await write(moved, withStyle('Two.'), 2)

    expect(await registry.readTag(env.DB, siteDb(env, moved), moved)).toBeUndefined()
    expect(await registry.readTag(env.DB, siteDb(env, bare), bare)).toBeUndefined()
  })

  it('refuses the sites while D1 keeps the content of a site not moved to its SiteStore, and asks D1 no more once every site moved', async () => {
    const site = key('unmoved')
    await write(site, BLOG, 1)
    const asked: string[] = []
    const watched: D1Like = {
      prepare: (query) => {
        asked.push(query)
        return env.DB.prepare(query)
      },
      batch: (statements) => env.DB.batch(statements),
    }
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE entries (id text PRIMARY KEY NOT NULL)'),
      env.DB.prepare("ALTER TABLE sites ADD store text DEFAULT 'd1' NOT NULL"),
    ])
    try {
      const registry = createSiteRegistry({ now: () => new Date(0), log: () => undefined })
      const refused = await registry.refresh(watched).then(
        () => 'served',
        (error: unknown) => String(error),
      )
      await env.DB.prepare("UPDATE sites SET store = 'site'").run()
      await registry.refresh(watched, { force: true })
      await registry.refresh(watched, { force: true })

      expect(refused).toBe(
        'UnmovedSiteError: A site still keeps its content in D1, not in its SiteStore. Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.',
      )
      expect(registry.sites.has(site)).toBe(true)
      expect(asked.filter((query) => query.includes('sqlite_master'))).toHaveLength(2)
    } finally {
      await env.DB.batch([
        env.DB.prepare('DROP TABLE entries'),
        env.DB.prepare('ALTER TABLE sites DROP COLUMN store'),
      ])
    }
  })
})
