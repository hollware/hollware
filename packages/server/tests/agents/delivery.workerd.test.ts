import {
  AGENT_DEFAULT_SCOPES,
  newId,
  verifyAgentEvent,
  type AgentGrant,
  type ResolvedAgent,
  type ResolvedSite,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { checkPersonalToken } from '../../src/auth/token.ts'
import type { Principal } from '../../src/auth/types.ts'
import { connect } from '../../src/db/d1.ts'
import {
  abandonEvent,
  completeEvent,
  findEvent,
  recordAttempt,
  sendAgain,
} from '../../src/db/events.ts'
import { deliverEvent, wantedBy, type DeliveryDeps } from '../../src/events/deliver.ts'
import { agent, warmUpComark } from '../ops/support.ts'
import { createPost, newWorld, START, type World } from '../ops/world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const SECRET = 'whsec_agent'
const PUBLIC = 'https://cms.example.com'
const HOOK = 'https://agents.example.com/in'

async function seedAgentMember(db: D1Database, site: string, name: string): Promise<string> {
  const id = newId('usr')
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, name, role, kind, created_at, updated_at)
          VALUES (?1, ?2, 'reviewer', 'agent', ?3, ?3)`,
      )
      .bind(id, name, START),
    db
      .prepare(
        `INSERT INTO members (id, site_id, user_id, role, created_at, updated_at)
          VALUES (?1, ?2, ?3, 'author', ?4, ?4)`,
      )
      .bind(newId('mbr'), site, id, START),
  ])
  return id
}

function reviewer(member: string, delivery: ResolvedAgent['delivery']): ResolvedAgent {
  return {
    name: 'reviewer',
    member,
    events: ['review.requested'],
    delivery,
    scopes: [...AGENT_DEFAULT_SCOPES],
    required: true,
  }
}

function siteWith(world: World, agents: readonly ResolvedAgent[]): ResolvedSite {
  return { ...world.tenant.site, agents, review: { requireAgents: true } }
}

function network(status = 200) {
  const sent: Request[] = []
  return {
    sent,
    fetch: async (request: Request) => {
      sent.push(request.clone())
      return new Response(null, { status })
    },
  }
}

function deps(world: World, site: ResolvedSite, over: Partial<DeliveryDeps> = {}): DeliveryDeps {
  return {
    db: connect(world.db),
    people: connect(env.DB),
    site,
    clock: world.time.clock,
    fetch: network().fetch,
    secret: (name) => ({ AGENT_SECRET: SECRET })[name],
    publicUrl: `${PUBLIC}/`,
    ...over,
  }
}

async function askReview(world: World, site: ResolvedSite, slug: string) {
  const entry = await createPost(world, { slug, group: slug })
  await createPost(world, { slug: `${slug}-es`, locale: 'es', group: slug })
  const asked = await agent({ ...world.context(), site }).requestReview({
    id: entry.id,
    version: entry.version,
  })
  if (asked.review === undefined) throw new Error(JSON.stringify(asked))
  const { results } = await world.db
    .prepare(
      `SELECT id FROM outbox WHERE site_id = ?1 AND kind = 'review.requested'
        AND json_extract(payload, '$.review.id') = ?2`,
    )
    .bind(world.tenant.key, asked.review.id)
    .all<{ id: string }>()
  const [event] = results
  if (event === undefined) throw new Error('no review.requested event')
  return { review: asked.review.id, event: event.id }
}

async function giveUp(world: World, site: ResolvedSite, event: string, generation: number) {
  const stored = await findEvent(connect(world.db), world.tenant.key, event)
  if (stored === null) throw new Error('no event')
  return abandonEvent(
    connect(world.db),
    world.tenant.key,
    { id: event, generation },
    START,
    wantedBy(deps(world, site), JSON.parse(stored.payload)),
  )
}

async function agentsOf(world: World, site: ResolvedSite, review: string) {
  const read = await agent({ ...world.context(), site }).getReview({ id: review })
  return (read.review?.agents ?? []).map(({ name, status }) => `${name} ${status}`)
}

async function principalOf(world: World, grant: AgentGrant, now = START): Promise<Principal> {
  const check = await checkPersonalToken(world.db, grant.token, {
    sites: new Set([world.tenant.key]),
    now: new Date(now),
    contentOf: () => world.db,
  })
  if (!check.ok) throw new Error(`the grant was refused: ${check.reason}`)
  return check.principal
}

async function grantsOf(world: World) {
  const { results } = await world.db
    .prepare('SELECT agent, review_id, revoked_at FROM agent_grants WHERE site_id = ?1')
    .bind(world.tenant.key)
    .all<{ agent: string; review_id: string | null; revoked_at: string | null }>()
  return results
}

describe('an agent subscribed by webhook', () => {
  it('gets the event signed, with a grant that comments on that review and on no other', async () => {
    const world = await newWorld(env.DB, 'agent-webhook')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [
      reviewer(member, { kind: 'webhook', url: HOOK, secret: 'AGENT_SECRET' }),
    ])
    const { review, event } = await askReview(world, site, 'first-post')
    const other = await askReview(world, site, 'second-post')
    const net = network()

    const result = await deliverEvent(deps(world, site, { fetch: net.fetch }), event)
    const [request] = net.sent
    const delivery =
      request === undefined
        ? null
        : await verifyAgentEvent(request, SECRET, { now: Date.parse(START) / 1000 })

    expect(result).toEqual({ delivered: ['agent:reviewer'], failed: [] })
    expect(request?.url).toBe(HOOK)
    expect(delivery?.agent).toBe('reviewer')
    expect(delivery?.event).toMatchObject({ id: event, kind: 'review.requested' })
    expect({ ...delivery?.grant, token: delivery?.grant.token.slice(0, 7) }).toEqual({
      token: 'hw_agt_',
      expiresAt: '2026-10-13T11:00:00.000Z',
      scopes: ['content:read', 'review:read', 'review:comment'],
      review,
      mcp: 'https://cms.example.com/mcp',
      ops: 'https://cms.example.com/v1/ops',
    })
    if (delivery === null) throw new Error('no delivery')

    const principal = await principalOf(world, delivery.grant)
    const asAgent = agent({ ...world.context({ principal }), site })
    const commented = await asAgent.commentReview({ id: review, body: 'Reads well.' })
    const elsewhere = await asAgent.commentReview({ id: other.review, body: 'Hello.' })
    const read = await asAgent.getReview({ id: other.review })
    const listed = await asAgent.listReviews({})

    expect(principal).toMatchObject({
      kind: 'token',
      userId: member,
      scopes: ['content:read', 'review:read', 'review:comment'],
      agent: { name: 'reviewer', review },
    })
    expect(commented).toMatchObject({
      outcome: 'commented',
      comment: { author: member, authorName: 'reviewer', authorKind: 'agent' },
    })
    expect([elsewhere, read]).toEqual([{ outcome: 'not_found' }, { outcome: 'not_found' }])
    expect(listed.reviews.map((one) => [one.id, one.agents])).toEqual([
      [review, [{ name: 'reviewer', status: 'commented', required: true }]],
    ])
  })

  it('refuses the grant an hour later, and once its review is decided', async () => {
    const world = await newWorld(env.DB, 'agent-grant-dies')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [
      reviewer(member, { kind: 'webhook', url: HOOK, secret: 'AGENT_SECRET' }),
    ])
    const { review, event } = await askReview(world, site, 'dies')
    const net = network()
    await deliverEvent(deps(world, site, { fetch: net.fetch }), event)
    const [request] = net.sent
    const delivery =
      request === undefined
        ? null
        : await verifyAgentEvent(request, SECRET, {
            now: Date.parse(START) / 1000,
          })
    if (delivery === null) throw new Error('no delivery')
    const check = (now: string) =>
      checkPersonalToken(world.db, delivery.grant.token, {
        sites: new Set([world.tenant.key]),
        now: new Date(now),
        contentOf: () => world.db,
      })

    const before = await check('2026-10-13T10:59:59.000Z')
    const expired = await check('2026-10-13T11:00:00.000Z')
    await agent({ ...world.context(), site }).rejectReview({ id: review, reason: 'Not now.' })
    const decided = await check('2026-10-13T10:30:00.000Z')

    expect([before.ok, expired, decided]).toEqual([
      true,
      { ok: false, reason: 'expired' },
      { ok: false, reason: 'revoked' },
    ])
  })

  it('takes no delivery of a member that is no agent, and mints no grant for it', async () => {
    const world = await newWorld(env.DB, 'agent-not-member')
    const site = siteWith(world, [
      reviewer(world.tenant.userId, { kind: 'webhook', url: HOOK, secret: 'AGENT_SECRET' }),
    ])
    const { event } = await askReview(world, site, 'person')
    const net = network()

    const result = await deliverEvent(deps(world, site, { fetch: net.fetch }), event)

    expect(result).toEqual({ delivered: [], failed: ['agent:reviewer'] })
    expect(net.sent).toEqual([])
    expect(await grantsOf(world)).toEqual([])
  })
})

describe('an agent subscribed by service binding', () => {
  it('is called with the event and a live grant; a failure revokes it and the retry mints another', async () => {
    const world = await newWorld(env.DB, 'agent-binding')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' })])
    const { review, event } = await askReview(world, site, 'bound')
    const calls: { kind: string; grant: AgentGrant; live: boolean }[] = []
    let failing = true
    const binding = {
      handle: async (payload: { kind: string }, grant: AgentGrant) => {
        const check = await checkPersonalToken(world.db, grant.token, {
          sites: new Set([world.tenant.key]),
          now: new Date(START),
          contentOf: () => world.db,
        })
        calls.push({ kind: payload.kind, grant, live: check.ok })
        if (failing) throw new Error('the agent is busy')
      },
    }
    const bound = deps(world, site, {
      binding: (name) => (name === 'AGENTS' ? binding : undefined),
    })

    const first = await deliverEvent(bound, event)
    failing = false
    const second = await deliverEvent(bound, event)
    const third = await deliverEvent(bound, event)

    expect([first, second, third]).toEqual([
      { delivered: [], failed: ['agent:reviewer'] },
      { delivered: ['agent:reviewer'], failed: [] },
      { delivered: [], failed: [] },
    ])
    expect(calls.map((call) => [call.kind, call.grant.review, call.live])).toEqual([
      ['review.requested', review, true],
      ['review.requested', review, true],
    ])
    expect((await grantsOf(world)).map((grant) => grant.revoked_at !== null)).toEqual([true, false])
  })

  it.for(['binding', 'webhook'] as const)(
    'calls no agent by %s and revokes its grant when the site moves while the call is prepared',
    async (kind) => {
      const world = await newWorld(env.DB, `agent-moved-${kind}`)
      const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
      const site = siteWith(world, [
        reviewer(
          member,
          kind === 'binding'
            ? { kind: 'binding', binding: 'AGENTS' }
            : { kind: 'webhook', url: HOOK, secret: 'AGENT_SECRET' },
        ),
      ])
      const { event } = await askReview(world, site, `moved-${kind}`)
      const net = network()
      let moved = false
      let calls = 0
      const bound = deps(world, site, {
        fetch: net.fetch,
        secret: (name) => (name === 'AGENT_SECRET' ? SECRET : undefined),
        binding: () => {
          moved = true
          return {
            handle: async () => {
              calls++
            },
          }
        },
        holds: async () => !moved,
      })

      const sign = crypto.subtle.sign.bind(crypto.subtle)
      const signing = vi.spyOn(crypto.subtle, 'sign').mockImplementation(async (...args) => {
        moved = true
        return sign(...args)
      })

      const result = await deliverEvent(bound, event).finally(() => signing.mockRestore())

      const attempts = await world.db
        .prepare('SELECT subscriber FROM deliveries WHERE event_id = ?1')
        .bind(event)
        .all()

      expect({ result, moved, calls: calls + net.sent.length, attempts: attempts.results }).toEqual(
        {
          result: 'moved',
          moved: true,
          calls: 0,
          attempts: [],
        },
      )
      expect((await grantsOf(world)).map((grant) => grant.revoked_at !== null)).toEqual([true])
    },
  )

  it('defers, with no attempt, an agent call the site moved under though its grant cannot be revoked', async () => {
    const world = await newWorld(env.DB, 'agent-unrevoked')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' })])
    const { event } = await askReview(world, site, 'unrevoked')
    const people = connect(env.DB)
    const away = new Proxy(people, {
      get: (target, name) =>
        name === 'update'
          ? () => {
              throw new Error('the people are away')
            }
          : Reflect.get(target, name),
    })
    const answers = [false]
    let calls = 0
    const failures: unknown[] = []
    const bound = deps(world, site, {
      deferred: (error) => failures.push(error),
      people: away,
      binding: () => ({
        handle: async () => {
          calls++
        },
      }),
      holds: async () => answers.shift() ?? true,
    })

    const result = await deliverEvent(bound, event)
    const attempts = await world.db
      .prepare('SELECT subscriber FROM deliveries WHERE event_id = ?1')
      .bind(event)
      .all()

    const grant = await env.DB.prepare('SELECT id FROM agent_grants WHERE site_id=?1')
      .bind(world.tenant.key)
      .first<string>('id')
    expect(failures).toEqual([new Error(`Could not revoke agent grant ${grant}`)])
    expect({ result, calls, attempts: attempts.results }).toEqual({
      result: 'moved',
      calls: 0,
      attempts: [],
    })
  })

  it('marks failed on the review the queued agent the given up event missed, and keeps a comment', async () => {
    const world = await newWorld(env.DB, 'agent-abandoned')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const second = { ...reviewer(member, { kind: 'binding', binding: 'MISSING' }), name: 'second' }
    const site = siteWith(world, [
      reviewer(member, { kind: 'binding', binding: 'MISSING' }),
      second,
    ])
    const { review, event } = await askReview(world, site, 'abandoned')
    await deliverEvent(deps(world, site), event)
    await world.store.markAgentRun(world.tenant.key, {
      reviewId: review,
      agent: 'reviewer',
      status: 'queued',
    })
    await world.store.markAgentRun(world.tenant.key, {
      reviewId: review,
      agent: 'second',
      status: 'commented',
    })
    const seeded = await agentsOf(world, site, review)

    const settled = await giveUp(world, site, event, 0)

    expect(seeded).toEqual(['reviewer queued', 'second commented'])
    expect(settled).toBe('abandoned')
    expect(await agentsOf(world, site, review)).toEqual(['reviewer failed', 'second commented'])
  })

  it('keeps a failed agent failed when a run is marked queued, and lets a comment replace it', async () => {
    const world = await newWorld(env.DB, 'agent-marks')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'MISSING' })])
    const { review } = await askReview(world, site, 'marks')
    const seen: string[][] = []
    for (const status of ['failed', 'queued', 'commented', 'queued'] as const) {
      await world.store.markAgentRun(world.tenant.key, {
        reviewId: review,
        agent: 'reviewer',
        status,
      })
      seen.push(await agentsOf(world, site, review))
    }

    expect(seen).toEqual([
      ['reviewer failed'],
      ['reviewer failed'],
      ['reviewer commented'],
      ['reviewer commented'],
    ])
  })

  it('marks the agent failed when the event is given up before any attempt was recorded', async () => {
    const world = await newWorld(env.DB, 'agent-unrecorded')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'MISSING' })])
    const { review, event } = await askReview(world, site, 'unrecorded')

    const settled = await giveUp(world, site, event, 0)
    const after = await agent({ ...world.context(), site }).getReview({ id: review })

    expect(settled).toBe('abandoned')
    expect(after.review?.agents).toEqual([{ name: 'reviewer', status: 'failed', required: true }])
  })

  it('leaves the agent as it is when a dead letter of a dispatch a person sent again past gives up', async () => {
    const world = await newWorld(env.DB, 'agent-sent-again')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'MISSING' })])
    const { review, event } = await askReview(world, site, 'sent-again')
    await deliverEvent(deps(world, site), event)
    await sendAgain(connect(world.db), world.tenant.key, event, START)

    const settled = await giveUp(world, site, event, 0)
    const after = await agent({ ...world.context(), site }).getReview({ id: review })

    expect(settled).toBeNull()
    expect(after.review?.agents).toEqual([{ name: 'reviewer', status: 'queued', required: true }])
  })

  it('keeps the agent failed while the dispatch a person sent again fails to reach it', async () => {
    const world = await newWorld(env.DB, 'agent-failing-again')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'MISSING' })])
    const { review, event } = await askReview(world, site, 'failing-again')
    await giveUp(world, site, event, 0)
    await sendAgain(connect(world.db), world.tenant.key, event, START)

    const result = await deliverEvent(deps(world, site), event, 1)

    expect(result).toEqual({ delivered: [], failed: ['agent:reviewer'] })
    expect(await agentsOf(world, site, review)).toEqual(['reviewer failed'])
  })

  it('marks failed no agent that a later dead letter of the dispatch already given up on wants', async () => {
    const world = await newWorld(env.DB, 'agent-given-twice')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const first = reviewer(member, { kind: 'binding', binding: 'MISSING' })
    const before = siteWith(world, [first])
    const after = siteWith(world, [first, { ...first, name: 'second' }])
    const { review, event } = await askReview(world, before, 'given-twice')

    const settled = [await giveUp(world, before, event, 0), await giveUp(world, after, event, 0)]

    expect(settled).toEqual(['abandoned', null])
    expect(await agentsOf(world, after, review)).toEqual(['reviewer failed', 'second queued'])
  })

  it('recovers the event a copy delivered while another failed it, reached the other agent and gave up', async () => {
    const world = await newWorld(env.DB, 'agent-copies')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const second = { ...reviewer(member, { kind: 'binding', binding: 'LAST' }), name: 'second' }
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' }), second])
    const { review, event } = await askReview(world, site, 'copies')
    const attempt = (subscriber: string, error: string | null) =>
      recordAttempt(connect(world.db), {
        site: world.tenant.key,
        eventId: event,
        generation: 0,
        subscriber,
        now: START,
        error,
      })
    const other = {
      handle: async () => {
        await attempt('agent:reviewer', 'the reviewer answered 503')
        await attempt('agent:second', null)
        await giveUp(world, site, event, 0)
      },
    }
    const bindings: Record<string, unknown> = { AGENTS: other, LAST: { handle: async () => {} } }

    const result = await deliverEvent(
      deps(world, site, { binding: (name) => bindings[name] }),
      event,
    )
    const completed = await completeEvent(
      connect(world.db),
      world.tenant.key,
      { id: event, generation: 0 },
      START,
    )

    expect(result).toEqual({ delivered: ['agent:reviewer'], failed: [] })
    expect(completed).toBe('recovered')
    expect(await agentsOf(world, site, review)).toEqual(['reviewer queued', 'second queued'])
  })

  it('queues again an agent a dispatch sent again reaches, and keeps the comment of one that commented as it was called', async () => {
    const world = await newWorld(env.DB, 'agent-again')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const second = { ...reviewer(member, { kind: 'binding', binding: 'LAST' }), name: 'second' }
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' }), second])
    const { review, event } = await askReview(world, site, 'again')
    let up = false
    const bindings: Record<string, unknown> = {
      AGENTS: {
        handle: async () => {
          if (!up) throw new Error('the reviewer is down')
        },
      },
      LAST: {
        handle: async () => {
          if (!up) throw new Error('the second is down')
          await world.store.markAgentRun(world.tenant.key, {
            reviewId: review,
            agent: 'second',
            status: 'commented',
          })
        },
      },
    }
    const bound = deps(world, site, { binding: (name) => bindings[name] })
    await deliverEvent(bound, event)
    await giveUp(world, site, event, 0)
    const given = await agentsOf(world, site, review)
    await sendAgain(connect(world.db), world.tenant.key, event, START)
    up = true

    const result = await deliverEvent(bound, event, 1)

    expect(result).toEqual({ delivered: ['agent:reviewer', 'agent:second'], failed: [] })
    expect(given).toEqual(['reviewer failed', 'second failed'])
    expect(await agentsOf(world, site, review)).toEqual(['reviewer queued', 'second commented'])
  })

  it('queues the agent again when the delivery a dead letter gave up on succeeds, and keeps a comment', async () => {
    const world = await newWorld(env.DB, 'agent-late')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const second = { ...reviewer(member, { kind: 'binding', binding: 'LAST' }), name: 'second' }
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' }), second])
    const { review, event } = await askReview(world, site, 'late')
    const seen: string[] = []
    const last = {
      handle: async () => {
        seen.push(String(await giveUp(world, site, event, 0)))
        seen.push(...(await agentsOf(world, site, review)))
        await world.store.markAgentRun(world.tenant.key, {
          reviewId: review,
          agent: 'reviewer',
          status: 'commented',
        })
      },
    }
    const bindings: Record<string, unknown> = { AGENTS: { handle: async () => {} }, LAST: last }
    const bound = deps(world, site, { binding: (name) => bindings[name] })

    const result = await deliverEvent(bound, event)
    const completed = await completeEvent(
      connect(world.db),
      world.tenant.key,
      { id: event, generation: 0 },
      START,
    )

    expect(result).toEqual({ delivered: ['agent:reviewer', 'agent:second'], failed: [] })
    expect(seen).toEqual(['abandoned', 'reviewer queued', 'second failed'])
    expect(completed).toBe('recovered')
    expect(await agentsOf(world, site, review)).toEqual(['reviewer commented', 'second queued'])
  })
})

describe('approving a review that waits for agents', () => {
  it('answers agents_pending until the required agent comments, unless an owner overrides', async () => {
    const world = await newWorld(env.DB, 'agent-required')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site = siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' })])
    const first = await askReview(world, site, 'waits')
    const second = await askReview(world, site, 'overridden')
    const editor = agent({
      ...world.context({
        principal: {
          kind: 'token',
          userId: world.tenant.userId,
          tokenId: world.tenant.tokenId,
          site: world.tenant.key,
          scopes: ['content:read', 'content:write', 'content:publish'],
        },
      }),
      site,
    })
    const owner = agent({ ...world.context(), site })

    const waiting = await editor.approveReview({ id: first.review })
    const editorOverride = await editor.approveReview({ id: first.review, override: true })
    await world.store.markAgentRun(world.tenant.key, {
      reviewId: first.review,
      agent: 'reviewer',
      status: 'commented',
    })
    const approved = await editor.approveReview({ id: first.review })
    const overridden = await owner.approveReview({ id: second.review, override: true })

    expect(waiting).toMatchObject({
      outcome: 'agents_pending',
      agents: [{ name: 'reviewer', status: 'queued', required: true }],
    })
    expect(editorOverride.outcome).toBe('agents_pending')
    expect([approved.outcome, overridden.outcome]).toEqual(['published', 'published'])
  })

  it('does not wait when the site does not require agents', async () => {
    const world = await newWorld(env.DB, 'agent-not-required')
    const member = await seedAgentMember(world.db, world.tenant.key, 'reviewer')
    const site: ResolvedSite = {
      ...siteWith(world, [reviewer(member, { kind: 'binding', binding: 'AGENTS' })]),
      review: { requireAgents: false },
    }
    const { review } = await askReview(world, site, 'free')

    const approved = await agent({ ...world.context(), site }).approveReview({ id: review })

    expect(approved.outcome).toBe('published')
  })
})
