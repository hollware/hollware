import { HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { allHandlers } from '../../src/ops/index.ts'
import { runDueSchedules, runDueUnpublishes } from '../../src/schedule/run.ts'
import { scopesNow } from '../../src/schedule/standing.ts'
import { createAuditLog, type AuditActor } from '../../src/audit/log.ts'
import { compiledAtVersion } from '../../src/structure/compiling.ts'
import { routed } from '../support/store.ts'
import { agent as agentFor, blogFrontmatter, warmUpComark } from './support.ts'
import { createPost, entryColumns, newWorld, publicationsOf, type World } from './world.ts'
import type { Handlers } from '../../src/ops/types.ts'
import type { ContentStore } from '../../src/ports.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const LATER = '2026-10-13T12:00:00.000Z'
const TITLE = 'A guide to caching at the edge of the network with Workers and D1 tonight'
const TITLE_ACK = { contract: 'seo-title-length', path: '/frontmatter/title' }

async function post(world: World) {
  const frontmatter = blogFrontmatter({ title: JSON.stringify(TITLE) })
  const created = await world.agent.createDraft({
    collection: 'blog',
    locale: 'en',
    slug: 'scheduled-post',
    markdown: `${frontmatter}\nText.\n`,
  })
  await world.agent.createDraft({
    collection: 'blog',
    locale: 'es',
    slug: 'post-programado',
    markdown: `${blogFrontmatter()}\nTexto.\n`,
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  return created.entry.id
}

interface Meanwhile {
  readonly meanwhile?: () => Promise<unknown>
  readonly handlers?: Handlers
  readonly log?: (entry: object) => void
  readonly held?: readonly boolean[]
  readonly store?: World['store']
}

function heldFor(world: World, held: readonly boolean[] = []) {
  const left = [...held]
  return async () => ((left.shift() ?? true) ? world.tenant.site : null)
}

function run(world: World, audited = false, options: Meanwhile = {}) {
  return runDueSchedules({
    key: world.tenant.site.key,
    site: heldFor(world, options.held),
    store: options.store ?? world.store,
    handlers: options.handlers ?? handlers,
    clock: world.time.clock,
    log: options.log ?? (() => {}),
    scopesOf: async (actor, askedAt) => {
      await options.meanwhile?.()
      return scopesNow(
        { db: env.DB, kv: env.OAUTH_KV },
        actor,
        world.tenant.key,
        world.time.clock.now(),
        askedAt,
      )
    },
    ...(audited
      ? {
          audit: (actor: AuditActor, requestId: string) =>
            createAuditLog({
              db: env.DB,
              actor,
              requestId,
              address: null,
              master: undefined,
              now: () => world.time.clock.now(),
              log: () => {},
            }),
        }
      : {}),
  })
}

function unpublishRun(
  world: World,
  audited = false,
  meanwhile?: () => Promise<unknown>,
  log: (line: object) => void = () => {},
) {
  return runDueUnpublishes({
    key: world.tenant.site.key,
    site: heldFor(world),
    store: world.store,
    handlers,
    clock: world.time.clock,
    log,
    scopesOf: async (actor, askedAt) => {
      await meanwhile?.()
      return scopesNow(
        { db: env.DB, kv: env.OAUTH_KV },
        actor,
        world.tenant.key,
        world.time.clock.now(),
        askedAt,
      )
    },
    ...(audited
      ? {
          audit: (actor: AuditActor, requestId: string) =>
            createAuditLog({
              db: env.DB,
              actor,
              requestId,
              address: null,
              master: undefined,
              now: () => world.time.clock.now(),
              log: () => {},
            }),
        }
      : {}),
  })
}

const CLIENT = 'https://claude.ai/oauth/mcp-client.json'

const ADMIN = 'hollware-admin-client'

async function grant(
  world: World,
  id: string,
  signedInAt?: string,
  clientId = CLIENT,
  marked = clientId === ADMIN,
) {
  await env.OAUTH_KV.put(
    `grant:${world.tenant.userId}:${id}`,
    JSON.stringify({
      id,
      clientId,
      userId: world.tenant.userId,
      scope: ['content:read', 'content:write', 'content:publish'],
      metadata: {
        site: world.tenant.key,
        ...(signedInAt === undefined ? {} : { signedInAt }),
        ...(marked ? { admin: true } : {}),
      },
    }),
  )
}

async function mayPublish(world: World) {
  await env.DB.prepare('UPDATE tokens SET scopes = ?1 WHERE id = ?2')
    .bind(
      JSON.stringify(['content:read', 'content:write', 'content:publish']),
      world.tenant.tokenId,
    )
    .run()
}

async function scheduled(world: World) {
  await mayPublish(world)
  const id = await post(world)
  await world.agent.publish({ id, version: 1, publishAt: LATER, acknowledgeWarnings: [TITLE_ACK] })
  return id
}

describe('publishAt', () => {
  it('publishes at the time in the name of the OAuth client that scheduled it', async () => {
    const world = await newWorld(env.DB, 'schedule-oauth')
    const id = await post(world)
    await grant(world, 'grant-1')
    const client = agentFor(
      world.context({
        principal: {
          kind: 'oauth',
          userId: world.tenant.userId,
          clientId: CLIENT,
          site: world.tenant.key,
          scopes: ['content:read', 'content:write', 'content:publish'],
        },
      }),
    )
    await client.publish({ id, version: 1, publishAt: LATER, acknowledgeWarnings: [TITLE_ACK] })

    world.time.set(LATER)
    expect(await run(world)).toEqual({ published: 1, cancelled: 0 })
    const [publication] = await publicationsOf(world.db, id)
    expect([publication?.actor_kind, publication?.actor_token_id]).toEqual(['oauth_client', null])
    expect(JSON.parse(publication?.actor_meta ?? '')).toEqual({
      oauthClient: 'https://claude.ai/oauth/mcp-client.json',
    })
  })

  it('has from the apps of a person only what those connected since their address was proved may do', async () => {
    const world = await newWorld(env.DB, 'schedule-closed')
    const publishes = async () => {
      const scopes = await scopesNow(
        { db: env.DB, kv: env.OAUTH_KV },
        {
          kind: 'oauth_client',
          userId: world.tenant.userId,
          tokenId: null,
          meta: { oauthClient: CLIENT },
        },
        world.tenant.key,
        world.time.clock.now(),
        '2026-10-13T10:00:00.000Z',
      )
      return scopes.includes('content:publish')
    }
    await grant(world, 'grant-old')
    await grant(world, 'grant-before', '2026-10-13T09:59:59.999Z')
    const open = await publishes()
    await env.DB.prepare('UPDATE users SET sign_ins_since = ?2 WHERE id = ?1')
      .bind(world.tenant.userId, '2026-10-13T10:00:00.000Z')
      .run()
    const closed = await publishes()
    await grant(world, 'grant-since', '2026-10-13T10:00:00.000Z')

    expect([open, closed, await publishes()]).toEqual([true, false, true])
  })

  it('rechecks pending origins before allowing an unmarked scheduled grant', async () => {
    const world = await newWorld(env.DB, 'schedule-missing-client')
    const userId = world.tenant.userId
    const site = world.tenant.key
    const at = '2026-10-13T09:30:00.000Z'
    await grant(world, 'old-admin', '2026-10-13T09:00:00.000Z', 'client-from-old-domain', false)
    await env.DB.prepare('UPDATE users SET admin_sign_ins_since=?2 WHERE id=?1')
      .bind(userId, at)
      .run()
    await env.DB.prepare(
      "INSERT INTO admin_sign_outs (id,user_id,site_id,closed_before,origins,created_at,updated_at) VALUES ('anm_pending',?1,?2,?3,'https://previous.example',?3,?3)",
    )
      .bind(userId, site, at)
      .run()
    const key = 'hollware:admin-client:https://previous.example/admin/callback'
    await env.OAUTH_KV.put(key, 'client-from-old-domain')
    const granted = await scopesNow(
      { db: env.DB, kv: env.OAUTH_KV },
      {
        kind: 'oauth_client',
        userId,
        tokenId: null,
        meta: { oauthClient: 'client-from-old-domain' },
      },
      site,
      world.time.clock.now(),
      '2026-10-13T10:00:00.000Z',
    )
    await env.OAUTH_KV.delete(key)
    expect(granted).toEqual([])
  })

  it('has from an app connected after a sign-out everywhere what it asked since, without reading pending origins from KV', async () => {
    const world = await newWorld(env.DB, 'schedule-app-pending')
    const userId = world.tenant.userId
    const site = world.tenant.key
    const at = '2026-10-13T09:30:00.000Z'
    await grant(world, 'app-since', '2026-10-13T09:45:00.000Z')
    await env.DB.prepare('UPDATE users SET admin_sign_ins_since=?2 WHERE id=?1')
      .bind(userId, at)
      .run()
    await env.DB.prepare(
      "INSERT INTO admin_sign_outs (id,user_id,site_id,closed_before,origins,created_at,updated_at) VALUES ('anm_app_pending',?1,?2,?3,'https://previous.example',?3,?3)",
    )
      .bind(userId, site, at)
      .run()
    const kv = new Proxy(env.OAUTH_KV, {
      get(target, name) {
        if (name === 'get')
          return (key: string, ...args: unknown[]) =>
            key.startsWith('hollware:admin-client:')
              ? Promise.reject(new Error('KV unavailable'))
              : Reflect.apply(target.get.bind(target), target, [key, ...args])
        const value: unknown = Reflect.get(target, name)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const asked = (askedAt: string) =>
      scopesNow(
        { db: env.DB, kv },
        { kind: 'oauth_client', userId, tokenId: null, meta: { oauthClient: CLIENT } },
        site,
        world.time.clock.now(),
        askedAt,
      )

    expect((await asked('2026-10-13T10:00:00.000Z')).includes('content:publish')).toBe(true)
    await expect(asked('2026-10-13T09:29:59.999Z')).rejects.toMatchObject({ code: 'unavailable' })
  })

  it.each([
    ['marked as the admin, of a client no admin registered', 'marked-admin', true],
    ['of a client the admin registered, written before grants were marked', ADMIN, false],
  ])(
    'has from the admin of a person only what it may do since they signed out everywhere, before its grants are deleted, and from other apps what it had, with a grant %s',
    async (_, admin, marked) => {
      const world = await newWorld(env.DB, `schedule-signed-out-${String(marked)}`)
      await env.DB.prepare(
        "INSERT OR REPLACE INTO _hollware_meta (key,value) VALUES ('hollware:admin-client:http://localhost/admin/callback',?1)",
      )
        .bind(ADMIN)
        .run()
      const publishes = async (oauthClient: string) => {
        const scopes = await scopesNow(
          { db: env.DB, kv: env.OAUTH_KV },
          {
            kind: 'oauth_client',
            userId: world.tenant.userId,
            tokenId: null,
            meta: { oauthClient },
          },
          world.tenant.key,
          world.time.clock.now(),
          '2026-10-13T10:00:00.000Z',
        )
        return scopes.includes('content:publish')
      }
      await grant(world, 'grant-admin', '2026-10-13T09:00:00.000Z', admin, marked)
      await grant(world, 'grant-app', '2026-10-13T09:00:00.000Z')
      const open = [await publishes(admin), await publishes(CLIENT)]
      await env.DB.prepare('UPDATE users SET admin_sign_ins_since = ?2 WHERE id = ?1')
        .bind(world.tenant.userId, '2026-10-13T09:30:00.000Z')
        .run()

      expect([open, [await publishes(admin), await publishes(CLIENT)]]).toEqual([
        [true, true],
        [false, true],
      ])
    },
  )

  it.each([
    ['1 ms before', '2026-10-13T09:29:59.999Z', false],
    ['the moment', '2026-10-13T09:30:00.000Z', true],
  ])(
    'has from the admin, signed in again, what it asked %s the person signed out everywhere: %s',
    async (_, askedAt, expected) => {
      const world = await newWorld(env.DB, `schedule-admin-again-${String(expected)}`)
      await env.DB.prepare(
        "INSERT OR REPLACE INTO _hollware_meta (key,value) VALUES ('hollware:admin-client:http://localhost/admin/callback',?1)",
      )
        .bind(ADMIN)
        .run()
      await env.DB.prepare('UPDATE users SET admin_sign_ins_since = ?2 WHERE id = ?1')
        .bind(world.tenant.userId, '2026-10-13T09:30:00.000Z')
        .run()
      await grant(world, 'grant-admin-again', '2026-10-13T09:45:00.000Z', ADMIN, true)
      await grant(world, 'grant-app-again', '2026-10-13T09:00:00.000Z')
      const publishes = async (oauthClient: string) =>
        (
          await scopesNow(
            { db: env.DB, kv: env.OAUTH_KV },
            {
              kind: 'oauth_client',
              userId: world.tenant.userId,
              tokenId: null,
              meta: { oauthClient },
            },
            world.tenant.key,
            world.time.clock.now(),
            askedAt,
          )
        ).includes('content:publish')

      expect([await publishes(ADMIN), await publishes(CLIENT)]).toEqual([expected, true])
    },
  )

  it('reads no admin registration for a grant marked as the admin, after a sign-out everywhere', async () => {
    const world = await newWorld(env.DB, 'schedule-admin-marked-reads')
    await env.DB.prepare('UPDATE users SET admin_sign_ins_since = ?2 WHERE id = ?1')
      .bind(world.tenant.userId, '2026-10-13T09:30:00.000Z')
      .run()
    await grant(world, 'grant-admin-marked', '2026-10-13T09:45:00.000Z', 'marked-admin', true)
    let operations = 0
    const db = new Proxy(env.DB, {
      get(target, name) {
        if (name === 'prepare')
          return (sql: string) => {
            if (sql.includes('_hollware_meta')) operations++
            return target.prepare(sql)
          }
        const value: unknown = Reflect.get(target, name)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const scopes = await scopesNow(
      { db, kv: env.OAUTH_KV },
      {
        kind: 'oauth_client',
        userId: world.tenant.userId,
        tokenId: null,
        meta: { oauthClient: 'marked-admin' },
      },
      world.tenant.key,
      world.time.clock.now(),
      '2026-10-13T09:50:00.000Z',
    )

    expect([scopes.includes('content:publish'), operations]).toEqual([true, 0])
  })

  it.each([
    ['publish', 1, { published: 0, cancelled: 1 }],
    ['publish', 0, { published: 1, cancelled: 0 }],
    ['unpublish', 1, { published: 0, cancelled: 1 }],
    ['unpublish', 0, { published: 1, cancelled: 0 }],
  ] as const)(
    'takes to its %s what an app that is connected again asked %i ms before the address was proved: %o',
    async (effect, before, expected) => {
      const world = await newWorld(env.DB, `schedule-asked-${effect}-${before}`)
      const id = await post(world)
      await mayPublish(world)
      if (effect === 'unpublish') {
        await world.agent.publish({ id, version: 1, acknowledgeWarnings: [TITLE_ACK] })
      }
      const client = agentFor(
        world.context({
          principal: {
            kind: 'oauth',
            userId: world.tenant.userId,
            clientId: CLIENT,
            site: world.tenant.key,
            scopes: ['content:read', 'content:write', 'content:publish'],
          },
        }),
      )
      const ask = () =>
        effect === 'publish'
          ? client.publish({
              id,
              version: 1,
              publishAt: LATER,
              acknowledgeWarnings: [TITLE_ACK],
            })
          : client.scheduleUnpublish({ id, unpublishAt: LATER })
      const asked = world.time.clock.now()
      await ask()
      const since = new Date(asked.getTime() + before).toISOString()
      await env.DB.prepare('UPDATE users SET sign_ins_since = ?2 WHERE id = ?1')
        .bind(world.tenant.userId, since)
        .run()
      await grant(world, 'grant-again', since)
      world.time.set(LATER)

      const ran = effect === 'publish' ? await run(world) : await unpublishRun(world)

      expect(ran).toEqual(expected)
    },
  )

  it('schedules the entry, and the cron run publishes it at the time, in the name of who scheduled it', async () => {
    const world = await newWorld(env.DB, 'schedule')
    await mayPublish(world)
    const id = await post(world)

    const asked = await world.agent.publish({ id, version: 1, publishAt: LATER })
    const scheduled = await world.agent.publish({
      id,
      version: 1,
      publishAt: LATER,
      acknowledgeWarnings: [TITLE_ACK],
    })

    expect(asked.outcome).toBe('needs_acknowledgement')
    expect([scheduled.outcome, scheduled.entry?.status, scheduled.entry?.version]).toEqual([
      'scheduled',
      'scheduled',
      2,
    ])
    expect(await run(world)).toEqual({ published: 0, cancelled: 0 })
    expect(await publicationsOf(world.db, id)).toEqual([])

    world.time.set(LATER)
    expect(await run(world)).toEqual({ published: 1, cancelled: 0 })
    expect((await entryColumns(world.db, id))?.status).toBe('published')
    const [publication] = await publicationsOf(world.db, id)
    expect([
      publication?.actor_user_id,
      publication?.actor_token_id,
      publication?.acknowledged,
    ]).toEqual([world.tenant.userId, world.tenant.tokenId, JSON.stringify([TITLE_ACK])])
    expect(await run(world)).toEqual({ published: 0, cancelled: 0 })
  })

  it('writes a line of the activity log for what it publishes, as the deployment for who scheduled it', async () => {
    const world = await newWorld(env.DB, 'schedule-audit')
    await mayPublish(world)
    const id = await post(world)
    await world.agent.publish({
      id,
      version: 1,
      publishAt: LATER,
      acknowledgeWarnings: [TITLE_ACK],
    })

    world.time.set(LATER)
    await run(world, true)

    const { results } = await env.DB.prepare(
      'SELECT action, outcome, actor_kind, actor_user_id, actor_token_id, target_type, target_id, detail FROM audit_log WHERE site_id = ?1',
    )
      .bind(world.tenant.key)
      .all()
    expect(results).toEqual([
      {
        action: 'schedule.publish',
        outcome: 'ok',
        actor_kind: 'system',
        actor_user_id: world.tenant.userId,
        actor_token_id: null,
        target_type: 'entry',
        target_id: id,
        detail: JSON.stringify({
          scheduledAt: LATER,
          scheduledBy: { kind: 'token', tokenId: world.tenant.tokenId },
        }),
      },
    ])
  })

  it('cancels what a token since revoked scheduled, and logs it as denied', async () => {
    const world = await newWorld(env.DB, 'schedule-revoked')
    const id = await scheduled(world)
    await env.DB.prepare('UPDATE tokens SET revoked_at = ?1 WHERE id = ?2')
      .bind(LATER, world.tenant.tokenId)
      .run()

    world.time.set(LATER)

    expect(await run(world, true)).toEqual({ published: 0, cancelled: 1 })
    expect((await entryColumns(world.db, id))?.status).toBe('draft')
    expect(await publicationsOf(world.db, id)).toEqual([])
    const { results } = await env.DB.prepare(
      'SELECT outcome, error_code FROM audit_log WHERE site_id = ?1',
    )
      .bind(world.tenant.key)
      .all()
    expect(results).toEqual([{ outcome: 'denied', error_code: 'insufficient_scope' }])
  })

  it('cancels what a token that still publishes but writes no more entries scheduled, as the boundary refuses publish', async () => {
    const world = await newWorld(env.DB, 'schedule-unwritten')
    const id = await scheduled(world)
    await env.DB.prepare('UPDATE tokens SET scopes = ?1 WHERE id = ?2')
      .bind(JSON.stringify(['content:read', 'content:publish']), world.tenant.tokenId)
      .run()

    world.time.set(LATER)

    expect(await run(world, true)).toEqual({ published: 0, cancelled: 1 })
    expect(await publicationsOf(world.db, id)).toEqual([])
    const { results } = await env.DB.prepare(
      'SELECT outcome, error_code FROM audit_log WHERE site_id = ?1',
    )
      .bind(world.tenant.key)
      .all()
    expect(results).toEqual([{ outcome: 'denied', error_code: 'insufficient_scope' }])
  })

  it('cancels it when the token expired, the person left, or the role no longer publishes', async () => {
    const expired = await newWorld(env.DB, 'schedule-expired')
    const left = await newWorld(env.DB, 'schedule-left')
    const demoted = await newWorld(env.DB, 'schedule-demoted')
    const ids = [await scheduled(expired), await scheduled(left), await scheduled(demoted)]
    await env.DB.prepare('UPDATE tokens SET expires_at = ?1 WHERE id = ?2')
      .bind(LATER, expired.tenant.tokenId)
      .run()
    await env.DB.prepare('DELETE FROM members WHERE user_id = ?1 AND site_id = ?2')
      .bind(left.tenant.userId, left.tenant.key)
      .run()
    await env.DB.prepare("UPDATE members SET role = 'author' WHERE user_id = ?1 AND site_id = ?2")
      .bind(demoted.tenant.userId, demoted.tenant.key)
      .run()

    const runs = []
    for (const world of [expired, left, demoted]) {
      world.time.set(LATER)
      runs.push(await run(world))
    }

    expect(runs).toEqual([
      { published: 0, cancelled: 1 },
      { published: 0, cancelled: 1 },
      { published: 0, cancelled: 1 },
    ])
    for (const [index, world] of [expired, left, demoted].entries()) {
      expect(await publicationsOf(world.db, ids[index] ?? '')).toEqual([])
    }
  })

  it('cancels what an OAuth client scheduled once its grant of the site is revoked', async () => {
    const world = await newWorld(env.DB, 'schedule-oauth-revoked')
    const id = await post(world)
    const client = agentFor(
      world.context({
        principal: {
          kind: 'oauth',
          userId: world.tenant.userId,
          clientId: CLIENT,
          site: world.tenant.key,
          scopes: ['content:read', 'content:write', 'content:publish'],
        },
      }),
    )
    await client.publish({ id, version: 1, publishAt: LATER, acknowledgeWarnings: [TITLE_ACK] })

    world.time.set(LATER)

    await env.OAUTH_KV.put(
      `grant:${world.tenant.userId}:grant-elsewhere`,
      JSON.stringify({
        id: 'grant-elsewhere',
        clientId: CLIENT,
        userId: world.tenant.userId,
        scope: ['content:read', 'content:write', 'content:publish'],
        metadata: { site: 'another-site' },
      }),
    )
    expect(await run(world)).toEqual({ published: 0, cancelled: 1 })
    expect(await publicationsOf(world.db, id)).toEqual([])
  })

  it('takes an entry that changed after it was scheduled back to a draft at the time', async () => {
    const world = await newWorld(env.DB, 'schedule-changed')
    const id = await post(world)
    await world.agent.publish({
      id,
      version: 1,
      publishAt: LATER,
      acknowledgeWarnings: [TITLE_ACK],
    })
    await world.agent.updateDraft({
      id,
      version: 2,
      markdown: `${blogFrontmatter({ title: JSON.stringify(TITLE) })}\nChanged.\n`,
    })

    world.time.set(LATER)

    expect(await run(world)).toEqual({ published: 0, cancelled: 1 })
    expect((await entryColumns(world.db, id))?.status).toBe('draft')
    expect(await publicationsOf(world.db, id)).toEqual([])
  })

  it('is cancelled by unpublish, which leaves a draft', async () => {
    const world = await newWorld(env.DB, 'schedule-cancel')
    const id = await post(world)
    await world.agent.publish({
      id,
      version: 1,
      publishAt: LATER,
      acknowledgeWarnings: [TITLE_ACK],
    })

    const cancelled = await world.agent.unpublish({ id })
    world.time.set(LATER)

    expect([cancelled.outcome, cancelled.entry?.status]).toEqual(['unpublished', 'draft'])
    expect(await run(world)).toEqual({ published: 0, cancelled: 0 })
    expect(await publicationsOf(world.db, id)).toEqual([])
  })

  it('keeps the new time of an entry scheduled again while the cron runs the old one', async () => {
    const world = await newWorld(env.DB, 'schedule-replaced')
    const id = await scheduled(world)
    const outcomes: unknown[] = []
    const later = '2026-10-15T12:00:00.000Z'

    world.time.set(LATER)
    const ran = await run(world, true, {
      log: (line) => outcomes.push(Reflect.get(line, 'outcome')),
      meanwhile: () =>
        world.agent.publish({ id, version: 2, publishAt: later, acknowledgeWarnings: [TITLE_ACK] }),
    })

    expect(ran).toEqual({ published: 0, cancelled: 0 })
    expect(outcomes).toEqual(['superseded'])
    expect((await entryColumns(world.db, id))?.status).toBe('scheduled')
    world.time.set(later)
    expect(await run(world)).toEqual({ published: 1, cancelled: 0 })
    const { results } = await env.DB.prepare(
      "SELECT outcome FROM audit_log WHERE site_id = ?1 AND action = 'schedule.publish'",
    )
      .bind(world.tenant.key)
      .all()
    expect(results).toEqual([])
  })

  it('publishes the others when one fails, tries that one again for a day, and then takes it back to a draft', async () => {
    const world = await newWorld(env.DB, 'schedule-alone')
    const broken = await scheduled(world)
    const other = await createPost(world, { slug: 'other', group: 'other' })
    await createPost(world, { slug: 'otro', locale: 'es', group: 'other' })
    await world.agent.publish({ id: other.id, version: 1, publishAt: LATER })
    const lines: unknown[][] = []
    const failing: Handlers = {
      ...handlers,
      publish: async (input, context) => {
        if (input.id === broken) throw new Error('the store of the site is away')
        return handlers.publish(input, context)
      },
    }
    const ran = (at: string) => {
      world.time.set(at)
      return run(world, false, {
        handlers: failing,
        log: (line) => {
          if (Reflect.get(line, 'entryId') !== broken) return
          lines.push([Reflect.get(line, 'outcome'), Reflect.get(line, 'again')])
        },
      })
    }

    expect(await ran(LATER)).toEqual({ published: 1, cancelled: 0 })
    expect(await ran('2026-10-14T12:00:00.000Z')).toEqual({ published: 0, cancelled: 0 })
    expect((await entryColumns(world.db, broken))?.status).toBe('scheduled')
    expect(await ran('2026-10-14T12:01:00.000Z')).toEqual({ published: 0, cancelled: 1 })
    expect((await entryColumns(world.db, broken))?.status).toBe('draft')
    expect(lines).toEqual([
      ['internal', true],
      ['internal', true],
      ['internal', false],
      ['internal', undefined],
    ])
  })

  const trashed = async (world: World, at: string | null) =>
    routed(env.DB, world.tenant.key)
      .prepare('UPDATE sites SET deleted_at = ?2 WHERE id = ?1')
      .bind(world.tenant.key, at)
      .run()

  it.for(['before it runs', 'while it runs'] as const)(
    'waits for a later run when the site goes to the trash %s',
    async (when) => {
      const world = await newWorld(env.DB, `schedule-trashed-${when.length}`)
      const id = await scheduled(world)
      await world.agent.updateDraft({
        id,
        version: 2,
        markdown: `${blogFrontmatter({ title: JSON.stringify(TITLE) })}\nChanged.\n`,
      })
      world.time.set(LATER)

      const first = await run(world, false, {
        held: [when === 'while it runs'],
        meanwhile: () => trashed(world, LATER),
      })
      const status = (await entryColumns(world.db, id))?.status
      await trashed(world, null)
      const second = await run(world)

      expect([first, status, second, (await entryColumns(world.db, id))?.status]).toEqual([
        { published: 0, cancelled: 0 },
        'scheduled',
        { published: 0, cancelled: 1 },
        'draft',
      ])
    },
  )

  it.for(['unknown_collection', 'conflict'] as const)(
    'waits, however late it is, when it is refused with %s by a definition the site has left',
    async (code) => {
      const world = await newWorld(env.DB, `schedule-refused-${code.length}`)
      const id = await scheduled(world)
      world.time.set('2026-10-16T12:00:00.000Z')
      const refusing: Handlers = {
        ...handlers,
        publish: async () => {
          throw new HollwareError(code, 'The site refuses it.', 'Try another.')
        },
      }
      const atVersion = async (version: number) =>
        routed(env.DB, world.tenant.key)
          .prepare('UPDATE sites SET version = ?2 WHERE id = ?1')
          .bind(world.tenant.key, version)
          .run()
      await atVersion(1)
      compiledAtVersion(world.tenant.site, 1)
      const again: unknown[] = []

      const first = await run(world, false, {
        handlers: refusing,
        meanwhile: () => atVersion(2),
        log: (line) => again.push(Reflect.get(line, 'again')),
      })
      const status = (await entryColumns(world.db, id))?.status
      compiledAtVersion(world.tenant.site, 2)
      const second = await run(world, false, { handlers: refusing })

      expect([first, status, again, second]).toEqual([
        { published: 0, cancelled: 0 },
        'scheduled',
        [false, true],
        { published: 0, cancelled: 1 },
      ])
    },
  )

  it('stays scheduled when others change at every try, and is published on a later run', async () => {
    const world = await newWorld(env.DB, 'schedule-always')
    const id = await scheduled(world)
    world.time.set(LATER)

    const first = await run(world, false, {
      store: { ...world.store, publish: async () => ({ outcome: 'tree_changed' }) },
    })
    const status = (await entryColumns(world.db, id))?.status
    const second = await run(world)

    expect([first, status, second]).toEqual([
      { published: 0, cancelled: 0 },
      'scheduled',
      { published: 1, cancelled: 0 },
    ])
  })

  it('is refused for an entry that is published', async () => {
    const world = await newWorld(env.DB, 'schedule-refused')
    const id = await post(world)

    await world.agent.publish({ id, version: 1, acknowledgeWarnings: [TITLE_ACK] })
    await expect(
      world.agent.publish({ id, version: 2, publishAt: LATER, acknowledgeWarnings: [TITLE_ACK] }),
    ).rejects.toThrow('The entry is published')
  })
})

describe('publishAt with a group', () => {
  async function pair(world: World) {
    await mayPublish(world)
    const en = await createPost(world, { slug: 'launch', group: 'launch' })
    const es = await createPost(world, { slug: 'lanzamiento', locale: 'es', group: 'launch' })
    return { en, es }
  }

  it('schedules every entry of the group, and the cron run publishes them in one step at the time', async () => {
    const world = await newWorld(env.DB, 'schedule-group')
    const { en, es } = await pair(world)

    const scheduled = await world.agent.publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 1 }],
      publishAt: LATER,
    })

    expect([scheduled.outcome, scheduled.entry?.id, scheduled.entry?.status]).toEqual([
      'scheduled',
      en.id,
      'scheduled',
    ])
    expect([
      (await entryColumns(world.db, en.id))?.status,
      (await entryColumns(world.db, es.id))?.status,
    ]).toEqual(['scheduled', 'scheduled'])
    expect(await run(world)).toEqual({ published: 0, cancelled: 0 })

    world.time.set(LATER)
    const lines: object[] = []

    expect(
      await runDueSchedules({
        key: world.tenant.site.key,
        site: async () => world.tenant.site,
        store: world.store,
        handlers,
        clock: world.time.clock,
        log: (line) => lines.push(line),
        scopesOf: (actor, askedAt) =>
          scopesNow(
            { db: env.DB, kv: env.OAUTH_KV },
            actor,
            world.tenant.key,
            world.time.clock.now(),
            askedAt,
          ),
      }),
    ).toEqual({ published: 2, cancelled: 0 })
    expect(lines).toEqual([expect.objectContaining({ kind: 'schedule', outcome: 'published' })])
    expect([
      (await entryColumns(world.db, en.id))?.status,
      (await entryColumns(world.db, es.id))?.status,
    ]).toEqual(['published', 'published'])
    expect(await run(world)).toEqual({ published: 0, cancelled: 0 })
  })

  it('publishes none of the group when one of them changed since, and takes them all back to drafts', async () => {
    const world = await newWorld(env.DB, 'schedule-group-changed')
    const { en, es } = await pair(world)
    await world.agent.publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 1 }],
      publishAt: LATER,
    })
    await world.agent.updateDraft({
      id: es.id,
      version: 2,
      markdown: `${blogFrontmatter({ translationGroup: 'launch' })}\nCambiado.\n`,
    })

    world.time.set(LATER)

    expect(await run(world)).toEqual({ published: 0, cancelled: 2 })
    expect(await publicationsOf(world.db, en.id)).toEqual([])
    expect(await publicationsOf(world.db, es.id)).toEqual([])
    expect([
      (await entryColumns(world.db, en.id))?.status,
      (await entryColumns(world.db, es.id))?.status,
    ]).toEqual(['draft', 'draft'])
    expect(await world.store.dueSchedules(world.tenant.key, LATER)).toEqual([])
  })

  it('publishes none of the group once one of them was taken out of it', async () => {
    const world = await newWorld(env.DB, 'schedule-group-smaller')
    const { en, es } = await pair(world)
    await world.agent.publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 1 }],
      publishAt: LATER,
    })
    await world.agent.unpublish({ id: es.id })
    const outcomes: unknown[] = []

    world.time.set(LATER)
    const ran = await run(world, false, {
      log: (line) => outcomes.push(Reflect.get(line, 'outcome')),
    })

    expect(ran).toEqual({ published: 0, cancelled: 1 })
    expect(outcomes).toEqual(['group_changed'])
    expect(await publicationsOf(world.db, en.id)).toEqual([])
    expect((await entryColumns(world.db, en.id))?.status).toBe('draft')
  })

  it('publishes none of a group scheduled before the size of a group was kept', async () => {
    const world = await newWorld(env.DB, 'schedule-group-old')
    const { en, es } = await pair(world)
    await world.agent.publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 1 }],
      publishAt: LATER,
    })
    await world.db.prepare('UPDATE schedules SET group_size = NULL').run()

    world.time.set(LATER)

    expect(await run(world)).toEqual({ published: 0, cancelled: 2 })
    expect(await publicationsOf(world.db, en.id)).toEqual([])
  })

  it('goes behind what is due after it once it fails, all of it', async () => {
    const world = await newWorld(env.DB, 'schedule-group-behind')
    const { en, es } = await pair(world)
    const next = await createPost(world, { slug: 'next', group: 'next' })
    await createPost(world, { slug: 'siguiente', locale: 'es', group: 'next' })
    await world.agent.publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 1 }],
      publishAt: LATER,
    })
    await world.agent.publish({ id: next.id, version: 1, publishAt: '2026-10-13T12:01:30.000Z' })
    world.time.set('2026-10-13T12:01:00.000Z')
    await run(world, false, { meanwhile: () => Promise.reject(new Error('D1 is away')) })

    const due = await world.store.dueSchedules(world.tenant.key, '2026-10-13T12:02:00.000Z')

    expect(due.map(({ entryId }) => entryId)).toEqual([next.id, en.id, es.id])
  })

  it('schedules nothing when an entry of the group is not at the version given', async () => {
    const world = await newWorld(env.DB, 'schedule-group-stale')
    const { en, es } = await pair(world)

    const answer = await world.agent.publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 7 }],
      publishAt: LATER,
    })

    expect([answer.outcome, answer.failedEntry]).toEqual(['conflict', es.id])
    expect((await entryColumns(world.db, en.id))?.status).toBe('draft')
  })

  it('schedules none of the group when an entry changes between the checks and the write', async () => {
    const world = await newWorld(env.DB, 'schedule-group-race')
    const { en, es } = await pair(world)
    const racing: ContentStore = {
      ...world.store,
      scheduleGroup: async (site, write) => {
        await world.agent.updateDraft({
          id: es.id,
          version: 1,
          markdown: `${blogFrontmatter({ translationGroup: 'launch' })}\nOtra vez.\n`,
        })
        return world.store.scheduleGroup(site, write)
      },
    }

    const answer = await agentFor(world.context({}, racing)).publish({
      id: en.id,
      version: 1,
      group: [{ id: es.id, version: 1 }],
      publishAt: LATER,
    })

    expect([answer.outcome, answer.failedEntry]).toEqual(['conflict', es.id])
    expect((await entryColumns(world.db, en.id))?.status).toBe('draft')
    expect(await world.store.dueSchedules(world.tenant.key, LATER)).toEqual([])
  })

  it('refuses a group with an entry already published', async () => {
    const world = await newWorld(env.DB, 'schedule-group-live')
    const { en, es } = await pair(world)
    await world.agent.publish({ id: es.id, version: 1 })

    await expect(
      world.agent.publish({
        id: en.id,
        version: 1,
        group: [{ id: es.id, version: 2 }],
        publishAt: LATER,
      }),
    ).rejects.toThrow('of the group is published, so its publication cannot be scheduled')
    expect((await entryColumns(world.db, en.id))?.status).toBe('draft')
  })
})

