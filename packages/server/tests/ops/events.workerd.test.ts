import { verifyWebhook, type ResolvedSite } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { abandonEvent, completeEvent, pendEvent, recordAttempt } from '../../src/db/events.ts'
import {
  deliverEvent,
  INDEXNOW_ENDPOINT,
  wantedBy,
  type DeliveryDeps,
} from '../../src/events/deliver.ts'
import { consumeEvents, enqueue, sweepOutbox, type EventMessage } from '../../src/events/run.ts'
import { d1Over } from '../../src/site/sql.ts'
import { fakeSemantic } from '../semantic/fakes.ts'
import { agent, blogFrontmatter, warmUpComark } from './support.ts'
import { newWorld, START, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const SECRET = 'whsec_events'

function withEvents(site: ResolvedSite): ResolvedSite {
  return {
    ...site,
    url: 'https://example.com',
    events: {
      webhooks: [{ name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK_SECRET' }],
      indexNow: { key: 'a1b2c3d4e5f60718' },
    },
  }
}

function network(statuses: Record<string, number> = {}) {
  const sent: { url: string; body: string; headers: Headers }[] = []
  return {
    sent,
    fetch: async (request: Request) => {
      sent.push({ url: request.url, body: await request.text(), headers: request.headers })
      return new Response(null, { status: statuses[request.url] ?? 200 })
    },
  }
}

function deps(world: World, fetch: DeliveryDeps['fetch']): DeliveryDeps {
  return {
    db: connect(world.db),
    people: connect(env.DB),
    site: withEvents(world.tenant.site),
    clock: world.time.clock,
    fetch,
    secret: (name) => ({ HOOK_SECRET: SECRET })[name],
  }
}

function observed(world: World, before: (queries: string[]) => Promise<unknown>) {
  const site = world.tenant.key
  const stub = env.SITES.get(env.SITES.idFromName(site))
  return connect(
    d1Over(async (statements) => {
      await before(statements.map(({ query }) => query))
      return stub.run(
        site,
        statements.map(({ query, params }) => ({ query, params })),
      )
    }),
  )
}

async function outboxOf(world: World) {
  const { results } = await world.db
    .prepare('SELECT id, kind, payload, sent_at FROM outbox WHERE site_id = ?1 ORDER BY rowid')
    .bind(world.tenant.key)
    .all<{ id: string; kind: string; payload: string; sent_at: string | null }>()
  return results
}

async function published(world: World) {
  const writer = agent({ ...world.context(), site: withEvents(world.tenant.site) })
  const md = (slug: string) =>
    `${blogFrontmatter({ translationGroup: 'pair' })}\nText about ${slug}.\n`
  const en = await world.agent.createDraft({
    collection: 'blog',
    locale: 'en',
    slug: 'pair-en',
    markdown: md('en'),
  })
  await world.agent.createDraft({
    collection: 'blog',
    locale: 'es',
    slug: 'pair-es',
    markdown: md('es'),
  })
  if (en.entry === undefined) throw new Error(JSON.stringify(en))
  const answer = await writer.publish({ id: en.entry.id, version: 1 })
  expect(answer.outcome).toBe('published')
  return en.entry.id
}

describe('the outbox', () => {
  it('gets one event per write that happened, and none for a write that was refused', async () => {
    const world = await newWorld(env.DB, 'outbox')
    const id = await published(world)

    const stale = await world.agent.publish({ id, version: 1 })
    await world.agent.unpublish({ id })
    await world.agent.unpublish({ id })

    expect(stale.outcome).toBe('conflict')
    const rows = await outboxOf(world)
    expect(rows.map((row) => row.kind)).toEqual(['entry.published', 'entry.unpublished'])
    expect(JSON.parse(rows[0]?.payload ?? '{}')).toMatchObject({
      kind: 'entry.published',
      site: world.tenant.key,
      entry: { id, collection: 'blog', locale: 'en', slug: 'pair-en', translationGroup: 'pair' },
      path: '/en/blog/pair-en/',
      url: 'https://example.com/en/blog/pair-en/',
      cacheTags: [`entry:${id}`, 'list:blog:en', 'list:blog:*', 'group:blog:pair'],
    })
  })
})

describe('the outbox, at the store', () => {
  it('gets no event from a publish that a racing writer made stale', async () => {
    const world = await newWorld(env.DB, 'outbox-race')
    const id = await published(world)

    const answer = await world.store.publish(world.tenant.key, {
      entryId: id,
      expectedVersion: 1,
      verdict: { ok: true, phase: 'publish', errors: [], warnings: [], contractsHash: 'h' },
      acknowledged: [],
      actor: {
        kind: 'token',
        userId: world.tenant.userId,
        tokenId: world.tenant.tokenId,
        meta: null,
      },
      sortKey: '2026-10-13T10:00:00.000Z',
      event: { id: 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW', payload: '{"kind":"entry.published"}' },
    })

    expect(answer.outcome).toBe('conflict')
    expect((await outboxOf(world)).map((row) => row.id)).not.toContain(
      'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
    )
  })
})

describe('deliveries', () => {
  it('sign the webhook so that verifyWebhook accepts it, and tell IndexNow the URL', async () => {
    const world = await newWorld(env.DB, 'deliver')
    await published(world)
    const [event] = await outboxOf(world)
    const net = network()

    const result = await deliverEvent(deps(world, net.fetch), event?.id ?? '')

    expect(result).toEqual({ delivered: ['webhook:hook', 'indexnow'], failed: [] })
    const [hook, indexNow] = net.sent
    expect(hook?.url).toBe('https://hooks.example.com/in')
    expect(
      await verifyWebhook({
        secret: SECRET,
        body: hook?.body ?? '',
        headers: hook?.headers ?? new Headers(),
        now: Math.floor(Date.parse('2026-10-13T10:00:00.000Z') / 1000),
      }),
    ).toBe(true)
    expect([indexNow?.url, JSON.parse(indexNow?.body ?? '{}')]).toEqual([
      INDEXNOW_ENDPOINT,
      {
        host: 'example.com',
        key: 'a1b2c3d4e5f60718',
        urlList: ['https://example.com/en/blog/pair-en/'],
      },
    ])
  })

  it("sign with Hollware's own secret a webhook that names none, and fail one that has none yet", async () => {
    const world = await newWorld(env.DB, 'own-secret')
    await published(world)
    const [event] = await outboxOf(world)
    const own = (secrets: Record<string, string>): DeliveryDeps => ({
      ...deps(world, net.fetch),
      site: {
        ...withEvents(world.tenant.site),
        events: {
          webhooks: [{ name: 'hook', url: 'https://hooks.example.com/in', secret: null }],
          indexNow: null,
        },
      },
      ownSecret: async (webhook) => secrets[webhook],
    })
    const net = network()

    const without = await deliverEvent(own({}), event?.id ?? '')
    const signed = await deliverEvent(own({ hook: 'whsec_own' }), event?.id ?? '')

    expect([without, signed]).toEqual([
      { delivered: [], failed: ['webhook:hook'] },
      { delivered: ['webhook:hook'], failed: [] },
    ])
    const [hook] = net.sent
    expect(
      await verifyWebhook({
        secret: 'whsec_own',
        body: hook?.body ?? '',
        headers: hook?.headers ?? new Headers(),
        now: Math.floor(Date.parse('2026-10-13T10:00:00.000Z') / 1000),
      }),
    ).toBe(true)
  })

  it('retry only the subscriber that failed, and never send an event twice', async () => {
    const world = await newWorld(env.DB, 'retry')
    await published(world)
    const [event] = await outboxOf(world)
    const failing = network({ 'https://hooks.example.com/in': 503 })
    const healthy = network()

    const first = await deliverEvent(deps(world, failing.fetch), event?.id ?? '')
    const second = await deliverEvent(deps(world, healthy.fetch), event?.id ?? '')
    const third = await deliverEvent(deps(world, healthy.fetch), event?.id ?? '')
    const unknown = await deliverEvent(deps(world, healthy.fetch), 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW')

    expect([first, second, third, unknown]).toEqual([
      { delivered: ['indexnow'], failed: ['webhook:hook'] },
      { delivered: ['webhook:hook'], failed: [] },
      { delivered: [], failed: [] },
      null,
    ])
    expect(healthy.sent.map((sent) => sent.url)).toEqual(['https://hooks.example.com/in'])
  })

  it('are retried by the Queue consumer while a subscriber fails', async () => {
    const world = await newWorld(env.DB, 'consume')
    await published(world)
    const [event] = await outboxOf(world)
    const verdicts: string[] = []
    const message = (body: EventMessage) => ({
      body,
      ack: () => verdicts.push(`ack ${body.id}`),
      retry: () => verdicts.push(`retry ${body.id}`),
    })
    const id = event?.id ?? ''

    const served = (fetch: DeliveryDeps['fetch']) => async (site: string) =>
      site === world.tenant.key ? deps(world, fetch) : null

    const failures: string[] = []
    const failed = (_: EventMessage, error: unknown) => void failures.push(String(error))

    await consumeEvents(
      [message({ site: world.tenant.key, id })],
      served(network({ [INDEXNOW_ENDPOINT]: 500 }).fetch),
      failed,
      async () => {},
    )
    await consumeEvents(
      [message({ site: world.tenant.key, id })],
      served(network().fetch),
      failed,
      async () => {},
    )

    expect(verdicts).toEqual([`retry ${id}`, `ack ${id}`])
    expect(failures).toEqual([])
  })

  it('one that throws is retried, and leaves the others of its batch delivered', async () => {
    const world = await newWorld(env.DB, 'consume-alone')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const verdicts: string[] = []
    const failures: string[] = []
    const message = (site: string) => ({
      body: { site, id },
      ack: () => verdicts.push(`ack ${site}`),
      retry: () => verdicts.push(`retry ${site}`),
    })
    const { sent, fetch } = network()
    const healthy = deps(world, fetch)
    const sites: Record<string, DeliveryDeps> = {
      broken: {
        ...healthy,
        get db(): never {
          throw new Error('the store of the site is away')
        },
      },
      [world.tenant.key]: healthy,
    }

    await consumeEvents(
      [message('broken'), message(world.tenant.key)],
      async (site) => sites[site] ?? null,
      ({ site }, error) => void failures.push(`${site} ${String(error)}`),
      async () => {},
    )

    expect(verdicts).toEqual(['retry broken', `ack ${world.tenant.key}`])
    expect(sent.map(({ url }) => url)).toContain(INDEXNOW_ENDPOINT)
    expect(failures).toEqual(['broken Error: the store of the site is away'])
  })
})

describe('the dead-letter queue of the events', () => {
  it('recovers the last webhook across automatic deferral and an earlier dead letter', async () => {
    const world = await newWorld(env.DB, 'late-deferral')
    await published(world)
    const id = (await outboxOf(world))[0]?.id ?? ''
    const site = world.tenant.key
    const db = connect(world.db)
    const recovered: string[] = []
    const gaveUp: string[] = []
    const base = deps(world, async () => {
      await pendEvent(db, site, { id, generation: 0 }, START)
      await consume(true)
      return new Response(null, { status: 200 })
    })
    const serve = async () => ({
      ...base,
      site: { ...base.site, events: { ...base.site.events, indexNow: null } },
      recovered: async () => {
        recovered.push(id)
      },
    })
    const consume = async (dead: boolean) =>
      consumeEvents(
        [{ body: { id, site }, ack: () => {}, retry: () => {} }],
        serve,
        () => {},
        async () => {
          gaveUp.push(id)
        },
        dead,
      )
    await consume(false)
    const state = await world.db
      .prepare('SELECT state FROM outbox WHERE id=?1')
      .bind(id)
      .first('state')
    expect([gaveUp, recovered, state]).toEqual([[id], [id], 'delivered'])
  })

  it('marks the event the Queue gave up on, the first time only, and acks every message', async () => {
    const world = await newWorld(env.DB, 'dead-letters')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const verdicts: string[] = []
    const gaveUp: string[] = []
    const message = (body: unknown) => ({
      body,
      ack: () => verdicts.push('ack'),
      retry: () => verdicts.push('retry'),
    })
    const served = async (site: string) =>
      site === world.tenant.key ? deps(world, network().fetch) : null
    const abandonedAt = async () =>
      (
        await world.db
          .prepare('SELECT abandoned_at FROM outbox WHERE id = ?1')
          .bind(id)
          .first<{ abandoned_at: string | null }>()
      )?.abandoned_at

    await world.db
      .prepare(
        "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, last_error, created_at, updated_at) VALUES ('dlv_01JAB3XQ8ZK4M6N2P5R7S9T0VW', ?1, ?2, 'webhook:hook', 5, 'HTTP 503', ?3, ?3)",
      )
      .bind(world.tenant.key, id, '2026-10-28T07:00:00.000Z')
      .run()
    world.time.set('2026-10-28T08:00:00.000Z')
    await consumeEvents(
      [
        message({ site: world.tenant.key, id }),
        message({ site: 'another-site', id }),
        message('not an event'),
      ],
      served,
      () => {},
      async (site, event) => void gaveUp.push(`${site.key} ${event.id}`),
      true,
    )
    const first = await abandonedAt()
    world.time.set('2026-10-28T09:00:00.000Z')
    await consumeEvents(
      [message({ site: world.tenant.key, id })],
      served,
      () => {},
      async (site, event) => void gaveUp.push(`${site.key} ${event.id}`),
      true,
    )

    expect(verdicts).toEqual(['ack', 'ack', 'ack', 'ack'])
    expect([first, await abandonedAt()]).toEqual([
      '2026-10-28T08:00:00.000Z',
      '2026-10-28T08:00:00.000Z',
    ])
    expect(gaveUp).toEqual([`${world.tenant.key} ${id}`])
  })
})

const refs = (ids: readonly string[]) => ids.map((id) => ({ id, generation: 0 }))

describe('the sweep of the cron trigger', () => {
  it('puts unsent events on the Queue, or delivers them without one, and marks them sent', async () => {
    const queued = await newWorld(env.DB, 'sweep-queue')
    await published(queued)
    const sentBatches: unknown[] = []
    await sweepOutbox({
      queue: { sendBatch: async (messages) => void sentBatches.push([...messages]) },
      deps: deps(queued, network().fetch),
      events: refs((await outboxOf(queued)).map((row) => row.id)),
    })

    const direct = await newWorld(env.DB, 'sweep-direct')
    await published(direct)
    const net = network()
    await sweepOutbox({
      queue: undefined,
      deps: deps(direct, net.fetch),
      events: refs((await outboxOf(direct)).map((row) => row.id)),
    })

    const [queuedEvent] = await outboxOf(queued)
    expect(sentBatches).toEqual([
      [{ body: { site: queued.tenant.key, id: queuedEvent?.id, generation: 0 } }],
    ])
    expect(queuedEvent?.sent_at).not.toBe(null)
    expect(net.sent.map((sent) => sent.url)).toEqual([
      'https://hooks.example.com/in',
      INDEXNOW_ENDPOINT,
    ])
    expect((await outboxOf(direct))[0]?.sent_at).not.toBe(null)
  })

  it('counts as swept only the unsent events it put on the Queue, and marks none sent without one', async () => {
    const world = await newWorld(env.DB, 'sweep-queued-count')
    await published(world)
    const [event] = await outboxOf(world)
    const queued: unknown[] = []
    const sweep = (ids: string[]) =>
      sweepOutbox({
        queue: { sendBatch: async (messages) => void queued.push(...messages) },
        deps: deps(world, network().fetch),
        events: refs(ids),
      })

    await enqueue({
      queue: undefined,
      db: connect(world.db),
      site: world.tenant.key,
      events: refs([event?.id ?? '']),
      clock: world.time.clock,
    })
    const swept = [
      await sweep([event?.id ?? '', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW']),
      await sweep([event?.id ?? '']),
    ]

    expect(swept).toEqual([{ swept: 1 }, { swept: 0 }])
    expect(queued).toHaveLength(3)
  })

  it('completes by dead letter a change of the site its webhook took, which neither IndexNow nor the vectors want', async () => {
    const world = await newWorld(env.DB, 'dead-site-changed')
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0SC'
    const payload = { id, kind: 'site.changed', site: world.tenant.key, at: START, cacheTags: [] }
    await world.db
      .prepare(
        "INSERT INTO outbox (id, site_id, kind, payload, state, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', ?3, 'queued', ?4, ?4, ?4)",
      )
      .bind(id, world.tenant.key, JSON.stringify(payload), START)
      .run()
    const db = connect(world.db)
    await recordAttempt(db, {
      site: world.tenant.key,
      eventId: id,
      generation: 0,
      subscriber: 'webhook:hook',
      now: START,
      error: null,
    })
    const indexed = { ...deps(world, network().fetch), semantic: fakeSemantic().semantic }

    const settled = await abandonEvent(
      db,
      world.tenant.key,
      { id, generation: 0 },
      START,
      wantedBy(indexed, JSON.parse(JSON.stringify(payload))),
    )

    expect(settled).toBe('delivered')
  })

  it.for([
    [['webhook:hook', 'vectors'], 'abandoned'],
    [['webhook:hook', 'indexnow'], 'abandoned'],
    [['webhook:hook', 'indexnow', 'vectors'], 'delivered'],
  ] as const)(
    'settles by dead letter a publication that reached %j as %s',
    async ([reached, verdict]) => {
      const world = await newWorld(env.DB, `dead-published-${reached.length}-${reached.at(-1)}`)
      await published(world)
      const [event] = await outboxOf(world)
      const id = event?.id ?? ''
      const db = connect(world.db)
      for (const subscriber of reached) {
        await recordAttempt(db, {
          site: world.tenant.key,
          eventId: id,
          generation: 0,
          subscriber,
          now: START,
          error: null,
        })
      }
      const indexed = { ...deps(world, network().fetch), semantic: fakeSemantic().semantic }
      const wanted = wantedBy(indexed, JSON.parse(event?.payload ?? '{}'))

      const settled = await abandonEvent(db, world.tenant.key, { id, generation: 0 }, START, wanted)

      expect({ wanted: wanted.subscribers, settled }).toEqual({
        wanted: ['webhook:hook', 'indexnow', 'vectors'],
        settled: verdict,
      })
    },
  )

  it('sends nothing once a dead letter gave the dispatch up while it read the version of the site', async () => {
    const world = await newWorld(env.DB, 'given-up-at-holds')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const net = network()
    const base = deps(world, net.fetch)
    let given = false
    const holds = async () => {
      if (!given) {
        given = true
        await abandonEvent(
          connect(world.db),
          world.tenant.key,
          { id, generation: 0 },
          START,
          wantedBy(base, JSON.parse(event?.payload ?? '{}')),
        )
      }
      return true
    }

    const result = await deliverEvent({ ...base, holds }, id)

    expect({ result, sent: net.sent }).toEqual({ result: null, sent: [] })
  })

  it.each([true, false])(
    'asks no retry of an event another copy completed when the site still holds: %s',
    async (listed) => {
      const world = await newWorld(env.DB, 'completed-by-copy')
      await published(world)
      const [event] = await outboxOf(world)
      const id = event?.id ?? ''
      const db = connect(world.db)
      const net = network({ 'https://hooks.example.com/in': 503 })
      let checks = 0
      const holds = async () => {
        if (++checks === 3) {
          await recordAttempt(db, {
            site: world.tenant.key,
            eventId: id,
            generation: 0,
            subscriber: 'webhook:hook',
            now: START,
            error: null,
          })
          await completeEvent(db, world.tenant.key, { id, generation: 0 }, START)
          return listed
        }
        return true
      }

      const reads: string[][] = []
      const watched = observed(world, async (queries) => {
        reads.push(queries)
      })
      const result = await deliverEvent({ ...deps(world, net.fetch), db: watched, holds }, id)
      if (listed)
        expect(reads.at(-1)).toEqual([
          expect.stringMatching(/^select .* from "outbox" /i),
          expect.stringMatching(/^select .* from "deliveries" /i),
        ])

      expect({ result, checks, sent: net.sent.length }).toEqual({
        result: null,
        checks: listed ? 4 : 3,
        sent: 2,
      })
    },
  )

  it('prepares no send of a copy of a dispatch given up on, and leaves its deliveries as they were', async () => {
    const world = await newWorld(env.DB, 'given-up-copy')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const db = connect(world.db)
    await recordAttempt(db, {
      site: world.tenant.key,
      eventId: id,
      generation: 0,
      subscriber: 'webhook:hook',
      now: START,
      error: 'the hook answered 503',
    })
    const base = deps(world, network().fetch)
    await abandonEvent(
      db,
      world.tenant.key,
      { id, generation: 0 },
      START,
      wantedBy(base, JSON.parse(event?.payload ?? '{}')),
    )
    const deliveriesOf = () =>
      world.db
        .prepare(
          'SELECT subscriber, attempts, last_error FROM deliveries WHERE event_id = ?1 ORDER BY subscriber',
        )
        .bind(id)
        .all()
    const before = await deliveriesOf()
    const lookups: string[] = []

    const result = await deliverEvent(
      {
        ...base,
        secret: (name) => {
          lookups.push(name)
          return undefined
        },
      },
      id,
    )

    expect({ result, lookups, deliveries: (await deliveriesOf()).results }).toEqual({
      result: null,
      lookups: [],
      deliveries: before.results,
    })
    expect(before.results).toEqual([
      { subscriber: 'webhook:hook', attempts: 1, last_error: 'the hook answered 503' },
    ])
  })

  it('defers, without an attempt, an event whose site version it cannot read before a send', async () => {
    const world = await newWorld(env.DB, 'version-away')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const net = network()
    const deferred: unknown[] = []
    let checks = 0
    const holds = async () => {
      if (++checks === 1) throw new Error('the store is away')
      return true
    }

    const result = await deliverEvent(
      { ...deps(world, net.fetch), holds, deferred: (error) => void deferred.push(String(error)) },
      id,
    )
    const attempts = await world.db
      .prepare('SELECT subscriber FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    expect({ result, sent: net.sent, attempts: attempts.results, deferred }).toEqual({
      result: 'moved',
      sent: [],
      attempts: [],
      deferred: ['Error: the store is away'],
    })
  })

  it('records no failure of a subscriber that fails to prepare once a dead letter gave the dispatch up', async () => {
    const world = await newWorld(env.DB, 'given-up-before-late')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const db = connect(world.db)
    const base = deps(world, network().fetch)
    const site = {
      ...base.site,
      events: {
        ...base.site.events,
        webhooks: [
          ...base.site.events.webhooks,
          { name: 'late', url: 'https://late.example.com/in', secret: 'LATE_SECRET' },
        ],
      },
    }
    const payload = JSON.parse(event?.payload ?? '{}')
    const fetch = async () => {
      await abandonEvent(
        db,
        world.tenant.key,
        { id, generation: 0 },
        START,
        wantedBy({ ...base, site }, payload),
      )
      return new Response(null, { status: 200 })
    }

    const result = await deliverEvent({ ...base, site, fetch }, id)
    const attempts = await world.db
      .prepare('SELECT subscriber, last_error FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    expect({ result, attempts: attempts.results }).toEqual({
      result: null,
      attempts: [{ subscriber: 'webhook:hook', last_error: null }],
    })
  })

  it('records the failure of a webhook it called, though the site moved as it answered', async () => {
    const world = await newWorld(env.DB, 'failed-then-moved')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const net = network({ 'https://hooks.example.com/in': 503 })
    const version =
      (await world.db
        .prepare('SELECT version FROM sites WHERE id = ?1')
        .bind(world.tenant.key)
        .first<number>('version')) ?? 0
    let moved = false
    const result = await deliverEvent(
      {
        ...deps(world, async (request) => {
          await world.db
            .prepare('UPDATE sites SET version=version+1 WHERE id=?1')
            .bind(world.tenant.key)
            .run()
          moved = true
          return net.fetch(request)
        }),
        version,
        holds: async () => !moved,
      },
      id,
    )
    const attempts = await world.db
      .prepare('SELECT subscriber, last_error FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    expect({ result, sent: net.sent.length, attempts: attempts.results }).toEqual({
      result: 'moved',
      sent: 1,
      attempts: [{ subscriber: 'webhook:hook', last_error: 'the webhook hook answered 503' }],
    })
    await deliverEvent({ ...deps(world, network().fetch), version: version + 1 }, id)
    expect(
      await world.db
        .prepare("SELECT attempts FROM deliveries WHERE event_id=?1 AND subscriber='webhook:hook'")
        .bind(id)
        .first('attempts'),
    ).toBe(2)
  })

  it('records no failure to prepare once a dead letter gives the dispatch up just before', async () => {
    const world = await newWorld(env.DB, 'given-up-at-record')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const db = connect(world.db)
    const base = deps(world, network().fetch)
    const site = {
      ...base.site,
      events: {
        ...base.site.events,
        webhooks: [{ name: 'late', url: 'https://late.example.com/in', secret: 'LATE_SECRET' }],
      },
    }
    const payload = JSON.parse(event?.payload ?? '{}')
    let abandoned = 0
    const watched = observed(world, async (queries) => {
      if (queries.some((query) => query.startsWith('INSERT INTO deliveries')) && ++abandoned === 1)
        await abandonEvent(
          db,
          world.tenant.key,
          { id, generation: 0 },
          START,
          wantedBy({ ...base, site }, payload),
        )
    })
    const result = await deliverEvent({ ...base, site, db: watched }, id)
    expect(abandoned).toBe(1)
    const attempts = await world.db
      .prepare('SELECT subscriber FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    const state = await world.db
      .prepare('SELECT state FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('state')

    expect({ result, attempts: attempts.results, state }).toEqual({
      result: null,
      attempts: [],
      state: 'abandoned',
    })
  })

  it('records no failure to prepare once the site moves past the definition just before', async () => {
    const world = await newWorld(env.DB, 'moved-at-record')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const base = deps(world, network().fetch)
    const site = {
      ...base.site,
      events: {
        ...base.site.events,
        webhooks: [{ name: 'late', url: 'https://late.example.com/in', secret: 'LATE_SECRET' }],
      },
    }
    const version =
      (await world.db
        .prepare('SELECT version FROM sites WHERE id = ?1')
        .bind(world.tenant.key)
        .first<number>('version')) ?? 0
    const watched = observed(world, async (queries) => {
      if (queries.some((query) => query.startsWith('INSERT INTO deliveries')))
        await world.db
          .prepare('UPDATE sites SET version=version+1 WHERE id=?1')
          .bind(world.tenant.key)
          .run()
    })
    await deliverEvent({ ...base, site, version, db: watched }, id)
    expect(
      await world.db
        .prepare('SELECT version FROM sites WHERE id=?1')
        .bind(world.tenant.key)
        .first('version'),
    ).toBe(version + 1)
    const attempts = await world.db
      .prepare('SELECT subscriber FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    expect(attempts.results).toEqual([])
  })

  it('embeds nothing once the site moved before the vectors of a publication', async () => {
    const world = await newWorld(env.DB, 'moved-before-vectors')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const db = connect(world.db)
    for (const subscriber of ['webhook:hook', 'indexnow']) {
      await recordAttempt(db, {
        site: world.tenant.key,
        eventId: id,
        generation: 0,
        subscriber,
        now: START,
        error: null,
      })
    }
    const semantic = fakeSemantic()

    const result = await deliverEvent(
      { ...deps(world, network().fetch), semantic: semantic.semantic, holds: async () => false },
      id,
    )

    expect({ result, vectors: semantic.index.vectors.size }).toEqual({
      result: 'moved',
      vectors: 0,
    })
  })

  it('sends no webhook when the site moves while its request is signed', async () => {
    const world = await newWorld(env.DB, 'moved-at-signing')
    await published(world)
    const [event] = await outboxOf(world)
    const id = event?.id ?? ''
    const net = network()
    let moved = false
    const sign = crypto.subtle.sign.bind(crypto.subtle)
    const signing = vi.spyOn(crypto.subtle, 'sign').mockImplementation(async (...args) => {
      moved = true
      return sign(...args)
    })

    const result = await deliverEvent(
      { ...deps(world, net.fetch), holds: async () => !moved },
      id,
    ).finally(() => signing.mockRestore())
    const attempts = await world.db
      .prepare('SELECT subscriber FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    expect({ result, moved, sent: net.sent, attempts: attempts.results }).toEqual({
      result: 'moved',
      moved: true,
      sent: [],
      attempts: [],
    })
  })

  it('stops sweeping at the event the site moved under, and tries none after it', async () => {
    const world = await newWorld(env.DB, 'sweep-stops')
    const id = await published(world)
    await world.agent.unpublish({ id })
    const [first, second] = await outboxOf(world)
    const net = network()
    const answers = [true, true, false]

    const swept = await sweepOutbox({
      queue: undefined,
      deps: { ...deps(world, net.fetch), holds: async () => answers.shift() ?? true },
      events: refs([first?.id ?? '', second?.id ?? '']),
    })

    expect({ swept, sent: net.sent.map((sent) => sent.url) }).toEqual({
      swept: { swept: 0 },
      sent: ['https://hooks.example.com/in', INDEXNOW_ENDPOINT],
    })
  })

  it('counts as swept only the unsent events it delivered, before the site moved and to every subscriber', async () => {
    const world = await newWorld(env.DB, 'sweep-moved')
    await published(world)
    const [event] = await outboxOf(world)
    const net = network()
    const sweep = (answers: boolean[]) =>
      sweepOutbox({
        queue: undefined,
        deps: { ...deps(world, net.fetch), holds: async () => answers.shift() ?? false },
        events: refs([event?.id ?? '', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW']),
      })

    const failing = network({ 'https://hooks.example.com/in': 503 })
    const refused = await sweepOutbox({
      queue: undefined,
      deps: deps(world, failing.fetch),
      events: refs([event?.id ?? '']),
    })
    const swept = [await sweep([]), await sweep([true]), await sweep([true, true])]
    const again = (ids: string[]) =>
      sweepOutbox({
        queue: undefined,
        deps: deps(world, net.fetch),
        events: refs(ids),
      })
    const gone = await again(['evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW'])
    const sent = await again([event?.id ?? ''])

    expect([refused, ...swept, gone, sent]).toEqual([
      { swept: 0 },
      { swept: 0 },
      { swept: 0 },
      { swept: 1 },
      { swept: 0 },
      { swept: 0 },
    ])
    expect([...failing.sent, ...net.sent].map((sent) => sent.url)).toEqual([
      'https://hooks.example.com/in',
      INDEXNOW_ENDPOINT,
      'https://hooks.example.com/in',
    ])
  })
})
