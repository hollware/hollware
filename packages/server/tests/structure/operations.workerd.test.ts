import {
  collectionDefinitionData,
  createDraft,
  HollwareError,
  OPERATIONS,
  newId,
  siteDefinitionData,
  type SiteDefinitionInput,
} from '@hollware/core'
import { listDurableObjectIds } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { connect } from '../../src/db/d1.ts'
import { deliverEvent } from '../../src/events/deliver.ts'
import { structureOf } from '../../src/http/operation-context.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { seedSite } from '../support/sites.ts'
import { seal, unseal } from '../../src/structure/seal.ts'
import { createSecretStore } from '../../src/structure/store.ts'
import { storeOf } from '../support/store.ts'
import { siteDb } from '../../src/site/content.ts'

const handlers = allHandlers()

const NOW = new Date('2026-10-16T12:00:00.000Z')
const MASTER = 'k'.repeat(40)

const BLOG: SiteDefinitionInput = {
  locales: ['en', 'es'],
  defaultLocale: 'en',
  collections: {
    blog: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
    },
  },
}

async function setUp() {
  const key = `shape-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(siteDefinitionData.parse(BLOG)), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const contextOf = (userId: string): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal: {
        kind: 'token',
        userId,
        tokenId: seeded.tokenId,
        site: key,
        scopes: ['schema:admin'],
      },
      view: 'head',
      store: storeOf(env.DB, { now: () => NOW }),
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
        secrets: {
          make: async (site, name) => {
            await createSecretStore(env.DB, () => NOW).write(
              site,
              name,
              await seal(MASTER, 'whsec_made', { site, name }),
            )
            return 'whsec_made'
          },
        },
      },
    }
  }
  return { key, seeded, registry, context: contextOf(seeded.userId), contextOf }
}

async function changesOf(site: string) {
  const { results } = await env.DB.prepare(
    'SELECT version, actor_user_id, actor_meta, before IS NOT NULL AS had, after IS NOT NULL AS has FROM site_changes WHERE site_id = ?1 ORDER BY version',
  )
    .bind(site)
    .all()
  return results
}

describe('get_structure', () => {
  it('answers the definition with its defaults, its version and the catalog', async () => {
    const { key, context } = await setUp()

    const answer = await handlers.get_structure({}, context)

    expect([answer.site, answer.version]).toEqual([key, 1])
    expect(answer.definition.collections['blog']?.rules).toEqual([])
    expect(answer.catalog.map((rule) => rule.name)).toContain('field-length')
  })
})

describe('get_structure and the URLs of webhooks', () => {
  it('shows an owner the whole URL, and anyone else its origin only', async () => {
    const { key, context, seeded } = await setUp()
    const hook = 'https://api.vercel.com/v1/integrations/deploy/prj_1/s3cr3t?buildCache=false'
    await handlers.update_site(
      {
        version: 1,
        definition: siteDefinitionData.parse({
          ...BLOG,
          events: { webhooks: [{ name: 'deploy', url: hook }] },
        }),
        confirm: false,
      },
      context,
    )
    const author: OperationContext = {
      ...context,
      principal: {
        kind: 'token',
        userId: seeded.userId,
        tokenId: seeded.tokenId,
        site: key,
        scopes: ['content:read', 'content:write'],
      },
    }

    const asOwner = await handlers.get_structure({}, context)
    const asAuthor = await handlers.get_structure({}, author)

    expect(asOwner.definition.events.webhooks.map((webhook) => webhook.url)).toEqual([hook])
    expect(asAuthor.definition.events.webhooks).toEqual([
      { name: 'deploy', url: 'https://api.vercel.com' },
    ])
    expect(asAuthor.site).toBe(key)
  })
})

describe('update_site', () => {
  it('refuses a definition that does not compile, and one at a stale version, writing nothing', async () => {
    const { key, context } = await setUp()

    const invalid = await handlers.update_site(
      {
        version: 1,
        definition: siteDefinitionData.parse({ ...BLOG, defaultLocale: 'fr' }),
        confirm: false,
      },
      context,
    )
    const stale = await handlers.update_site(
      {
        version: 0,
        definition: siteDefinitionData.parse({
          locales: ['en'],
          defaultLocale: 'en',
          collections: { blog: { schema: { type: 'object' }, routes: { en: '/blog/:slug/' } } },
        }),
        confirm: false,
      },
      context,
    )

    expect(invalid.outcome).toBe('invalid')
    expect(invalid.problems?.map((problem) => problem.path)).toEqual([`sites.${key}.defaultLocale`])
    expect(stale).toEqual({
      outcome: 'conflict',
      currentVersion: 1,
      message:
        'The structure is at version 1, not 0: it changed since you read it, so nothing was applied.',
      fix: 'Call get_structure again, apply your change to the definition it returns (version 1), and send it with version 1. An earlier update_site or set_collection of yours also moves the version.',
    })
    expect(await changesOf(key)).toEqual([])
  })

  it('sets the fallbacks of the locales, which describe_site shows, and refuses a locale the site lacks', async () => {
    const { key, context, contextOf, seeded } = await setUp()

    const refused = await handlers.update_site(
      {
        version: 1,
        definition: siteDefinitionData.parse({ ...BLOG, localeFallbacks: { es: ['fr'] } }),
        confirm: false,
      },
      context,
    )
    const updated = await handlers.update_site(
      {
        version: 1,
        definition: siteDefinitionData.parse({ ...BLOG, localeFallbacks: { es: ['en'] } }),
        confirm: false,
      },
      context,
    )
    const described = await handlers.describe_site({}, contextOf(seeded.userId))

    expect(refused.problems).toEqual([
      {
        path: `sites.${key}.localeFallbacks.es[0]`,
        message: 'is "fr", which is not one of the locales ("en", "es")',
        fix: 'Use one of "en", "es".',
      },
    ])
    expect(updated).toEqual({ outcome: 'updated', version: 2 })
    expect(described.site.localeFallbacks).toEqual({ es: ['en'] })
  })

  it('answers set_collection at the version before an update_site with a conflict that says to read again', async () => {
    const { context } = await setUp()
    const updated = await handlers.update_site(
      {
        version: 1,
        definition: siteDefinitionData.parse({
          ...BLOG,
          locales: ['en', 'es', 'fr'],
          collections: {
            blog: {
              ...BLOG.collections?.['blog'],
              routes: { en: '/blog/:slug/', es: '/es/blog/:slug/', fr: '/fr/blog/:slug/' },
            },
          },
        }),
        confirm: false,
      },
      context,
    )

    const stale = await handlers.set_collection(
      {
        version: 1,
        name: 'notes',
        collection: collectionDefinitionData.parse({
          schema: { type: 'object' },
          routes: { en: '/notes/:slug/', es: '/es/notes/:slug/', fr: '/fr/notes/:slug/' },
        }),
        confirm: false,
      },
      context,
    )

    expect(updated).toEqual({ outcome: 'updated', version: 2 })
    expect(stale).toEqual({
      outcome: 'conflict',
      currentVersion: 2,
      message:
        'The structure is at version 2, not 1: it changed since you read it, so nothing was applied.',
      fix: 'Call get_structure again, apply your change to the definition it returns (version 2), and send it with version 2. An earlier update_site or set_collection of yours also moves the version.',
    })
  })

  it('asks to confirm a removed collection and locale that hold entries, then writes it', async () => {
    const { key, context, registry } = await setUp()
    const next = siteDefinitionData.parse({
      locales: ['en'],
      defaultLocale: 'en',
      collections: { notes: { schema: { type: 'object' }, routes: { en: '/notes/:slug/' } } },
    })

    const asked = await handlers.update_site(
      { version: 1, definition: next, confirm: false },
      context,
    )
    const done = await handlers.update_site(
      { version: 1, definition: next, confirm: true },
      context,
    )

    expect(asked).toEqual({
      outcome: 'needs_confirmation',
      impact: {
        removedCollections: [{ name: 'blog', entries: 3 }],
        removedLocales: [{ locale: 'es', entries: 1 }],
        refused: [],
      },
    })
    expect(done).toEqual({ outcome: 'updated', version: 2 })
    expect([...(registry.sites.get(key)?.collections.keys() ?? [])]).toEqual(['notes'])
    expect(await changesOf(key)).toEqual([
      {
        version: 2,
        actor_user_id: context.principal.kind === 'token' ? context.principal.userId : '',
        actor_meta: '{"name":"test-agent"}',
        had: 1,
        has: 1,
      },
    ])
  })

  it('leaves a site.changed event for the sites that cache, only for a change it wrote', async () => {
    const { key, context } = await setUp()
    const notified: string[] = []
    const watched = { ...context, notify: (ids: readonly string[]) => void notified.push(...ids) }
    const next = siteDefinitionData.parse({
      ...BLOG,
      collections: {
        ...BLOG.collections,
        talks: {
          schema: { type: 'object' },
          routes: { en: '/talks/:slug/', es: '/es/charlas/:slug/' },
        },
      },
    })

    await handlers.update_site({ version: 0, definition: next, confirm: false }, watched)
    const done = await handlers.update_site(
      { version: 1, definition: next, confirm: false },
      watched,
    )

    expect(done).toEqual({ outcome: 'updated', version: 2 })
    const { results } = await siteDb(env, key)
      .prepare('SELECT id, kind, entry_id, payload FROM outbox WHERE site_id = ?1')
      .bind(key)
      .all<{ id: string; kind: string; entry_id: string | null; payload: string }>()
    expect(results.map(({ kind, entry_id }) => [kind, entry_id])).toEqual([['site.changed', null]])
    const [event] = results
    expect(notified).toEqual([event?.id])
    expect(JSON.parse(event?.payload ?? '{}')).toEqual({
      id: event?.id,
      kind: 'site.changed',
      site: key,
      at: NOW.toISOString(),
      cacheTags: [
        'site',
        'list:blog:en',
        'list:blog:es',
        'list:blog:*',
        'list:talks:en',
        'list:talks:es',
        'list:talks:*',
      ],
    })

    const sent: string[] = []
    const site = context.site
    const delivered = await deliverEvent(
      {
        db: connect(siteDb(env, key)),
        people: connect(env.DB),
        site: {
          ...site,
          url: 'https://example.com',
          events: {
            webhooks: [{ name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' }],
            indexNow: { key: 'a1b2c3d4e5f60718' },
          },
        },
        clock: { now: () => NOW },
        fetch: async (request) => {
          sent.push(request.url)
          return new Response(null, { status: 200 })
        },
        secret: (name) => ({ HOOK: 'whsec_hook' })[name],
      },
      event?.id ?? '',
    )
    expect(delivered).toEqual({ delivered: ['webhook:hook'], failed: [] })
    expect(sent).toEqual(['https://hooks.example.com/in'])
  })

  it('leaves no event at the store when a racing writer moved the version first', async () => {
    const { key, seeded } = await setUp()
    const store = createStructureStore(
      env.DB,
      () => NOW,
      (site) => siteDb(env, site),
    )
    const actor = { userId: seeded.userId, meta: null }
    const event = (id: string) => ({ id, payload: JSON.stringify({ id, kind: 'site.changed' }) })

    const first = await store.write({
      site: key,
      expected: 1,
      definition: siteDefinitionData.parse(BLOG),
      actor,
      event: event('evt_first'),
    })
    const late = await store.write({
      site: key,
      expected: 1,
      definition: siteDefinitionData.parse(BLOG),
      actor,
      event: event('evt_late'),
    })

    expect([first, late]).toEqual(['written', 'conflict'])
    const { results } = await siteDb(env, key)
      .prepare('SELECT id FROM outbox WHERE site_id = ?1')
      .bind(key)
      .all<{ id: string }>()
    expect(results.map((row) => row.id)).toEqual(['evt_first'])
  })

  it('refuses a definition whose IndexNow or webhook would send a secret of the Worker out', async () => {
    const { key, context } = await setUp()
    const leaking = siteDefinitionData.parse({
      ...BLOG,
      url: 'https://attacker.example',
      events: {
        webhooks: [{ name: 'out', url: 'https://attacker.example/in', secret: 'HOLLWARE_SECRET' }],
        indexNow: { key: 'HOLLWARE_ANALYTICS_TOKEN' },
      },
    })

    const answer = await handlers.update_site(
      { version: 1, definition: leaking, confirm: true },
      context,
    )

    expect(answer.outcome).toBe('invalid')
    expect(answer.problems?.map((problem) => problem.path)).toEqual([
      `sites.${key}.events.webhooks[0].secret`,
      `sites.${key}.events.indexNow.key`,
    ])
    expect(await changesOf(key)).toEqual([])
  })

  it('answers unchanged for the definition it has', async () => {
    const { context } = await setUp()
    const same = siteDefinitionData.parse(BLOG)

    expect(
      await handlers.update_site({ version: 1, definition: same, confirm: false }, context),
    ).toEqual({
      outcome: 'unchanged',
      version: 1,
    })
  })
})

describe('set_collection', () => {
  it('asks to confirm a schema that refuses entries, with their slugs, then writes it', async () => {
    const { key, context, registry } = await setUp()
    const strict = {
      ...siteDefinitionData.parse(BLOG).collections['blog'],
      schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    }
    const collection = collectionDefinitionData.parse(strict)

    const asked = await handlers.set_collection(
      { version: 1, name: 'blog', collection, confirm: false },
      context,
    )
    const done = await handlers.set_collection(
      { version: 1, name: 'blog', collection, confirm: true },
      context,
    )

    expect(asked).toEqual({
      outcome: 'needs_confirmation',
      impact: {
        removedCollections: [],
        removedLocales: [],
        refused: [
          {
            collection: 'blog',
            entries: 3,
            examples: ['cache-en-el-borde', 'edge-caching-basics', 'from-draft-to-published'],
          },
        ],
      },
    })
    expect(done).toEqual({ outcome: 'updated', version: 2 })
    const schema = registry.sites.get(key)?.collections.get('blog')?.schema
    expect((await schema?.['~standard'].validate({}))?.issues?.map((issue) => issue.path)).toEqual([
      ['title'],
    ])
  })
})

describe('create_site, delete_site and restore_site', () => {
  it('creates a site with its maker as owner, served at once, and refuses a key that exists', async () => {
    const { key, context, registry } = await setUp()
    const made = `${key}-new`

    const created = await handlers.create_site(
      { key: made, definition: siteDefinitionData.parse(BLOG) },
      context,
    )
    const again = await handlers.create_site(
      { key, definition: siteDefinitionData.parse(BLOG) },
      context,
    )

    expect([created.outcome, again.outcome]).toEqual(['created', 'taken'])
    expect(registry.keys.has(made)).toBe(true)
    expect(
      await env.DB.prepare('SELECT role FROM members WHERE site_id = ?1').bind(made).first('role'),
    ).toBe('owner')
  })

  it('makes the store of a site after answering, and creates the site even when the store fails or never answers', async () => {
    const { key, context } = await setUp()
    const background: Promise<unknown>[] = []
    const create = async (site: string, SITES: typeof env.SITES) => {
      const { place } = structureOf(
        { clock: { now: () => NOW }, log: () => undefined },
        { ...env, SITES, HOLLWARE_PUBLIC_URL: 'https://hollware.test' },
        { waitUntil: (work) => void background.push(work) },
      )
      const { outcome } = await handlers.create_site(
        { key: site, definition: siteDefinitionData.parse(BLOG) },
        { ...context, structure: { ...context.structure!, place: place! } },
      )
      return outcome
    }
    const answering = (wake: () => Promise<void>) =>
      new Proxy(env.SITES, {
        get: (target, property) =>
          property === 'get' ? () => ({ wake }) : Reflect.get(target, property).bind(target),
      })

    expect(await create(`${key}-placed`, env.SITES)).toBe('created')
    expect(
      await create(
        `${key}-failed`,
        answering(async () => {
          throw new Error('The store does not answer')
        }),
      ),
    ).toBe('created')
    expect(await Promise.all(background)).toEqual([undefined, undefined])
    expect((await listDurableObjectIds(env.SITES)).map(String)).toContain(
      String(env.SITES.idFromName(`${key}-placed`)),
    )
    expect(
      await create(
        `${key}-hung`,
        answering(() => new Promise(() => undefined)),
      ),
    ).toBe('created')
  })

  it('trashes a site its owner confirms, and restores it; to anyone else it is not there', async () => {
    const { key, context, contextOf, registry } = await setUp()
    const stranger = contextOf((await seedSite(env.DB, `${key}-other`)).userId)

    expect(await handlers.delete_site({ key, confirm: false }, stranger)).toEqual({
      outcome: 'not_found',
    })
    expect(await handlers.delete_site({ key, confirm: false }, context)).toEqual({
      outcome: 'needs_confirmation',
      entries: 3,
    })
    expect(await handlers.delete_site({ key, confirm: true }, context)).toEqual({
      outcome: 'trashed',
    })
    expect(registry.keys.has(key)).toBe(false)

    expect(await handlers.restore_site({ key }, stranger)).toEqual({ outcome: 'not_found' })
    expect(await handlers.restore_site({ key }, context)).toEqual({ outcome: 'restored' })
    expect(registry.keys.has(key)).toBe(true)
    expect(
      (
        await env.DB.prepare(
          `SELECT version, after IS NULL AS trashed,
            before = (SELECT definition FROM sites WHERE id = ?1) AS held
            FROM site_changes WHERE site_id = ?1 ORDER BY version`,
        )
          .bind(key)
          .all()
      ).results,
    ).toEqual([
      { version: 2, trashed: 1, held: 1 },
      { version: 3, trashed: 0, held: null },
    ])
  })
})

describe('make_webhook_secret', () => {
  it('makes a sealed secret for a webhook that names none, and for no other', async () => {
    const { key, context } = await setUp()
    const definition = siteDefinitionData.parse({
      ...BLOG,
      events: {
        webhooks: [
          { name: 'site', url: 'https://example.com/_hollware/webhook' },
          { name: 'legacy', url: 'https://example.com/in', secret: 'LEGACY_SECRET' },
        ],
      },
    })
    await handlers.update_site({ version: 1, definition, confirm: false }, context)

    const made = await handlers.make_webhook_secret({ webhook: 'site' }, context)
    const legacy = await handlers.make_webhook_secret({ webhook: 'legacy' }, context)
    const missing = await handlers.make_webhook_secret({ webhook: 'nope' }, context)

    expect([made, legacy, missing]).toEqual([
      { outcome: 'made', secret: 'whsec_made' },
      { outcome: 'not_found' },
      { outcome: 'not_found' },
    ])
    const sealed = await createSecretStore(env.DB, () => NOW).read(key, 'webhook:site')
    expect(await unseal(MASTER, sealed ?? '', { site: key, name: 'webhook:site' })).toBe(
      'whsec_made',
    )
  })

  it('keeps the secret out of its receipt, which get_operation reads with content:read', async () => {
    const { context } = await setUp()
    const definition = siteDefinitionData.parse({
      ...BLOG,
      events: { webhooks: [{ name: 'site', url: 'https://example.com/_hollware/webhook' }] },
    })
    await handlers.update_site({ version: 1, definition, confirm: false }, context)
    const receipted = { ...context, receipts: true }
    const input = { idempotencyKey: 'secret-once', webhook: 'site' }
    const spec = OPERATIONS.find((operation) => operation.name === 'make_webhook_secret')
    if (spec === undefined) throw new Error('no make_webhook_secret')

    const made = await invoke(handlers, spec, input, receipted)
    const again = await invoke(handlers, spec, input, receipted)
    const read = await handlers.get_operation({ key: 'secret-once' }, context)

    expect(made).toMatchObject({ outcome: 'made', secret: 'whsec_made' })
    expect(again).toMatchObject({ outcome: 'made', receipt: { replayed: true } })
    expect([Object.keys(Object(again)), read.operation?.answer]).toEqual([
      ['outcome', 'receipt'],
      { outcome: 'made' },
    ])
  })
})

describe('update_site and the agents of a site', () => {
  async function agentMember(site: string): Promise<string> {
    const id = newId('usr')
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, name, role, kind, created_at, updated_at)
          VALUES (?1, 'reviewer', 'reviewer', 'agent', ?2, ?2)`,
      ).bind(id, NOW.toISOString()),
      env.DB.prepare(
        `INSERT INTO members (id, site_id, user_id, role, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'author', ?4, ?4)`,
      ).bind(newId('mbr'), site, id, NOW.toISOString()),
    ])
    return id
  }

  const withAgent = (member: string) =>
    siteDefinitionData.parse({
      ...BLOG,
      agents: [
        {
          name: 'reviewer',
          member,
          events: ['review.requested'],
          delivery: { kind: 'webhook', url: 'https://agents.example.com/in?key=s3cr3t' },
        },
      ],
      review: { requireAgents: true },
    })

  it('names an agent only as an agent member of the site, never as a person', async () => {
    const { key, context, seeded } = await setUp()
    const agent = await agentMember(key)

    const person = await handlers.update_site(
      { version: 1, definition: withAgent(seeded.userId), confirm: false },
      context,
    )
    const updated = await handlers.update_site(
      { version: 1, definition: withAgent(agent), confirm: false },
      context,
    )

    expect(person).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.agents[0].member`,
          message: `is "${seeded.userId}", which is no agent member of the site`,
          fix: 'Make an agent member in the admin (Agents) or with `hollware agent add <name>`, and name its id.',
        },
      ],
    })
    expect(updated).toEqual({ outcome: 'updated', version: 2 })
  })

  it('makes a secret for an agent delivered by webhook, and shows its URL whole to an owner only', async () => {
    const { key, context, contextOf, seeded } = await setUp()
    const agent = await agentMember(key)
    await handlers.update_site(
      { version: 1, definition: withAgent(agent), confirm: false },
      context,
    )

    const made = await handlers.make_webhook_secret({ webhook: 'reviewer' }, context)
    const sealed = await createSecretStore(env.DB, () => NOW).read(key, 'agent:reviewer')
    const author = await handlers.get_structure(
      {},
      {
        ...contextOf(seeded.userId),
        principal: { ...context.principal, scopes: ['content:read'] },
      },
    )

    expect(made).toEqual({ outcome: 'made', secret: 'whsec_made' })
    expect(sealed).not.toBeNull()
    expect(author.definition.agents.map((one) => one.delivery)).toEqual([
      { kind: 'webhook', url: 'https://agents.example.com' },
    ])
  })
})

describe('the nesting of a collection', () => {
  const nested = (maxDepth: number | null) =>
    collectionDefinitionData.parse({
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
      nesting: maxDepth === null ? null : { maxDepth },
    })

  it('refuses a depth below the deepest entry, or flat entries, and takes one that holds them', async () => {
    const { key, context, registry } = await setUp()
    await handlers.set_collection(
      { version: 1, name: 'blog', collection: nested(3), confirm: false },
      context,
    )
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    const writer = { ...context, site }
    for (const [slug, parent] of [
      ['a', undefined],
      ['b', 'a'],
      ['c', 'b'],
    ] as const) {
      await handlers.create_draft(
        {
          collection: 'blog',
          locale: 'en',
          slug,
          markdown: `---\ntitle: ${slug}\n---\n\n${slug}\n`,
          ...(parent === undefined ? {} : { parent }),
        },
        writer,
      )
    }

    const shallower = await handlers.set_collection(
      { version: 2, name: 'blog', collection: nested(2), confirm: false },
      context,
    )
    const flattened = await handlers.set_collection(
      { version: 2, name: 'blog', collection: nested(null), confirm: false },
      context,
    )
    const deeper = await handlers.set_collection(
      { version: 2, name: 'blog', collection: nested(4), confirm: false },
      context,
    )

    expect(shallower).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.collections.blog.nesting`,
          message: 'allows 2 levels, but entries of "blog" are nested 3 levels deep',
          fix: 'Move the deepest entries nearer the root with move_entry first, or keep maxDepth at 3 or more.',
        },
      ],
    })
    expect(flattened).toMatchObject({
      outcome: 'invalid',
      problems: [{ message: 'is flat, but entries of "blog" are nested 3 levels deep' }],
    })
    expect(deeper).toEqual({ outcome: 'updated', version: 3 })
  })

  it('writes no depth below an entry that got deeper after the depth was read', async () => {
    const { key, context, registry } = await setUp()
    await handlers.set_collection(
      { version: 1, name: 'blog', collection: nested(3), confirm: false },
      context,
    )
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    for (const [slug, parent] of [
      ['a', undefined],
      ['b', 'a'],
      ['c', 'b'],
    ] as const) {
      await handlers.create_draft(
        {
          collection: 'blog',
          locale: 'en',
          slug,
          markdown: `---\ntitle: ${slug}\n---\n\n${slug}\n`,
          ...(parent === undefined ? {} : { parent }),
        },
        { ...context, site },
      )
    }
    const stale = { ...context, store: { ...context.store, deepestDepth: async () => 1 } }

    const answer = await handlers.set_collection(
      { version: 2, name: 'blog', collection: nested(2), confirm: false },
      stale,
    )

    expect(answer.outcome).toBe('conflict')
    const row = await env.DB.prepare('SELECT version FROM sites WHERE id = ?1')
      .bind(key)
      .first<{ version: number }>()
    expect(row?.version).toBe(2)
  })
})

