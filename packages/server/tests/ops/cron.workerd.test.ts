import { newId, OPERATIONS, siteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { backupKey } from '../../src/backup/run.ts'
import { createCron, IN_TRASH } from '../../src/cron.ts'
import type { HollwareEnv } from '../../src/index.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import type { ContentStore } from '../../src/ports.ts'
import { siteDb } from '../../src/site/content.ts'
import { jobStep } from '../../src/site/jobs.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql, storeOf } from '../support/store.ts'
import { fakeContext } from '../http/support.ts'
import { agent, warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const DUE = '2026-12-15T04:00:00.000Z'
const TICK = '2026-12-15T05:00:00.000Z'
const SCOPES: Principal['scopes'] = [
  'schema:admin',
  'content:read',
  'content:write',
  'content:publish',
]
const collection = (route: string) => ({
  schema: { type: 'object', properties: { title: { type: 'string' } } },
  routes: { en: route },
})
const DEFINITION = siteDefinitionData.parse({
  url: 'https://docs.example',
  locales: ['en'],
  defaultLocale: 'en',
  audit: { retentionDays: 365 },
  collections: { docs: collection('/docs/:slug/'), news: collection('/news/:slug/') },
})

async function siteWithTwoVersions() {
  let now = new Date('2026-12-14T12:00:00.000Z')
  const clock = { now: () => now }
  const key = `cron-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  const scope =
    key +
    '@' +
    (await env.DB.prepare('SELECT created_at FROM sites WHERE id=?1')
      .bind(key)
      .first<string>('created_at'))
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  await env.DB.prepare('UPDATE tokens SET scopes = ?1 WHERE id = ?2')
    .bind(JSON.stringify(SCOPES), seeded.tokenId)
    .run()
  const registry = createSiteRegistry({ now: clock.now, log: () => undefined })
  await registry.refresh(env.DB)
  const store = storeOf(env.DB, clock)
  const token: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: SCOPES,
  }
  const person: Principal = {
    kind: 'oauth',
    userId: seeded.userId,
    clientId: 'https://hollware.test/admin/oauth-client.json',
    site: key,
    scopes: SCOPES,
    person: { signIn: 'google', decideWith: null },
  }
  const siteNow = () => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`The registry has no ${key}`)
    return site
  }
  const context = (principal: Principal = token, receipts = false): OperationContext => ({
    site: siteNow(),
    principal,
    view: 'head',
    store,
    clock,
    client: { name: 'cron-test' },
    requestId: 'req_cron',
    receipts,
    structure: {
      store: createStructureStore(env.DB, clock.now, (site) => siteDb(env, site)),
      changed: () => registry.refresh(env.DB, { force: true }),
    },
  })
  const writer = () => agent(context())
  const approver = () => agent(context(person))
  const draft = async (name: string, slug: string, changeset?: string) => {
    const made = await writer().createDraft({
      collection: name,
      locale: 'en',
      slug,
      markdown: `---\ntitle: ${slug}\n---\n\nThe page ${slug}.\n`,
      ...(changeset === undefined ? {} : { changeset }),
    })
    if (made.entry === undefined) throw new Error(JSON.stringify(made))
    return made.entry.id
  }
  const published = async (name: string, slug: string) => {
    const id = await draft(name, slug)
    await writer().publish({ id, version: 1 })
    return id
  }
  const scheduled = async (name: string, slug: string) => {
    const id = await draft(name, slug)
    const answer = await writer().publish({ id, version: 1, publishAt: DUE })
    if (answer.outcome !== 'scheduled') throw new Error(JSON.stringify(answer))
    return id
  }
  await published('docs', 'intro')
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const create = OPERATIONS.find((one) => one.name === 'create_content_version')
  if (create === undefined) throw new Error('No create_content_version')
  await invoke(
    handlers,
    create,
    create.input.parse({ collection: 'docs', key: '2.x', mode: 'published' }),
    context(token, true),
  )
  const stub = env.SITES.get(env.SITES.idFromName(key))
  let more = true
  while (more) {
    more = await runInDurableObject(
      stub,
      async (_: SiteStore, state) => (await jobStep(state.storage, env.DB, now)) !== null,
    )
  }
  await registry.refresh(env.DB, { force: true })
  const tick = async (replaced: Partial<HollwareEnv> = {}, at = TICK) => {
    now = new Date(at)
    const lines: Record<string, unknown>[] = []
    const { ctx, waited } = fakeContext()
    const served = registry.sites.get(key)
    const sites = new Map(served === undefined ? [] : [[key, served]])
    const cron = createCron({
      registry: {
        ...registry,
        sites,
        refresh: async (db, options) => {
          await registry.refresh(db, options)
          sites.clear()
          const site = registry.sites.get(key)
          if (site !== undefined) sites.set(key, site)
        },
      },
      clock,
      handlers,
      log: (line) => lines.push({ ...line }),
    })
    await cron.scheduled(
      { scheduledTime: now.getTime(), cron: '* * * * *', noRetry: () => undefined },
      { ...env, HOLLWARE_PUBLIC_URL: 'https://hollware.test', AGENTS: undefined, ...replaced },
      ctx,
    )
    await Promise.all(waited)
    return lines
  }
  const activation = async (change: (changeset: string) => Promise<unknown>) => {
    const id = (await writer().createChangeset({ title: 'Later' })).changeset.id
    await change(id)
    const asked = await writer().requestReview({ changeset: id })
    const read = await writer().getChangeset({ id })
    const seen = {
      generation: read.changeset?.generation ?? 0,
      hash: read.hash ?? '',
      base: read.base ?? { activationSeq: 0, releaseId: null },
    }
    await approver().approveReview({ id: asked.changesetReview?.id ?? '', seen })
    const answer = await approver().activateChangeset({
      id,
      generation: seen.generation,
      publishAt: DUE,
    })
    expect(answer.outcome).toBe('scheduled')
    return id
  }
  return {
    key,
    siteNow,
    reread: () => registry.refresh(env.DB, { force: true }),
    activation,
    context,
    writer,
    approver,
    draft,
    published,
    scheduled,
    tick,
    archive: () =>
      writer().updateContentVersion({
        collection: 'docs',
        contentVersion: '2.x',
        maintenance: 'archived',
      }),
    removeNews: async () => {
      const { version } = await handlers.get_structure({}, context())
      return handlers.set_collection(
        { name: 'news', collection: null, version, confirm: true },
        context(),
      )
    },
    statusOf: async (id: string) =>
      (
        await siteSql(key)
          .prepare('SELECT status FROM entries WHERE id = ?1')
          .bind(id)
          .first<{ status: string }>()
      )?.status,
    scope,
    backedUp: async () => (await env.BACKUPS.head(backupKey(scope, '2026-12-15'))) !== null,
  }
}

describe('what can no longer run when its time comes', () => {
  it.for([
    ['an archived version', 'docs@2', 'archive', 'archived'],
    ['a collection since removed', 'news', 'removeNews', 'unknown_collection'],
  ] as const)(
    'an entry of %s goes back to a draft once, and the others and the backup go on',
    async ([, name, change, code]) => {
      const site = await siteWithTwoVersions()
      const stuck = await site.scheduled(name, 'stuck')
      const other = await site.scheduled('docs', 'other')
      await site[change]()

      const first = await site.tick()
      const second = await site.tick()

      expect([await site.statusOf(stuck), await site.statusOf(other)]).toEqual([
        'draft',
        'published',
      ])
      expect(
        first
          .filter((line) => line['entryId'] === stuck)
          .map((line) => [line['outcome'], line['again'] ?? null]),
      ).toEqual([
        [code, false],
        [code, null],
      ])
      expect(second.filter((line) => line['kind'] === 'schedule')).toEqual([])
      expect(await site.backedUp()).toBe(true)
    },
  )

  it('an unpublication of an archived version is dropped, and the entry stays live', async () => {
    const site = await siteWithTwoVersions()
    const id = await site.published('docs@2', 'extra')
    await site.writer().scheduleUnpublish({ id, unpublishAt: DUE })
    await site.archive()

    const lines = await site.tick()

    expect(
      lines.filter((line) => line['kind'] === 'unpublish_schedule').map((line) => line['outcome']),
    ).toEqual(['archived', 'archived'])
    expect(await site.backedUp()).toBe(true)
    expect(await site.statusOf(id)).toBe('published')
    expect((await site.tick()).filter((line) => line['kind'] === 'unpublish_schedule')).toEqual([])
  })

  it.for([
    ['docs@2', 'archive', 'archived'],
    ['news', 'removeNews', 'unknown_collection'],
  ] as const)(
    'an activation with an entry of %s fails with its reason, once',
    async ([name, change, code]) => {
      const site = await siteWithTwoVersions()
      await site.activation((id) => site.draft(name, 'born', id))
      await site[change]()

      const first = await site.tick()
      const second = await site.tick()

      expect(
        first.filter((line) => line['kind'] === 'schedule_activation').at(-1)?.['outcome'],
      ).toBe(code)
      expect(second.filter((line) => line['kind'] === 'schedule_activation')).toEqual([])
      expect(await site.backedUp()).toBe(true)
    },
  )
})

const failingBatches = (broken: () => boolean): D1Database =>
  new Proxy(env.DB, {
    get: (db, name) => {
      if (name === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (broken()) throw new Error('D1 is away')
          return db.batch(statements)
        }
      }
      const value: unknown = Reflect.get(db, name)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })

describe('the steps of the cron trigger', () => {
  it('go on after one that fails, which the log names', async () => {
    const site = await siteWithTwoVersions()
    await site.scheduled('docs', 'later')
    const sent: unknown[] = []

    const lines = await site.tick({
      BACKUPS: new Proxy(env.BACKUPS, {
        get: () => async () => {
          throw new Error('the bucket is away')
        },
      }),
      EVENTS: {
        sendBatch: async (messages: Iterable<unknown>) => void sent.push(...messages),
      },
    })

    expect(lines.filter((line) => line['kind'] === 'cron_failed')).toEqual([
      {
        kind: 'cron_failed',
        site: expect.any(String),
        step: 'backup',
        message: 'Error: the bucket is away',
      },
    ])
    expect(sent.length).toBeGreaterThan(0)
  })

  it('run once for a site whose definition an activation changes', async () => {
    const site = await siteWithTwoVersions()
    await site.activation((changeset) =>
      site.writer().setMenu({ changeset, name: 'main', revision: 0, items: [] }),
    )

    const lines = await site.tick({
      BACKUPS: new Proxy(env.BACKUPS, {
        get: () => async () => {
          throw new Error('the bucket is away')
        },
      }),
    })

    expect(
      lines
        .filter((line) => line['kind'] === 'schedule_activation' || line['kind'] === 'cron_failed')
        .map((line) => line['step'] ?? line['outcome']),
    ).toEqual(['activated', 'backup'])
    expect(Object.keys(site.siteNow().menus)).toEqual(['main'])
  })

  it('leave D1 the definition a scheduled activation could not write there, with an event after it', async () => {
    const site = await siteWithTwoVersions()
    await site.activation((changeset) =>
      site.writer().setMenu({ changeset, name: 'main', revision: 0, items: [] }),
    )
    const versions = async () => [
      await env.DB.prepare('SELECT version FROM sites WHERE id = ?1')
        .bind(site.key)
        .first<number>('version'),
      await siteSql(site.key)
        .prepare('SELECT version FROM sites WHERE id = ?1')
        .bind(site.key)
        .first<number>('version'),
    ]
    const events = async () =>
      (
        await siteSql(site.key)
          .prepare("SELECT id FROM outbox WHERE kind = 'site.changed'")
          .all<{ id: string }>()
      ).results.length
    let broken = true
    const away = failingBatches(() => broken)

    const first = await site.tick({ DB: away })
    const [behind, ahead] = await versions()
    const copied = await site.backedUp()
    await siteSql(site.key)
      .prepare('UPDATE sites SET updated_at = ?2 WHERE id = ?1')
      .bind(site.key, TICK)
      .run()
    const before = await events()
    const soon = await site.tick({}, '2026-12-15T05:00:59.999Z')
    const still = await site.tick({ DB: away }, '2026-12-15T05:01:00.000Z')
    const kept = await events()
    broken = false
    const sent: unknown[] = []
    const later = await site.tick(
      {
        EVENTS: {
          sendBatch: async (messages: Iterable<unknown>) => void sent.push(...messages),
        },
      },
      '2026-12-15T05:02:00.000Z',
    )
    const { results: history } = await env.DB.prepare(
      'SELECT version, after FROM site_changes WHERE site_id = ?1 ORDER BY version DESC LIMIT 1',
    )
      .bind(site.key)
      .all<{ version: number; after: string }>()

    expect(
      first
        .filter((line) => line['kind'] === 'schedule_activation')
        .map((line) => [line['outcome'], line['message']]),
    ).toEqual([
      ['activated', undefined],
      ['not_mirrored', 'Error: D1 is away'],
    ])
    expect((ahead ?? 0) - (behind ?? 0)).toBe(1)
    expect(copied).toBe(false)
    expect(first.filter((line) => line['kind'] === 'cron_deferred')).toEqual([
      { kind: 'cron_deferred', site: site.key, reason: 'definition_behind' },
    ])
    expect(soon.filter((line) => line['kind'] === 'definition_repaired')).toEqual([])
    expect(
      still.filter((line) => line['step'] === 'definition').map((line) => line['message']),
    ).toEqual(['Error: D1 is away'])
    expect(kept).toBe(before)
    expect(still.filter((line) => line['kind'] === 'definition_repaired')).toEqual([])
    expect(later.filter((line) => line['kind'] === 'definition_repaired')).toEqual([
      { kind: 'definition_repaired', site: site.key },
    ])
    expect(await versions()).toEqual([ahead, ahead])
    expect([await events(), sent.length]).toEqual([5, 6])
    expect(Object.keys(site.siteNow().menus)).toEqual(['main'])
    expect(history.map((row) => [row.version, Object.keys(JSON.parse(row.after).menus)])).toEqual([
      [ahead, ['main']],
    ])
  })

  it('run nothing scheduled by a definition the site left behind, and the rest by the one repaired', async () => {
    const site = await siteWithTwoVersions()
    const linked = await site.published('news', 'linked')
    await site.writer().scheduleUnpublish({ id: linked, unpublishAt: '2026-12-15T05:00:30.000Z' })
    await site.activation((changeset) =>
      site.writer().setMenu({
        changeset,
        name: 'main',
        revision: 0,
        items: [{ depth: 0, link: { entry: linked } }],
      }),
    )
    const told = (lines: readonly Record<string, unknown>[]) =>
      lines
        .filter((line) =>
          ['cron_deferred', 'definition_repaired', 'unpublish_schedule'].includes(
            String(line['kind']),
          ),
        )
        .map((line) => [line['kind'], line['outcome'] ?? line['reason'] ?? null])

    await site.tick({ DB: failingBatches(() => true) })
    await siteSql(site.key)
      .prepare('UPDATE sites SET updated_at = ?2 WHERE id = ?1')
      .bind(site.key, TICK)
      .run()
    const behind = await site.tick({}, '2026-12-15T05:00:59.000Z')
    const repaired = await site.tick({}, '2026-12-15T05:01:00.000Z')

    expect(told(behind)).toEqual([['cron_deferred', 'definition_behind']])
    expect(told(repaired)).toEqual([
      ['definition_repaired', null],
      ['unpublish_schedule', 'blocked'],
    ])
    expect(await site.statusOf(linked)).toBe('published')
  })

  it('send, delete and keep nothing by a definition the site left behind', async () => {
    const site = await siteWithTwoVersions()
    await siteSql(site.key)
      .prepare('UPDATE sites SET updated_at = ?2, version = version + 1 WHERE id = ?1')
      .bind(site.key, TICK)
      .run()
    await env.DB.prepare(
      `INSERT INTO audit_log (id, site_id, action, outcome, actor_kind, request_id, created_at, updated_at)
       VALUES (?1, ?2, 'entry.publish', 'ok', 'system', 'req_old', ?3, ?3)`,
    )
      .bind(`aud_${site.key}`, site.key, '2020-01-01T00:00:00.000Z')
      .run()
    const old = async () =>
      env.DB.prepare('SELECT count(*) AS n FROM audit_log WHERE id = ?1')
        .bind(`aud_${site.key}`)
        .first<number>('n')
    const sent: unknown[] = []
    const EVENTS = {
      sendBatch: async (messages: Iterable<unknown>) => void sent.push(...messages),
    }
    let repaired = false
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        if (name === 'prepare') {
          return (query: string) => {
            repaired ||= query.includes('site_changes')
            if (repaired && query === 'SELECT id, version, created_at AS createdAt FROM sites')
              throw new Error('D1 is away')
            return db.prepare(query)
          }
        }
        const value: unknown = Reflect.get(db, name)
        return typeof value === 'function' ? value.bind(db) : value
      },
    })

    const told = (lines: readonly Record<string, unknown>[]) =>
      lines.map((line) => String(line['kind'])).filter((kind) => /^(cron|definition)_/.test(kind))

    const behind = await site.tick({ EVENTS }, '2026-12-15T05:00:30.000Z')
    const unread = await site.tick({ EVENTS, DB }, '2026-12-15T05:01:00.000Z')
    const held = [sent.length, await site.backedUp(), await old()]
    await site.tick({ EVENTS }, '2026-12-15T05:02:00.000Z')

    expect(told(behind)).toEqual(['cron_deferred'])
    expect(told(unread)).toEqual(['definition_repaired', 'cron_failed', 'cron_deferred'])
    expect(held).toEqual([0, false, 1])
    expect([sent.length > 1, await site.backedUp(), await old()]).toEqual([true, true, 0])
  })

  it.each([
    ['two runs of the same parity', '2026-12-15T05:02:00.000Z', '2026-12-15T05:04:00.000Z'],
    ['two runs in a row', '2026-12-15T05:03:00.000Z', '2026-12-15T05:04:00.000Z'],
  ])(
    'take the disconnecting of apps a step further first on %s, with D1 failing after nine queries',
    async (_, first, second) => {
      const site = await siteWithTwoVersions()
      const leaving = (at: number) => `usr_apps_${String(at)}_${site.key}`
      const left = async (at: number) => {
        await env.DB.prepare(
          "INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES (?1, ?2, ?3, 1, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')",
        )
          .bind(`anm_${String(at)}_${site.key}`, site.key, leaving(at))
          .run()
        await env.OAUTH_KV.put(`grant:${leaving(at)}:app`, '{}')
      }
      let queries = 0
      const firsts: string[] = []
      const DB = new Proxy(env.DB, {
        get: (db, name) => {
          const value: unknown = Reflect.get(db, name)
          if (typeof value !== 'function') return value
          return (...args: unknown[]) => {
            if (queries === 0) firsts.push(name === 'prepare' ? String(args[0]) : String(name))
            if (name === 'prepare' || name === 'batch') queries += 1
            if (queries > 9) throw new Error('Too many API requests by single worker invocation')
            return Reflect.apply(value, db, args)
          }
        },
      })
      const run = async (at: string) => {
        queries = 0
        await site.tick({ DB }, at).catch(() => undefined)
        const { keys } = await env.OAUTH_KV.list({ prefix: `grant:usr_apps_` })
        return keys.filter(({ name }) => name.endsWith(`_${site.key}:app`)).map(({ name }) => name)
      }

      await left(1)
      const once = await run(first)
      await left(2)
      const twice = await run(second)

      expect([once, twice]).toEqual([[`grant:${leaving(1)}:app`], [`grant:${leaving(2)}:app`]])
      expect(firsts.map((query) => query.split(' (')[0])).toEqual([
        'INSERT INTO _hollware_meta',
        'INSERT INTO _hollware_meta',
      ])
    },
  )

  it('leave for the next run an event that comes with a definition newer than the one they read', async () => {
    const site = await siteWithTwoVersions()
    await site.tick()
    const event = newId('evt')
    let checks = Infinity
    const SITES = new Proxy(env.SITES, {
      get: (sites, name) => {
        const value: unknown = Reflect.get(sites, name)
        if (name !== 'get') return typeof value === 'function' ? value.bind(sites) : value
        return (id: DurableObjectId) => {
          const stub = sites.get(id)
          return new Proxy(stub, {
            get: (one, method) => {
              if (method !== 'run') return Reflect.get(one, method)
              return async (...args: Parameters<SiteStore['run']>) => {
                const answer = await one.run(...args)
                const reads =
                  args[1][0]?.query.startsWith('SELECT version,created_at FROM sites') === true
                if (reads && checks > 0) checks -= 1
                if (checks === 0) {
                  checks = -1
                  await siteSql(site.key)
                    .prepare(
                      'UPDATE sites SET version = version + 1, updated_at = ?2 WHERE id = ?1',
                    )
                    .bind(site.key, '2026-12-15T05:01:00.000Z')
                    .run()
                  await siteSql(site.key)
                    .prepare(
                      "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, '{}', NULL, ?3, ?3)",
                    )
                    .bind(event, site.key, '2026-12-15T05:01:00.000Z')
                    .run()
                }
                return answer
              }
            },
          })
        }
      },
    })
    await site.published('docs', 'later')
    const sent: { body: { id: string } }[] = []
    const EVENTS = {
      sendBatch: async (messages: Iterable<{ body: { id: string } }>) =>
        void sent.push(...messages),
    }
    checks = 3

    await site.tick({ SITES, EVENTS }, '2026-12-15T05:01:00.000Z')

    expect(checks).toBe(-1)
    expect(sent.map(({ body }) => body.id)).not.toContain(event)
  })

  it('delete no old backup once the definition moves while the one of today is kept', async () => {
    const site = await siteWithTwoVersions()
    await site.tick()
    const old = backupKey(site.scope, '2025-01-01')
    await env.BACKUPS.put(old, '{}')
    await env.BACKUPS.delete(backupKey(site.scope, '2026-12-15'))
    const behind = async () => {
      await siteSql(site.key)
        .prepare('UPDATE sites SET version = version + 1, updated_at = ?2 WHERE id = ?1')
        .bind(site.key, TICK)
        .run()
    }
    const BACKUPS = new Proxy(env.BACKUPS, {
      get: (bucket, name) => {
        const value: unknown = Reflect.get(bucket, name)
        if (name !== 'put') return typeof value === 'function' ? value.bind(bucket) : value
        return async (key: string, text: string) => {
          await bucket.put(key, text)
          await behind()
        }
      },
    })

    await site.tick({ BACKUPS })

    expect(await site.backedUp()).toBe(true)
    expect(await env.BACKUPS.head(old)).not.toBeNull()
  })

  const movingAt = (site: string, method: keyof ContentStore, when: 'before' | 'after') => {
    let left = 1
    const move = async () => {
      left -= 1
      await siteSql(site)
        .prepare('UPDATE sites SET version = version + 1, updated_at = ?2 WHERE id = ?1')
        .bind(site, TICK)
        .run()
    }
    const SITES = new Proxy(env.SITES, {
      get: (sites, name) => {
        const value: unknown = Reflect.get(sites, name)
        if (name !== 'get') return typeof value === 'function' ? value.bind(sites) : value
        return (id: DurableObjectId) =>
          new Proxy(sites.get(id), {
            get: (one, called) => {
              if (called !== 'call') return Reflect.get(one, called)
              return async (...args: Parameters<SiteStore['call']>) => {
                const now = args[0] === method && left > 0
                if (now && when === 'before') await move()
                const answer = await one.call(...args)
                if (now && when === 'after') await move()
                return answer
              }
            },
          })
      },
    })
    return { SITES, left: () => left }
  }

  const waiting = async (site: string) =>
    siteSql(site)
      .prepare(
        `SELECT (SELECT count(*) FROM schedules WHERE site_id = ?1)
          + (SELECT count(*) FROM unpublishes WHERE site_id = ?1)
          + (SELECT count(*) FROM activation_jobs WHERE site_id = ?1 AND state = 'scheduled') AS due`,
      )
      .bind(site)
      .first<number>('due')

  it('leave for the next run what is due once the definition moves while the first of them runs', async () => {
    const site = await siteWithTwoVersions()
    const ids = [await site.scheduled('news', 'one'), await site.scheduled('news', 'two')]
    const { SITES, left } = movingAt(site.key, 'publish', 'after')

    await site.tick({ SITES })

    expect(left()).toBe(0)
    expect(await Promise.all(ids.map((id) => site.statusOf(id)))).toEqual([
      'published',
      'scheduled',
    ])
  })

  it.for(['publish', 'unpublish', 'activateChangeset', 'changesetDefinition'] as const)(
    'leave for the next run what runs by a definition that moves before %s',
    async (method) => {
      const site = await siteWithTwoVersions()
      const activates = method === 'activateChangeset' || method === 'changesetDefinition'
      if (method === 'publish') await site.scheduled('news', 'one')
      if (method === 'unpublish') {
        const id = await site.published('news', 'one')
        await site.writer().scheduleUnpublish({ id, unpublishAt: DUE })
      }
      if (activates) await site.activation((changeset) => site.draft('news', 'born', changeset))
      const { SITES, left } = movingAt(site.key, method, 'before')
      await site.tick({ SITES })

      expect([left(), await waiting(site.key)]).toEqual([0, 1])
    },
  )

  it.for([
    ['cancelSchedules', 'archived'],
    ['dropDueUnpublish', 'archived'],
    ['failActivation', 'archived'],
    ['failActivation', 'void'],
  ] as const)(
    'leave for the next run what is refused by a definition that moves before %s, when it is %s',
    async ([method, why]) => {
      const site = await siteWithTwoVersions()
      if (method === 'cancelSchedules') await site.scheduled('docs@2', 'one')
      if (method === 'dropDueUnpublish') {
        const id = await site.published('docs@2', 'one')
        await site.writer().scheduleUnpublish({ id, unpublishAt: DUE })
      }
      if (method === 'failActivation') {
        await site.activation((changeset) => site.draft('docs@2', 'born', changeset))
      }
      if (why === 'void') await site.published('news', 'meanwhile')
      else await site.archive()
      const { SITES, left } = movingAt(site.key, method, 'before')

      await site.tick({ SITES })

      expect([left(), await waiting(site.key)]).toEqual([0, 1])
    },
  )

  it('read no revision by a definition the site left behind, and read it by the one repaired', async () => {
    const site = await siteWithTwoVersions()
    const id = await site.published('news', 'unread')
    const sql = siteSql(site.key)
    await sql
      .prepare(
        'DELETE FROM revision_sections WHERE revision_id IN (SELECT id FROM revisions WHERE entry_id = ?1)',
      )
      .bind(id)
      .run()
    await sql
      .prepare(
        "UPDATE revisions SET schema_version = NULL, pipeline_version = '1' WHERE entry_id = ?1",
      )
      .bind(id)
      .run()
    await sql
      .prepare(
        `INSERT INTO indexed_fields (id, site_id, collection, field, created_at, updated_at)
          VALUES (?1, ?2, 'news', 'title', ?3, ?3)`,
      )
      .bind(`idx_${site.key}`, site.key, DUE)
      .run()
    await sql
      .prepare('UPDATE sites SET version = version + 1, updated_at = ?2 WHERE id = ?1')
      .bind(site.key, TICK)
      .run()
    await env.DB.prepare(
      "UPDATE sites SET definition = json_remove(definition, '$.collections.news') WHERE id = ?1",
    )
      .bind(site.key)
      .run()
    await site.reread()
    const read = async () =>
      sql
        .prepare(
          `SELECT schema_version AS schema, pipeline_version AS pipeline,
            (SELECT count(*) FROM indexed_fields WHERE field = 'title') AS fields
            FROM revisions WHERE entry_id = ?1`,
        )
        .bind(id)
        .first<{ schema: string | null; pipeline: string; fields: number }>()

    await site.tick()
    const behind = await read()
    await site.tick({}, '2026-12-15T05:01:00.000Z')

    expect(behind).toEqual({ schema: null, pipeline: '1', fields: 1 })
    expect(await read()).toEqual({
      schema: expect.stringMatching(/^.+$/),
      pipeline: '4',
      fields: 0,
    })
  })

  it('serve again a site restored while D1 was away', async () => {
    const site = await siteWithTwoVersions()
    const marked = async (deleted: string | null, at: string) =>
      siteSql(site.key)
        .prepare(
          'UPDATE sites SET deleted_at = ?2, updated_at = ?3, version = version + 1 WHERE id = ?1',
        )
        .bind(site.key, deleted, at)
        .run()
    await marked(DUE, DUE)
    await site.tick()
    await marked(null, TICK)

    const own = (lines: readonly Record<string, unknown>[]) =>
      lines
        .filter((line) => line['site'] === site.key && line['kind'] !== 'reparse')
        .map((line) => line['kind'])
    const soon = own(await site.tick({}, '2026-12-15T05:00:59.000Z'))
    const later = own(await site.tick({}, '2026-12-15T05:01:00.000Z'))

    expect(soon).toEqual([])
    expect(later).toEqual(['definition_repaired', 'backup'])
    const { results } = await env.DB.prepare(
      'SELECT before IS NULL AS made, after IS NULL AS gone FROM site_changes WHERE site_id = ?1 ORDER BY version DESC LIMIT 2',
    )
      .bind(site.key)
      .all()
    expect(results).toEqual([
      { made: 1, gone: 0 },
      { made: 0, gone: 1 },
    ])
    expect(site.siteNow().key).toBe(site.key)
  })

  it('go on for the others when D1 does not say which sites are in the trash', async () => {
    const site = await siteWithTwoVersions()
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        const value: unknown = Reflect.get(db, name)
        if (name !== 'prepare') return typeof value === 'function' ? value.bind(db) : value
        return (sql: string) => {
          if (sql === IN_TRASH) throw new Error('away')
          return db.prepare(sql)
        }
      },
    })

    const lines = await site.tick({ DB })

    expect(lines.filter((line) => line['kind'] === 'cron_failed')).toEqual([
      { kind: 'cron_failed', site: null, message: 'Error: away' },
    ])
    expect(await site.backedUp()).toBe(true)
  })

  it('look for restored sites in five of the trash a minute, and in all of it in turn', async () => {
    const trashed = Array.from({ length: 7 }, (_, at) => `trash-${at}-${crypto.randomUUID()}`)
    for (const id of trashed) {
      await seedSite(env.DB, id)
      await env.DB.prepare('UPDATE sites SET deleted_at = ?2 WHERE id = ?1').bind(id, DUE).run()
    }
    const count =
      (await env.DB.prepare(
        'SELECT count(*) AS n FROM sites WHERE deleted_at IS NOT NULL',
      ).first<number>('n')) ?? 0
    const pages: string[][] = []
    for (let minute = 0; minute < count; minute += 1) {
      const { results } = await env.DB.prepare(IN_TRASH).bind(minute, 5).all<{ id: string }>()
      pages.push(results.map(({ id }) => id))
    }
    const asked: unknown[] = []
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        const value: unknown = Reflect.get(db, name)
        if (name !== 'prepare') return typeof value === 'function' ? value.bind(db) : value
        return (sql: string) => {
          if (sql !== IN_TRASH) return db.prepare(sql)
          return {
            bind: (...values: unknown[]) => {
              asked.push(values)
              return db.prepare(sql).bind(...values)
            },
          }
        }
      },
    })
    await (await siteWithTwoVersions()).tick({ DB })

    expect(Math.max(...pages.map((page) => page.length))).toBe(5)
    expect(trashed.filter((id) => !pages.flat().includes(id))).toEqual([])
    expect(asked).toEqual([[29_955_180, 5]])
  })

  it('cancel by hand what waits for its time in a version since archived', async () => {
    const site = await siteWithTwoVersions()
    const id = await site.scheduled('docs@2', 'stuck')
    await site.archive()

    const answer = await site.writer().unpublish({ id })

    expect([answer.outcome, await site.statusOf(id)]).toEqual(['unpublished', 'draft'])
  })

  it('do nothing more for a site in the trash that D1 still served', async () => {
    const site = await siteWithTwoVersions()
    await siteSql(site.key)
      .prepare(
        'UPDATE sites SET deleted_at = ?2, updated_at = ?2, version = version + 1 WHERE id = ?1',
      )
      .bind(site.key, DUE)
      .run()

    const lines = await site.tick()

    expect(lines).toEqual([{ kind: 'definition_repaired', site: site.key }])
    expect(await site.backedUp()).toBe(false)
  })
})