describe('schedule_unpublish', () => {
  async function published(label: string) {
    const world = await newWorld(env.DB, label)
    await mayPublish(world)
    const id = await post(world)
    await world.agent.publish({ id, version: 1, acknowledgeWarnings: [TITLE_ACK] })
    return { world, id }
  }

  it('keeps a published entry live until its time, then takes it off the site', async () => {
    const { world, id } = await published('unpublish-at')

    const scheduled = await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })
    const read = await world.agent.getEntry({
      collection: 'blog',
      locale: 'en',
      slug: 'scheduled-post',
    })

    expect([scheduled.outcome, scheduled.unpublishAt, read.entry?.unpublishAt]).toEqual([
      'scheduled',
      LATER,
      LATER,
    ])
    expect(await unpublishRun(world)).toEqual({ published: 0, cancelled: 0 })
    expect((await entryColumns(world.db, id))?.status).toBe('published')

    world.time.set(LATER)
    expect(await unpublishRun(world, true)).toEqual({ published: 1, cancelled: 0 })
    expect((await entryColumns(world.db, id))?.status).toBe('draft')
    expect(await unpublishRun(world)).toEqual({ published: 0, cancelled: 0 })
    const { results } = await env.DB.prepare(
      "SELECT outcome FROM audit_log WHERE site_id = ?1 AND action = 'schedule.unpublish'",
    )
      .bind(world.tenant.key)
      .all()
    expect(results).toEqual([{ outcome: 'ok' }])
  })

  it('takes only a published entry, cancels with null, and unpublishes now for a time gone by', async () => {
    const { world, id } = await published('unpublish-cases')
    const draft = (await createPost(world, { slug: 'still-a-draft', group: 'still-a-draft' })).id

    const notLive = await world.agent.scheduleUnpublish({ id: draft, unpublishAt: LATER })
    await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })
    const cancelled = await world.agent.scheduleUnpublish({ id, unpublishAt: null })
    world.time.set(LATER)
    const none = await unpublishRun(world)
    const now = await world.agent.scheduleUnpublish({ id, unpublishAt: '2026-10-13T11:00:00.000Z' })

    expect([notLive.outcome, cancelled.outcome, none, now.outcome]).toEqual([
      'not_published',
      'cancelled',
      { published: 0, cancelled: 0 },
      'unpublished',
    ])
    expect((await entryColumns(world.db, id))?.status).toBe('draft')
  })

  it('is dropped by an unpublish before its time, so a new publication stays live', async () => {
    const { world, id } = await published('unpublish-dropped')
    await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })

    const off = await world.agent.unpublish({ id })
    await world.agent.publish({
      id,
      version: off.entry?.version ?? 0,
      acknowledgeWarnings: [TITLE_ACK],
    })
    world.time.set(LATER)

    expect(await unpublishRun(world)).toEqual({ published: 0, cancelled: 0 })
    expect((await entryColumns(world.db, id))?.status).toBe('published')
  })

  it('leaves the entry live when its unpublication is cancelled or moved while the cron runs', async () => {
    const { world, id } = await published('unpublish-superseded')
    const later = '2026-10-15T12:00:00.000Z'
    await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })
    world.time.set(LATER)

    const outcomes: unknown[] = []
    const moved = await unpublishRun(
      world,
      true,
      () => world.agent.scheduleUnpublish({ id, unpublishAt: later }),
      (line) => outcomes.push(Reflect.get(line, 'outcome')),
    )
    const dueLater = (await world.store.dueUnpublishes(world.tenant.key, later)).map(
      (one) => one.unpublishAt,
    )
    world.time.set(later)
    const cancelled = await unpublishRun(world, true, () =>
      world.agent.scheduleUnpublish({ id, unpublishAt: null }),
    )

    expect([moved, cancelled]).toEqual([
      { published: 0, cancelled: 0 },
      { published: 0, cancelled: 0 },
    ])
    expect(outcomes).toEqual(['superseded'])
    expect(dueLater).toEqual([later])
    expect((await entryColumns(world.db, id))?.status).toBe('published')
  })

  it('goes behind what is due after it once it fails', async () => {
    const { world, id } = await published('unpublish-behind')
    const next = await createPost(world, { slug: 'next', group: 'next' })
    await createPost(world, { slug: 'siguiente', locale: 'es', group: 'next' })
    await world.agent.publish({ id: next.id, version: 1 })
    await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })
    await world.agent.scheduleUnpublish({ id: next.id, unpublishAt: '2026-10-13T12:01:30.000Z' })
    world.time.set('2026-10-13T12:01:00.000Z')
    await unpublishRun(world, false, () => Promise.reject(new Error('D1 is away')))

    const due = await world.store.dueUnpublishes(world.tenant.key, '2026-10-13T12:02:00.000Z')
    for (const [at, one] of [
      ['2026-10-13T12:02:00.000Z', due[0]],
      ['2026-10-13T12:03:00.000Z', due[1]],
    ] as const) {
      world.time.set(at)
      await world.store.putBack(world.tenant.key, { kind: 'unpublish', id: one?.id ?? '' })
    }
    const again = await world.store.dueUnpublishes(world.tenant.key, '2026-10-13T12:04:00.000Z')

    expect(due.map(({ entryId }) => entryId)).toEqual([next.id, id])
    expect(again.map(({ entryId }) => entryId)).toEqual([next.id, id])
  })

  it('goes before one that failed, even when its own time passed while it was written', async () => {
    const { world, id } = await published('unpublish-late')
    const next = await createPost(world, { slug: 'next', group: 'next' })
    await createPost(world, { slug: 'siguiente', locale: 'es', group: 'next' })
    await world.agent.publish({ id: next.id, version: 1 })
    await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })
    world.time.set('2026-10-13T12:01:00.000Z')
    await unpublishRun(world, false, () => Promise.reject(new Error('D1 is away')))
    world.time.set('2026-10-13T12:02:00.000Z')
    await world.store.scheduleUnpublish(world.tenant.key, {
      entryId: next.id,
      at: '2026-10-13T12:01:59.000Z',
      actor: {
        kind: 'token',
        userId: world.tenant.userId,
        tokenId: world.tenant.tokenId,
        meta: null,
      },
    })

    const due = await world.store.dueUnpublishes(world.tenant.key, '2026-10-13T12:02:00.000Z')

    expect(due.map(({ entryId }) => entryId)).toEqual([next.id, id])
  })

  it('answers a conflict when it runs for an unpublication that is gone, and writes nothing', async () => {
    const { world, id } = await published('unpublish-gone')

    await expect(
      agentFor({ ...world.context(), due: 'unp_gone' }).unpublish({ id }),
    ).rejects.toThrow('was replaced or cancelled while it ran')
    expect((await entryColumns(world.db, id))?.status).toBe('published')
  })

  it('does not unpublish for a token since revoked, and drops the schedule', async () => {
    const { world, id } = await published('unpublish-revoked')
    await world.agent.scheduleUnpublish({ id, unpublishAt: LATER })
    await env.DB.prepare('UPDATE tokens SET revoked_at = ?1 WHERE id = ?2')
      .bind(LATER, world.tenant.tokenId)
      .run()

    world.time.set(LATER)

    expect(await unpublishRun(world)).toEqual({ published: 0, cancelled: 1 })
    expect((await entryColumns(world.db, id))?.status).toBe('published')
    expect(await unpublishRun(world)).toEqual({ published: 0, cancelled: 0 })
  })
})