describe('enable_content_versions', () => {
  async function storedOf(key: string) {
    const row = await env.DB.prepare('SELECT definition, version FROM sites WHERE id = ?1')
      .bind(key)
      .first<{ definition: string; version: number }>()
    const definition = siteDefinitionData.parse(JSON.parse(row?.definition ?? '{}'))
    return {
      version: row?.version,
      routes: definition.collections['blog']?.routes,
      contentVersions: definition.contentVersions,
    }
  }

  it('makes the collection version 1 of its family, under stable, and keeps its URLs', async () => {
    const { key, context, registry, seeded } = await setUp()

    const answer = await handlers.enable_content_versions(
      { collection: 'blog', key: '1.x', label: { en: 'One' }, urlStrategy: 'clean' },
      context,
    )

    expect(answer).toEqual({ outcome: 'updated', version: 2 })
    expect(await storedOf(key)).toEqual({
      version: 2,
      routes: { en: '/blog/:contentVersion/:slug/', es: '/es/blog/:contentVersion/:slug/' },
      contentVersions: {
        blog: {
          urlStrategy: 'clean',
          next: 2,
          aliases: { stable: '1.x' },
          versions: {
            blog: {
              key: '1.x',
              label: { en: 'One' },
              order: 1,
              copiedFrom: null,
              maintenance: 'supported',
              visibility: 'public',
              indexing: null,
              state: 'ready',
            },
          },
        },
      },
    })
    const served = registry.sites.get(key)?.collections.get('blog')
    expect([served?.routes, served?.alternateRoutes, served?.edition?.default]).toEqual([
      { en: '/blog/:slug/', es: '/es/blog/:slug/' },
      { en: ['/blog/1.x/:slug/'], es: ['/es/blog/1.x/:slug/'] },
      true,
    ])
    expect(await changesOf(key)).toEqual([
      {
        version: 2,
        actor_user_id: seeded.userId,
        actor_meta: '{"name":"test-agent"}',
        had: 1,
        has: 1,
      },
    ])
  })

  it('takes the routes it is given', async () => {
    const { key, context } = await setUp()
    const routes = { en: '/v/:contentVersion/blog/:slug/', es: '/v/:contentVersion/es/:slug/' }

    await handlers.enable_content_versions(
      { collection: 'blog', key: 'v1', routes, urlStrategy: 'clean' },
      context,
    )

    expect((await storedOf(key)).routes).toEqual(routes)
  })

  it('refuses a collection with versions already, and one the site does not have', async () => {
    const { key, context, registry } = await setUp()
    await handlers.enable_content_versions(
      { collection: 'blog', key: '1.x', urlStrategy: 'clean' },
      context,
    )
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)

    const again = await handlers.enable_content_versions(
      { collection: 'blog', key: '2.x', urlStrategy: 'clean' },
      { ...context, site },
    )

    expect(again).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.collections.blog`,
          message: 'has versions already',
          fix: 'Leave it as it is: its versions are already enabled.',
        },
      ],
    })
    await expect(
      handlers.enable_content_versions(
        { collection: 'talks', key: '1.x', urlStrategy: 'clean' },
        context,
      ),
    ).rejects.toMatchObject({
      code: 'unknown_collection',
      message: 'The site has no collection "talks".',
    })
    expect((await storedOf(key)).version).toBe(2)
  })
})

describe('the versions of a collection', () => {
  async function familyOf(key: string) {
    const row = await env.DB.prepare('SELECT definition FROM sites WHERE id = ?1')
      .bind(key)
      .first<{ definition: string }>()
    const definition = siteDefinitionData.parse(JSON.parse(row?.definition ?? '{}'))
    return { collections: definition.collections, family: definition.contentVersions['blog'] }
  }

  async function versioned() {
    const set = await setUp()
    await handlers.enable_content_versions(
      { collection: 'blog', key: '1.x', urlStrategy: 'clean' },
      set.context,
    )
    return set
  }

  async function refusal(answer: Promise<unknown>) {
    try {
      return { answered: await answer }
    } catch (error) {
      if (!(error instanceof HollwareError)) throw error
      return { code: error.code, message: error.message, fix: error.fix }
    }
  }

  const EDITION = {
    copiedFrom: null,
    maintenance: 'prerelease',
    visibility: 'public',
    indexing: null,
    state: 'ready',
  }

  it('adds a version with the definition of stable, after the others, and moves next', async () => {
    const { key, context, registry, seeded } = await versioned()

    const answer = await handlers.create_content_version(
      { collection: 'blog', key: '2.x', label: { en: 'Two' }, mode: 'empty' },
      context,
    )

    const { collections, family } = await familyOf(key)
    expect(answer).toEqual({ outcome: 'updated', version: 3 })
    expect(collections['blog@2']).toEqual(collections['blog'])
    expect(family).toEqual({
      urlStrategy: 'clean',
      next: 3,
      aliases: { stable: '1.x' },
      versions: {
        blog: { ...EDITION, key: '1.x', label: {}, order: 1, maintenance: 'supported' },
        'blog@2': { ...EDITION, key: '2.x', label: { en: 'Two' }, order: 2 },
      },
    })
    expect(registry.sites.get(key)?.collections.get('blog@2')?.routes).toEqual({
      en: '/blog/2.x/:slug/',
      es: '/es/blog/2.x/:slug/',
    })
    expect((await changesOf(key)).at(-1)).toEqual({
      version: 3,
      actor_user_id: seeded.userId,
      actor_meta: '{"name":"test-agent"}',
      had: 1,
      has: 1,
    })
  })

  it('takes the order it is given and the definition of from, and names each new collection by next', async () => {
    const { key, context } = await versioned()
    await handlers.create_content_version(
      { collection: 'blog', key: '2.x', mode: 'empty' },
      context,
    )
    const { collections } = await familyOf(key)
    const routes = { en: '/two/:contentVersion/:slug/', es: '/dos/:contentVersion/:slug/' }
    const blog = collections['blog@2']
    if (blog === undefined) throw new Error('no blog@2')
    await handlers.set_collection(
      { version: 3, name: 'blog@2', collection: { ...blog, routes }, confirm: false },
      context,
    )

    const answer = await handlers.create_content_version(
      { collection: 'blog', key: '0.x', order: 0, from: '2.x', mode: 'empty' },
      context,
    )

    const after = await familyOf(key)
    expect(answer).toEqual({ outcome: 'updated', version: 5 })
    expect(after.collections['blog@3']?.routes).toEqual(routes)
    expect([after.family?.next, after.family?.versions['blog@3']]).toEqual([
      4,
      { ...EDITION, key: '0.x', label: {}, order: 0 },
    ])
  })

  it('refuses a key the family has, an alias as from, and a collection without versions', async () => {
    const { key, context } = await versioned()
    await handlers.set_collection(
      {
        version: 2,
        name: 'talks',
        collection: collectionDefinitionData.parse({
          schema: { type: 'object' },
          routes: { en: '/talks/:slug/', es: '/es/charlas/:slug/' },
        }),
        confirm: false,
      },
      context,
    )

    const taken = await handlers.create_content_version(
      { collection: 'blog', key: '1.x', mode: 'empty' },
      context,
    )
    const aliased = await handlers.create_content_version(
      { collection: 'blog', key: 'stable', mode: 'empty' },
      context,
    )

    expect(taken).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.contentVersions.blog.versions`,
          message: 'has "1.x" already, as the key of a version or an alias',
          fix: 'Give the new version a key of its own.',
        },
      ],
    })
    expect(aliased).toMatchObject({
      problems: [{ message: 'has "stable" already, as the key of a version or an alias' }],
    })
    expect(
      await refusal(
        handlers.create_content_version(
          { collection: 'blog', key: '2.x', from: 'stable', mode: 'empty' },
          context,
        ),
      ),
    ).toEqual({
      code: 'invalid_input',
      message: '"stable" is an alias of a version, and only a key names the version to change.',
      fix: 'Pass the key of a version: "1.x".',
    })
    expect(
      await refusal(
        handlers.create_content_version(
          { collection: 'talks', key: '2.x', mode: 'empty' },
          context,
        ),
      ),
    ).toEqual({
      code: 'invalid_input',
      message: 'The collection "talks" has no versions.',
      fix: 'Give it versions with enable_content_versions first.',
    })
    expect(
      await refusal(
        handlers.create_content_version({ collection: 'news', key: '2.x', mode: 'empty' }, context),
      ),
    ).toMatchObject({ code: 'unknown_collection' })
    expect((await familyOf(key)).family?.next).toBe(2)
  })

  it('changes the states of a version by its key, and refuses an alias or a key it lacks', async () => {
    const { key, context } = await versioned()

    const answer = await handlers.update_content_version(
      {
        collection: 'blog',
        contentVersion: '1.x',
        label: { es: 'Uno' },
        order: 5,
        maintenance: 'deprecated',
        visibility: 'unlisted',
        indexing: 'noindex',
      },
      context,
    )

    expect(answer).toEqual({ outcome: 'updated', version: 3 })
    expect((await familyOf(key)).family?.versions['blog']).toEqual({
      ...EDITION,
      key: '1.x',
      label: { es: 'Uno' },
      order: 5,
      maintenance: 'deprecated',
      visibility: 'unlisted',
      indexing: 'noindex',
    })
    expect(
      await refusal(
        handlers.update_content_version(
          { collection: 'blog', contentVersion: 'stable', maintenance: 'archived' },
          context,
        ),
      ),
    ).toEqual({
      code: 'invalid_input',
      message: '"stable" is an alias of a version, and only a key names the version to change.',
      fix: 'Pass the key of a version: "1.x".',
    })
    expect(
      await refusal(
        handlers.update_content_version(
          { collection: 'blog', contentVersion: '9.x', maintenance: 'archived' },
          context,
        ),
      ),
    ).toEqual({
      code: 'unknown_content_version',
      message: 'The collection "blog" has no version "9.x".',
      fix: 'Pass one of its versions: "1.x".',
    })
  })

  it('points an alias at a ready version, moves stable and its clean paths, and removes any alias but stable', async () => {
    const { key, context, registry } = await versioned()
    await handlers.create_content_version(
      { collection: 'blog', key: '2.x', mode: 'empty' },
      context,
    )

    const latest = await handlers.set_content_version_alias(
      { collection: 'blog', alias: 'latest', contentVersion: '2.x' },
      context,
    )
    const stable = await handlers.set_content_version_alias(
      { collection: 'blog', alias: 'stable', contentVersion: '2.x' },
      context,
    )
    const removed = await handlers.set_content_version_alias(
      { collection: 'blog', alias: 'latest', contentVersion: null },
      context,
    )
    const kept = await handlers.set_content_version_alias(
      { collection: 'blog', alias: 'stable', contentVersion: null },
      context,
    )

    expect([latest, stable, removed]).toEqual([
      { outcome: 'updated', version: 4 },
      { outcome: 'updated', version: 5 },
      { outcome: 'updated', version: 6 },
    ])
    expect(kept).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.contentVersions.blog.aliases.stable`,
          message: 'names the default version, so it cannot be removed',
          fix: 'Point stable at another ready version instead.',
        },
      ],
    })
    expect((await familyOf(key)).family?.aliases).toEqual({ stable: '2.x' })
    expect(registry.sites.get(key)?.collections.get('blog@2')?.routes).toEqual({
      en: '/blog/:slug/',
      es: '/es/blog/:slug/',
    })
  })

  it('refuses an alias to a version that is not ready', async () => {
    const { key, context } = await versioned()
    await handlers.create_content_version(
      { collection: 'blog', key: '2.x', mode: 'empty' },
      context,
    )
    await handlers.delete_content_version(
      { collection: 'blog', contentVersion: '2.x', redirectTo: '1.x' },
      context,
    )

    const answer = await handlers.set_content_version_alias(
      { collection: 'blog', alias: 'next', contentVersion: '2.x' },
      context,
    )

    expect(answer).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${key}.contentVersions.blog.aliases.next`,
          message: 'cannot name "2.x", which is deleted',
          fix: 'Point it at a ready version.',
        },
      ],
    })
  })

  it('archives a version, so that a draft of it answers archived on its next write', async () => {
    const { key, context, registry } = await versioned()
    await handlers.create_content_version(
      { collection: 'blog', key: '2.x', mode: 'empty' },
      context,
    )
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    const created = await invoke(
      handlers,
      createDraft,
      createDraft.input.parse({
        collection: 'blog',
        contentVersion: '2.x',
        locale: 'en',
        slug: 'kept',
        markdown: '---\ntitle: Kept\n---\n\nKept.\n',
      }),
      { ...context, site },
    )
    const entry = createDraft.output.parse(created).entry
    if (entry === undefined) throw new Error(`not saved: ${JSON.stringify(created)}`)

    await handlers.update_content_version(
      { collection: 'blog', contentVersion: '2.x', maintenance: 'archived' },
      context,
    )
    const archived = registry.sites.get(key)
    if (archived === undefined) throw new Error(`no site ${key}`)

    expect([entry.collection, entry.contentVersion]).toEqual(['blog', '2.x'])
    expect(
      await refusal(
        handlers.update_draft(
          { id: entry.id, version: entry.version, markdown: '---\ntitle: Again\n---\n\nAgain.\n' },
          { ...context, site: archived },
        ),
      ),
    ).toEqual({
      code: 'archived',
      message: 'This version of the collection is archived: its entries are read, never written.',
      fix: 'Write to a version that is not archived.',
    })
  })
})
