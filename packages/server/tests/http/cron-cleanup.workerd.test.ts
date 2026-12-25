import { defineCollection, defineComponent, defineConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { backupKey } from '../../src/backup/run.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { seedSite, type SeededSite } from '../support/sites.ts'
import type { HollwareEnv } from '../../src/index.ts'
import { enqueue, isEventMessage, type EventMessage } from '../../src/events/run.ts'
import { connect } from '../../src/db/d1.ts'
import {
  recordAttempt,
  markSent,
  failedDeliveries,
  sendAgain,
  unsentEvents,
} from '../../src/db/events.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { routed, siteSql } from '../support/store.ts'
import { boot, captureLogs, NOW, restoreLogs, SITE_KEY } from './support.ts'

const handlers = allHandlers()

afterEach(() => {
  restoreLogs()
})

const PAST = '2000-01-01T00:00:00.000Z'
const FUTURE = '2099-01-01T00:00:00.000Z'

async function failedAt(site: string, ids: readonly string[]) {
  for (const id of ids) {
    await routed(env.DB, site)
      .prepare(
        "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, last_error, created_at, updated_at) VALUES (?3, ?1, ?2, 'webhook:hook', 5, 'HTTP 503', ?4, ?4)",
      )
      .bind(site, id, `dlv_${id.slice(4)}`, NOW)
      .run()
  }
}

describe('the cron trigger and what of sign-in expired', () => {
  it('disconnects the apps an anonymization left, and logs a step that failed', async () => {
    const worker = boot()
    const tag = crypto.randomUUID().slice(0, 8)
    const user = `usr_gone_${tag}`
    await worker.env.DB.batch([
      worker.env.DB.prepare(
        'INSERT INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
      ).bind(`cron-apps-${tag}`, PAST),
      worker.env.DB.prepare(
        'INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?4)',
      ).bind(`anm_${tag}`, `cron-apps-${tag}`, user, PAST),
    ])
    await env.OAUTH_KV.put(`grant:${user}:app`, '{}')
    const run = () =>
      worker.worker.scheduled(
        { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
        worker.env,
        worker.ctx,
      )
    const logs = captureLogs()
    const failing = vi.spyOn(env.OAUTH_KV, 'list').mockRejectedValueOnce(new Error('KV is down'))

    await run()
    await worker.settle()
    failing.mockRestore()
    const kept = await env.OAUTH_KV.get(`grant:${user}:app`)
    await run()
    await worker.settle()
    await run()
    await worker.settle()

    expect(logs.entries()).toContainEqual(
      expect.objectContaining({ kind: 'cron_failed', step: 'grants' }),
    )
    expect([kept === null, await env.OAUTH_KV.get(`grant:${user}:app`)]).toEqual([false, null])
    expect(
      await worker.env.DB.prepare('SELECT count(*) AS n FROM grant_cleanups WHERE user_id = ?1')
        .bind(user)
        .first<number>('n'),
    ).toBe(0)
  })

  it('drops the challenges, sessions and agent grants that expired, the revoked grants, and keeps the others', async () => {
    const worker = boot()
    const db = worker.env.DB
    const user = `usr_${crypto.randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase()}`
    await db
      .prepare(
        "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Cron', 'editor', ?2, ?2)",
      )
      .bind(user, PAST)
      .run()
    const tag = crypto.randomUUID().slice(0, 8)
    const challenge = (id: string, expires: string) =>
      db
        .prepare(
          "INSERT INTO auth_challenges (id, challenge, purpose, expires_at, created_at, updated_at) VALUES (?1, 'c', 'authenticate', ?2, ?3, ?3)",
        )
        .bind(id, expires, PAST)
    const session = (id: string, expires: string) =>
      db
        .prepare(
          'INSERT INTO sessions (id, user_id, hash, expires_at, created_at, updated_at) VALUES (?1, ?2, ?1, ?3, ?4, ?4)',
        )
        .bind(id, user, expires, PAST)
    const grant = (id: string, expires: string, revoked: string | null) =>
      db
        .prepare(
          "INSERT INTO agent_grants (id, site_id, user_id, agent, hash, scopes, expires_at, revoked_at, created_at, updated_at) VALUES (?1, ?2, ?3, 'reviewer', ?1, '[]', ?4, ?5, ?6, ?6)",
        )
        .bind(id, `cron-grants-${tag}`, user, expires, revoked, PAST)
    await db.batch([
      db
        .prepare('INSERT INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)')
        .bind(`cron-grants-${tag}`, PAST),
      grant(`agt_old_${tag}`, NOW, null),
      grant(`agt_revoked_${tag}`, FUTURE, PAST),
      grant(`agt_new_${tag}`, '2026-10-13T12:00:00.001Z', null),
      challenge(`chl_old_${tag}`, PAST),
      challenge(`chl_new_${tag}`, FUTURE),
      session(`ses_old_${tag}`, PAST),
      session(`ses_new_${tag}`, FUTURE),
    ])

    await worker.worker.scheduled(
      {
        scheduledTime: Date.parse('2026-10-16T12:01:00Z'),
        cron: '* * * * *',
        noRetry: () => undefined,
      },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    const left = async (table: string) =>
      (
        await db
          .prepare(`SELECT id FROM ${table} WHERE id LIKE ?1 ORDER BY id`)
          .bind(`%_${tag}`)
          .all<{ id: string }>()
      ).results.map((row) => row.id)
    expect(await left('auth_challenges')).toEqual([`chl_new_${tag}`])
    expect(await left('sessions')).toEqual([`ses_new_${tag}`])
    expect(await left('agent_grants')).toEqual([`agt_new_${tag}`])
  })

  it('rebuilds a revision an older pipeline parsed, and stores the sections of those written before them', async () => {
    const worker = boot()
    const seeded = await seedSite(env.DB, SITE_KEY)
    const db = routed(worker.env.DB, SITE_KEY)
    await worker.send('/health')
    const entry = seeded.entries[0]?.id ?? ''
    await db
      .prepare("UPDATE revisions SET pipeline_version = '1', document = '{}' WHERE entry_id = ?1")
      .bind(entry)
      .run()
    const unsectioned = () =>
      db
        .prepare(
          'SELECT count(*) AS n FROM revisions WHERE site_id = ?1 AND schema_version IS NULL',
        )
        .bind(SITE_KEY)
        .first<number>('n')
    expect(await unsectioned()).toBe(seeded.entries.length)

    await worker.worker.scheduled(
      {
        scheduledTime: Date.parse('2026-10-16T12:01:00Z'),
        cron: '* * * * *',
        noRetry: () => undefined,
      },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    const row = await db
      .prepare('SELECT pipeline_version, document FROM revisions WHERE entry_id = ?1')
      .bind(entry)
      .first<{ pipeline_version: string; document: string }>()
    expect(row?.pipeline_version).toBe('4')
    expect(row?.document).not.toBe('{}')
    expect(await unsectioned()).toBe(0)
  })
})

const BLOG = defineCollection({
  schema: z.looseObject({ title: z.string().min(1) }),
  routes: { en: '/en/blog/:slug/', es: '/blog/:slug/' },
  components: {
    callout: defineComponent({
      props: z.strictObject({ type: z.enum(['info', 'warning', 'tip']) }),
      description: 'A highlighted note.',
      example: '::callout{type="tip"}\nKeep it short.\n::',
    }),
  },
})

async function scheduleDraft(db: D1Database, site: SeededSite): Promise<string> {
  const draft = site.entries[2]?.id ?? ''
  await db
    .prepare(
      `INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, acknowledged,
        actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
        VALUES (?1, ?2, ?3, '2026-10-13T11:00:00.000Z', 1, '[]', 'token', ?4, ?5, NULL, ?6, ?6)`,
    )
    .bind(`sch_${crypto.randomUUID()}`, site.site, draft, site.userId, site.tokenId, PAST)
    .run()
  return draft
}

describe('the cron trigger, site by site', () => {
  it('still publishes the due entry of the next site when the work of one site throws', async () => {
    const tag = crypto.randomUUID().slice(0, 8)
    const failing = await seedSite(env.DB, `cron-failing-${tag}`)
    const next = await seedSite(env.DB, `cron-next-${tag}`)
    const worker = boot({
      handlers,
      config: defineConfig({
        sites: {
          [failing.site]: {
            locales: ['en', 'es'],
            defaultLocale: 'en',
            collections: { blog: BLOG },
          },
          [next.site]: { locales: ['en', 'es'], defaultLocale: 'en', collections: { blog: BLOG } },
        },
      }),
    })
    const db = worker.env.DB
    await worker.ready()
    await scheduleDraft(routed(db, failing.site), failing)
    await siteSql(failing.site).prepare('DROP TABLE unpublishes').run()
    const due = await scheduleDraft(routed(db, next.site), next)
    const logs = captureLogs()

    await worker.worker.scheduled(
      {
        scheduledTime: Date.parse('2026-10-13T12:00:00Z'),
        cron: '* * * * *',
        noRetry: () => undefined,
      },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    const status = await routed(db, next.site)
      .prepare('SELECT status FROM entries WHERE id = ?1')
      .bind(due)
      .first<string>('status')
    const lines = logs.entries()
    const failed = lines.findIndex(
      (line) =>
        typeof line === 'object' &&
        line !== null &&
        Reflect.get(line, 'kind') === 'cron_failed' &&
        Reflect.get(line, 'site') === failing.site,
    )
    const published = lines.findIndex(
      (line) =>
        typeof line === 'object' &&
        line !== null &&
        Reflect.get(line, 'kind') === 'schedule' &&
        Reflect.get(line, 'entryId') === due,
    )
    expect(status).toBe('published')
    expect(failed).toBeGreaterThanOrEqual(0)
    expect(published).toBeGreaterThan(failed)
  })
})

describe('the cron trigger, step by step', () => {
  async function cronOf() {
    const site = await seedSite(env.DB, `cron-order-${crypto.randomUUID().slice(0, 8)}`)
    const sent: unknown[] = []
    const worker = boot({
      handlers,
      config: defineConfig({
        sites: {
          [site.site]: { locales: ['en', 'es'], defaultLocale: 'en', collections: { blog: BLOG } },
        },
      }),
      bindings: {
        EVENTS: {
          sendBatch: async (messages: Iterable<{ readonly body: unknown }>) => {
            for (const message of messages) sent.push(message.body)
          },
        },
      },
    })
    await worker.ready()
    const tick = async () => {
      await worker.worker.scheduled(
        {
          scheduledTime: Date.parse('2026-10-13T12:00:00Z'),
          cron: '* * * * *',
          noRetry: () => undefined,
        },
        worker.env,
        worker.ctx,
      )
      await worker.settle()
    }
    return { site, sent, worker, tick }
  }

  it('queues the event of a scheduled publication in the run that publishes it', async () => {
    const { site, sent, worker, tick } = await cronOf()
    const due = await scheduleDraft(routed(worker.env.DB, site.site), site)

    await tick()

    const event = await routed(worker.env.DB, site.site)
      .prepare(
        "SELECT id, sent_at FROM outbox WHERE site_id = ?1 AND entry_id = ?2 AND kind = 'entry.published'",
      )
      .bind(site.site, due)
      .first<{ id: string; sent_at: string | null }>()
    expect(event?.sent_at).not.toBeNull()
    expect(sent).toEqual([{ site: site.site, id: event?.id, generation: 0 }])
  })

  it('unpublishes an entry whose unpublishing is due, and queues its event in that run', async () => {
    const { site, sent, worker, tick } = await cronOf()
    const [entry] = site.entries
    if (entry === undefined) throw new Error('The seeded site has no entry')
    await routed(worker.env.DB, site.site)
      .prepare(
        `INSERT INTO unpublishes (id, site_id, entry_id, unpublish_at, actor_kind, actor_user_id,
        actor_token_id, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, 'token', ?5, ?6, ?4, ?4)`,
      )
      .bind(`unp_${site.tokenId.slice(4)}`, site.site, entry.id, PAST, site.userId, site.tokenId)
      .run()

    await tick()

    expect(
      await routed(worker.env.DB, site.site)
        .prepare('SELECT status, published_rev AS rev FROM entries WHERE id = ?1')
        .bind(entry.id)
        .first(),
    ).toEqual({ status: 'draft', rev: null })
    const event = await routed(worker.env.DB, site.site)
      .prepare(
        "SELECT id FROM outbox WHERE site_id = ?1 AND entry_id = ?2 AND kind = 'entry.unpublished'",
      )
      .bind(site.site, entry.id)
      .first<string>('id')
    expect(sent).toEqual([{ site: site.site, id: event, generation: 0 }])
  })

  it('runs a due activation of a ChangeSet, and fails it when the ChangeSet is gone', async () => {
    const { site, worker, tick } = await cronOf()
    const job = `ajb_${site.tokenId.slice(4)}`
    const write = {
      changeset: `chs_${site.tokenId.slice(4)}`,
      intention: { generation: 1, hash: 'h', review: 'crv_gone', baseSeq: 0 },
    }
    await routed(worker.env.DB, site.site)
      .prepare(
        `INSERT INTO activation_jobs (id, site_id, changeset_id, run_at, state, write,
        actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, 'scheduled', ?5, 'token', ?6, ?7, ?4, ?4)`,
      )
      .bind(
        job,
        site.site,
        write.changeset,
        PAST,
        JSON.stringify(write.intention),
        site.userId,
        site.tokenId,
      )
      .run()

    await tick()

    expect(
      await routed(worker.env.DB, site.site)
        .prepare('SELECT state, failure FROM activation_jobs WHERE id = ?1')
        .bind(job)
        .first(),
    ).toEqual({ state: 'failed', failure: 'not_found' })
    expect(
      await routed(worker.env.DB, site.site)
        .prepare('SELECT action, outcome FROM audit_log WHERE site_id = ?1 AND target_id = ?2')
        .bind(site.site, write.changeset)
        .all()
        .then((answer) => answer.results),
    ).toEqual([{ action: 'schedule.activate', outcome: 'failed' }])
  })

  it('drops the receipts of operations older than 90 days, and keeps the others', async () => {
    const { site, worker, tick } = await cronOf()
    const receipt = (id: string, at: string) =>
      routed(worker.env.DB, site.site)
        .prepare(
          `INSERT INTO operations (id, site_id, key, name, args_hash, state, outcome, result,
          actor_kind, actor_user_id, actor_token_id, created_at, updated_at)
          VALUES (?1, ?2, ?1, 'publish', 'h', 'succeeded', 'published', '{}', 'token', ?3, ?4, ?5, ?5)`,
        )
        .bind(id, site.site, site.userId, site.tokenId, at)
        .run()
    await receipt('opn_01M9PRVZEPNMS2XMNAQMBC5N60', '2026-07-15T11:59:59.999Z')
    await receipt('opn_01M9PRVZEPNMS2XMNAQMBC5N61', '2026-07-15T12:00:00.000Z')

    await tick()

    const { results } = await routed(worker.env.DB, site.site)
      .prepare('SELECT id FROM operations WHERE site_id = ?1')
      .bind(site.site)
      .all<{ id: string }>()
    expect(results).toEqual([{ id: 'opn_01M9PRVZEPNMS2XMNAQMBC5N61' }])
  })

  it('queues an event an earlier run left unsent, as the dispatch a person sent it again as', async () => {
    const { site, sent, worker, tick } = await cronOf()
    const [entry] = site.entries
    if (entry === undefined) throw new Error('The seeded site has no entry')
    const id = `evt_${crypto.randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase()}`
    await routed(worker.env.DB, site.site)
      .prepare(
        `INSERT INTO outbox (id, site_id, kind, entry_id, payload, generation, created_at, updated_at)
        VALUES (?1, ?2, 'entry.published', ?3, '{}', 2, ?4, ?4)`,
      )
      .bind(id, site.site, entry.id, PAST)
      .run()

    await tick()

    expect(sent).toEqual([{ site: site.site, id, generation: 2 }])
  })
})

describe('the daily backup of the cron', () => {
  it('goes to BACKUPS when the Worker binds it, and not to MEDIA', async () => {
    const worker = boot({ bindings: { MEDIA: env.MEDIA, BACKUPS: env.BACKUPS } })
    await worker.ready()
    const created = await env.DB.prepare('SELECT created_at FROM sites WHERE id=?1')
      .bind(SITE_KEY)
      .first<string>('created_at')
    const key = backupKey(SITE_KEY + '@' + created, NOW.slice(0, 10))
    const previous = SITE_KEY + '@2025-01-01T00:00:00.000Z'
    const old = backupKey(previous, '2025-01-01')
    await env.BACKUPS.put(backupKey(previous, NOW.slice(0, 10)), 'previous')
    await env.BACKUPS.put(old, 'previous')
    await env.BACKUPS.put(backupKey(SITE_KEY, NOW.slice(0, 10)), 'legacy')
    await Promise.all([env.BACKUPS.delete(key), env.MEDIA.delete(key)])

    await worker.worker.scheduled(
      { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    expect([(await env.BACKUPS.head(key))?.key, await env.MEDIA.head(key)]).toEqual([key, null])
    expect(await (await env.BACKUPS.get(old))?.text()).toBe('previous')
  })
})

describe('the consumer of the events Queue', () => {
  it('gives up on the event of a message from the dead-letter queue, and says so in the activity log', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-gives-up', [id], null)
    await failedAt(site, [id])
    const abandonedAt = async () =>
      (
        await routed(env.DB, site)
          .prepare('SELECT abandoned_at FROM outbox WHERE id = ?1')
          .bind(id)
          .first<{ abandoned_at: string | null }>()
      )?.abandoned_at
    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
    const batch = (queue: string) => ({
      queue,
      messages: [{ body: { site, id }, ack: () => undefined, retry: () => undefined }],
    })

    await worker.worker.queue(batch('hollware-events'), worker.env, worker.ctx)
    const kept = await abandonedAt()
    await worker.worker.queue(batch('hollware-events-dlq'), worker.env, worker.ctx)
    vi.unstubAllGlobals()

    const lines = await routed(worker.env.DB, site)
      .prepare(
        'SELECT action, outcome, actor_kind, target_type FROM audit_log WHERE target_id = ?1',
      )
      .bind(id)
      .all()

    expect([kept, await abandonedAt()]).toEqual([null, NOW])
    expect(lines.results).toEqual([
      { action: 'event.abandon', outcome: 'failed', actor_kind: 'system', target_type: 'event' },
    ])
  })

  async function missingSite(state: string) {
    const made = `queue-unlisted-${crypto.randomUUID().slice(0, 8)}`
    await env.DB.prepare(
      'INSERT INTO sites (id, definition, version, created_at, updated_at) SELECT ?1, definition, 1, ?2, ?2 FROM sites WHERE id = ?3',
    )
      .bind(made, NOW, SITE_KEY)
      .run()
    const id = `evt_${crypto.randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase()}`
    await routed(env.DB, made)
      .prepare(
        "INSERT INTO outbox (id, site_id, kind, entry_id, payload, state, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, ?4, ?5, ?3, ?3, ?3)",
      )
      .bind(id, made, NOW, JSON.stringify({ id, kind: 'site.changed', site: made, at: NOW }), state)
      .run()
    await env.DB.prepare('DELETE FROM sites WHERE id = ?1').bind(made).run()
    return { site: made, id }
  }
  it.each(['pending', 'queued'])(
    'defers a %s event of a missing site even if markSent runs later',
    async (state) => {
      const worker = boot()
      await worker.ready()
      const { site: made, id } = await missingSite(state)
      const queue = 'hollware-events'
      const verdicts: string[] = []

      await worker.worker.queue(
        {
          queue,
          messages: [
            {
              body: { site: made, id },
              ack: () => verdicts.push('ack'),
              retry: () => verdicts.push('retry'),
            },
          ],
        },
        worker.env,
        worker.ctx,
      )

      await markSent(connect(routed(env.DB, made)), made, [{ id, generation: 0 }], NOW)
      const row = await routed(env.DB, made)
        .prepare('SELECT state, generation, sent_at AS sentAt FROM outbox WHERE id = ?1')
        .bind(id)
        .first()
      expect([verdicts, row]).toEqual([['ack'], { state: 'pending', generation: 1, sentAt: null }])
    },
  )

  it.for([
    ['hollware-events', 'delivers', { sent: 1, abandoned: null, verdicts: ['ack'] }],
    ['hollware-events-dlq', 'gives up on', { sent: 0, abandoned: NOW, verdicts: ['ack'] }],
  ] as const)(
    'from %s, %s the event of a site made since the Worker last read its sites',
    async ([queue, , expected]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      await worker.worker.queue({ queue, messages: [] }, worker.env, worker.ctx)
      const made = `queue-made-${crypto.randomUUID().slice(0, 8)}`
      await seedSite(env.DB, made)
      await env.DB.prepare(
        "UPDATE sites SET version = 1, definition = (SELECT json_set(definition, '$.events', json(?3)) FROM sites WHERE id = ?2) WHERE id = ?1",
      )
        .bind(
          made,
          SITE_KEY,
          JSON.stringify({
            webhooks: [{ name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' }],
          }),
        )
        .run()
      const id = `evt_${crypto.randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase()}`
      await routed(env.DB, made)
        .prepare(
          "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, ?4, ?3, ?3, ?3)",
        )
        .bind(id, made, NOW, JSON.stringify({ id, kind: 'site.changed', site: made, at: NOW }))
        .run()
      await failedAt(made, [id])
      const sent: string[] = []
      const verdicts: string[] = []
      vi.stubGlobal('fetch', async (request: Request) => {
        sent.push(request.url)
        return new Response(null, { status: 200 })
      })

      await worker.worker.queue(
        {
          queue,
          messages: [
            {
              body: { site: made, id },
              ack: () => verdicts.push('ack'),
              retry: () => verdicts.push('retry'),
            },
          ],
        },
        worker.env,
        worker.ctx,
      )

      vi.unstubAllGlobals()
      const row = await routed(env.DB, made)
        .prepare('SELECT abandoned_at FROM outbox WHERE id = ?1')
        .bind(id)
        .first<{ abandoned_at: string | null }>()
      expect({ sent: sent.length, abandoned: row?.abandoned_at, verdicts }).toEqual(expected)
    },
  )

  it.for([
    ['once D1 has it', true, { sent: 1, verdicts: ['ack'], again: 0 }],
    [
      'later, as another message, while D1 does not',
      false,
      { sent: 0, verdicts: ['ack'], again: 1 },
    ],
    [
      'later, as another message, while the site does not answer',
      'away',
      { sent: 0, verdicts: ['ack'], again: 1 },
    ],
    [
      'later, as another message, while D1 has the site in the trash it left',
      'trashed',
      { sent: 0, verdicts: ['ack'], again: 1 },
    ],
    [
      'later, as another message, while D1 does not answer',
      'unread',
      { sent: 0, verdicts: ['ack'], again: 2 },
    ],
    [
      'later, by a retry, when the Queue takes no message',
      'full',
      { sent: 0, verdicts: ['retry'], again: 0 },
    ],
  ] as const)(
    'delivers by the definition the event came with, %s',
    async ([, mirrored, expected]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const made = `queue-warm-${crypto.randomUUID().slice(0, 8)}`
      await seedSite(env.DB, made)
      const define = (db: Pick<D1Database, 'prepare'>, version: number, webhooks: object[]) =>
        db
          .prepare(
            "UPDATE sites SET version = ?2, definition = json_set(?3, '$.events', json(?4)) WHERE id = ?1",
          )
          .bind(made, version, definition, JSON.stringify({ webhooks }))
          .run()
      const definition = await env.DB.prepare('SELECT definition FROM sites WHERE id = ?1')
        .bind(SITE_KEY)
        .first<string>('definition')
      await define(env.DB, 1, [])
      const id = `evt_${crypto.randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase()}`
      const verdicts: string[] = []
      const message = {
        body: { site: made, id },
        ack: () => verdicts.push('ack'),
        retry: () => verdicts.push('retry'),
      }
      const queue = 'hollware-events'
      await worker.worker.queue({ queue, messages: [message] }, worker.env, worker.ctx)
      verdicts.length = 0
      const hook = [{ name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' }]
      const content = routed(env.DB, made)
      await siteDb(env, made).prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(made).run()
      if (mirrored === true) await define(env.DB, 2, hook)
      if (mirrored === 'trashed') {
        await env.DB.prepare('UPDATE sites SET deleted_at = ?2 WHERE id = ?1').bind(made, NOW).run()
      }
      await content
        .prepare(
          "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, ?4, ?3, ?3, ?3)",
        )
        .bind(id, made, NOW, JSON.stringify({ id, kind: 'site.changed', site: made, at: NOW }))
        .run()
      const again: object[] = []
      let sent = 0
      vi.stubGlobal('fetch', async () => {
        sent += 1
        return new Response(null, { status: 200 })
      })

      const SITES = new Proxy(env.SITES, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (name === 'get' && mirrored === 'away') {
            return (id: DurableObjectId) => ({
              run: async (...args: Parameters<SiteStore['run']>) => {
                const asked = args[1][0]?.query.startsWith('SELECT version')
                if (asked && id.equals(env.SITES.idFromName(made))) throw new Error('away')
                return target.get(id).run(...args)
              },
            })
          }
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const DB = new Proxy(env.DB, {
        get: (db, name) => {
          if (name === 'prepare' && mirrored === 'unread') {
            return () => {
              throw new Error('D1 is away')
            }
          }
          const value: unknown = Reflect.get(db, name)
          return typeof value === 'function' ? value.bind(db) : value
        },
      })
      const healthy: string[] = []
      const other = {
        body: { site: SITE_KEY, id: 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
        ack: () => healthy.push('ack'),
        retry: () => healthy.push('retry'),
      }
      await worker.worker.queue(
        { queue, messages: [message, other] },
        {
          ...worker.env,
          DB,
          SITES,
          EVENTS: {
            sendBatch: async (messages: Iterable<object>) => {
              if (mirrored === 'full') throw new Error('full')
              again.push(...messages)
            },
          },
        },
        worker.ctx,
      )
      vi.unstubAllGlobals()

      expect({ sent, verdicts, again: again.length }).toEqual(expected)
      expect(healthy).toEqual(['ack'])
      expect(again).toEqual(
        (mirrored === 'unread' ? [message, other] : expected.again ? [message] : []).map(
          ({ body }) => ({ body, delaySeconds: 60 }),
        ),
      )
    },
  )

  it.for([
    ['a Worker that has read no site', 'cold', 'hollware-events', 'done', ['ack'], 1],
    ['a Worker that read them a while ago', 'warm', 'hollware-events', 'done', ['ack'], 1],
    ['the dead-letter queue', 'cold', 'hollware-events-dlq', 'failed', [], 0],
    [
      'the dead-letter queue of a Worker that has just read them',
      'fresh',
      'hollware-events-dlq',
      'done',
      ['ack'],
      1,
    ],
  ] as const)(
    'keeps the events of a site it cannot read while D1 is away, for %s',
    async ([, start, queue, outcome, verdicts, later]) => {
      const worker = boot()
      const made = `queue-away-${crypto.randomUUID().slice(0, 8)}`
      const taken: string[] = []
      const again: object[] = []
      if (start !== 'cold') {
        await worker.ready()
        await worker.worker.queue({ queue, messages: [] }, worker.env, worker.ctx)
      }
      if (start === 'warm') worker.clock.set('2099-01-01T00:00:00.000Z')
      const DB = new Proxy(env.DB, {
        get: (db, name) => {
          if (name === 'prepare') {
            return () => {
              throw new Error('D1 is away')
            }
          }
          const value: unknown = Reflect.get(db, name)
          return typeof value === 'function' ? value.bind(db) : value
        },
      })
      const body = { site: made, id: 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW' }
      const message = { body, ack: () => taken.push('ack'), retry: () => taken.push('retry') }
      const EVENTS = {
        sendBatch: async (messages: Iterable<object>) => {
          again.push(...messages)
        },
      }

      const ran = await Promise.resolve(
        worker.worker.queue(
          { queue, messages: [message] },
          { ...worker.env, DB, EVENTS },
          worker.ctx,
        ),
      ).then(
        () => 'done',
        () => 'failed',
      )

      expect([ran, taken, again.length]).toEqual([outcome, verdicts, later])
    },
  )

  it('delivers the event of a site restored while the Worker reads its sites', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW'
    const made = await hookedSite('queue-back', [id], NOW)
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        const value: unknown = Reflect.get(db, name)
        if (name !== 'prepare') return typeof value === 'function' ? value.bind(db) : value
        return (sql: string) => {
          if (!sql.endsWith('AS served FROM sites WHERE id = ?1')) return db.prepare(sql)
          return {
            bind: (...values: unknown[]) => ({
              first: async () => {
                await db
                  .prepare('UPDATE sites SET deleted_at = NULL, version = 2 WHERE id = ?1')
                  .bind(made)
                  .run()
                return db
                  .prepare(sql)
                  .bind(...values)
                  .first()
              },
            }),
          }
        }
      },
    })

    const outcome = await consumed(worker, [{ site: made, id }], { DB }, async () => {})

    expect(outcome).toEqual({ sent: [id], verdicts: [`ack ${id}`], again: [] })
  })

  it.for([
    ['the Queue', 'hollware-events'],
    ['the sweep of the cron trigger, with no Queue', null],
  ] as const)(
    'stops delivering by a definition the site moved past while %s delivered its events',
    async ([, queue]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const made = `queue-moving-${crypto.randomUUID().slice(0, 8)}`
      await seedSite(env.DB, made)
      await env.DB.prepare(
        "UPDATE sites SET version = 1, definition = (SELECT json_set(definition, '$.events', json(?3)) FROM sites WHERE id = ?2) WHERE id = ?1",
      )
        .bind(
          made,
          SITE_KEY,
          JSON.stringify({
            webhooks: [{ name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' }],
          }),
        )
        .run()
      const ids = ['evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2']
      for (const id of ids) {
        await routed(env.DB, made)
          .prepare(
            "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, ?4, ?5, ?3, ?3)",
          )
          .bind(
            id,
            made,
            NOW,
            JSON.stringify({ id, kind: 'site.changed', site: made, at: NOW }),
            queue === null ? null : NOW,
          )
          .run()
      }
      const sent: string[] = []
      vi.stubGlobal('fetch', async (request: Request) => {
        if (request.url === 'https://hooks.example.com/in') {
          sent.push(JSON.parse(await request.text()).id)
          await siteDb(env, made)
            .prepare('UPDATE sites SET version = 2 WHERE id = ?1')
            .bind(made)
            .run()
        }
        return new Response(null, { status: 200 })
      })
      const verdicts: string[] = []
      const again: object[] = []

      if (queue === null) {
        await worker.worker.scheduled(
          { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
          worker.env,
          worker.ctx,
        )
        await worker.settle()
      } else {
        await worker.worker.queue(
          {
            queue,
            messages: ids.map((id) => ({
              body: { site: made, id },
              ack: () => verdicts.push(`ack ${id}`),
              retry: () => verdicts.push(`retry ${id}`),
            })),
          },
          {
            ...worker.env,
            EVENTS: {
              sendBatch: async (messages: Iterable<object>) => {
                again.push(...messages)
              },
            },
          },
          worker.ctx,
        )
      }
      vi.unstubAllGlobals()

      const { results: unsent } = await routed(env.DB, made)
        .prepare('SELECT id FROM outbox WHERE sent_at IS NULL ORDER BY id')
        .all<{ id: string }>()
      expect({ sent, verdicts, again, unsent: unsent.map(({ id }) => id) }).toEqual(
        queue === null
          ? { sent: [ids[0]], verdicts: [], again: [], unsent: ids }
          : {
              sent: [ids[0]],
              verdicts: ids.map((id) => `ack ${id}`),
              again: ids.map((id) => ({ body: { site: made, id }, delaySeconds: 60 })),
              unsent: [],
            },
      )
    },
  )

  async function hookedSite(prefix: string, ids: readonly string[], deletedAt: string | null) {
    const made = `${prefix}-${crypto.randomUUID().slice(0, 8)}`
    await seedSite(env.DB, made)
    await env.DB.prepare(
      "UPDATE sites SET version = 1, deleted_at = ?4, definition = (SELECT json_set(definition, '$.events', json(?3)) FROM sites WHERE id = ?2) WHERE id = ?1",
    )
      .bind(
        made,
        SITE_KEY,
        JSON.stringify({
          webhooks: [{ name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' }],
        }),
        deletedAt,
      )
      .run()
    for (const id of ids) {
      await routed(env.DB, made)
        .prepare(
          "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, state, created_at, updated_at) VALUES (?1, ?2, 'site.changed', NULL, ?4, ?3, 'queued', ?3, ?3)",
        )
        .bind(id, made, NOW, JSON.stringify({ id, kind: 'site.changed', site: made, at: NOW }))
        .run()
    }
    return made
  }

  async function consumed(
    worker: ReturnType<typeof boot>,
    bodies: readonly EventMessage[],
    bindings: Partial<HollwareEnv>,
    sending: () => Promise<unknown>,
    queue = 'hollware-events',
  ) {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.url === 'https://hooks.example.com/in') {
        sent.push(JSON.parse(await request.text()).id)
        await sending()
      }
      return new Response(null, { status: 200 })
    })
    const verdicts: string[] = []
    const again: object[] = []
    await worker.worker.queue(
      {
        queue,
        messages: bodies.map((body) => ({
          body,
          ack: () => verdicts.push(`ack ${body.id}`),
          retry: () => verdicts.push(`retry ${body.id}`),
        })),
      },
      {
        ...worker.env,
        ...bindings,
        EVENTS: {
          sendBatch: async (messages: Iterable<object>) => {
            again.push(...messages)
          },
        },
      },
      worker.ctx,
    )
    vi.unstubAllGlobals()
    return { sent, verdicts, again }
  }

  it('defers dispatch when the version matches a different creation of the site', async () => {
    const worker = boot()
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-recreated', [id], null)
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await env.DB.prepare("UPDATE sites SET created_at='2030-01-01' WHERE id=?1").bind(site).run()
    const outcome = await consumed(worker, [{ site, id }], {}, async () => undefined)
    expect(outcome).toEqual({
      sent: [],
      verdicts: [`ack ${id}`],
      again: [{ body: { site, id }, delaySeconds: 60 }],
    })
  })

  it('retains a late success and a dead letter after ordinary deferral but isolates an explicit redispatch', async () => {
    const worker = boot()
    await worker.ready()
    const { id, site } = await missingSite('queued')
    const db = connect(routed(env.DB, site))
    await consumed(worker, [{ id, site }], {}, async () => undefined)
    await consumed(worker, [{ id, site }], {}, async () => undefined, 'hollware-events-dlq')
    const late = { site, eventId: id, generation: 0, subscriber: 'hook', now: NOW, error: null }
    const pending = await unsentEvents(db, site, NOW)
    const success = await recordAttempt(db, late)
    await recordAttempt(db, {
      ...late,
      generation: pending[0]?.generation ?? 0,
      subscriber: 'failed',
      error: 'failed',
    })
    const next = await sendAgain(db, site, id, NOW)
    const stale = await recordAttempt(db, { ...late, subscriber: 'failed' })
    await consumed(worker, [{ id, site }], {}, async () => undefined, 'hollware-events-dlq')
    expect([pending, success, stale, await unsentEvents(db, site, NOW)]).toEqual([
      [{ id, generation: 2, abandon: true }],
      true,
      false,
      [{ id, generation: next?.generation }],
    ])
  })

  it('keeps a late recovery within the deferred dispatch until a manual resend', async () => {
    await boot().ready()
    const { site, id } = await missingSite('queued')
    const store = env.SITES.get(env.SITES.idFromName(site))
    const late = () => store.deferEvent(site, { id, generation: 0 }, NOW, false)
    const db = routed(env.DB, site)
    const abandon = () =>
      db
        .prepare("UPDATE outbox SET state='abandoned', abandoned_at=?1 WHERE id=?2")
        .bind(NOW, id)
        .run()
    await late()
    await abandon()
    expect(await late()).toBe(true)
    await sendAgain(connect(db), site, id, NOW)
    await abandon()
    expect(await late()).toBe(false)
  })

  it('acks an abandoned event of a site in its trash instead of sending it again every minute', async () => {
    const worker = boot()
    await worker.ready()
    const { site, id } = await missingSite('queued')
    const store = env.SITES.get(env.SITES.idFromName(site))
    const db = routed(env.DB, site)
    await store.deferEvent(site, { id, generation: 0 }, NOW, false)
    await db
      .prepare("UPDATE outbox SET state='abandoned', abandoned_at=?1 WHERE id=?2")
      .bind(NOW, id)
      .run()
    const held = await consumed(worker, [{ id, site }], {}, async () => undefined)
    await db.prepare('UPDATE sites SET deleted_at = ?1 WHERE id = ?2').bind(NOW, site).run()
    const trashed = await consumed(worker, [{ id, site }], {}, async () => undefined)
    expect([held, trashed]).toEqual([
      {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { id, site, deferredAt: NOW }, delaySeconds: 60 }],
      },
      { sent: [], verdicts: [`ack ${id}`], again: [] },
    ])
  })

  it('sends an abandoned event of a site gone from D1 again for 30 days of restores counted from no later than now, then acks and logs it', async () => {
    const worker = boot()
    await worker.ready()
    const { site, id } = await missingSite('queued')
    const store = env.SITES.get(env.SITES.idFromName(site))
    await store.deferEvent(site, { id, generation: 0 }, NOW, false)
    await routed(env.DB, site)
      .prepare("UPDATE outbox SET state='abandoned', abandoned_at=?1 WHERE id=?2")
      .bind(NOW, id)
      .run()
    const within = '2026-09-13T12:00:00.001Z'
    const beyond = '2026-09-13T12:00:00.000Z'
    const logs = captureLogs()
    const first = await consumed(worker, [{ id, site }], {}, async () => undefined)
    const kept = await consumed(worker, [{ id, site, deferredAt: within }], {}, async () => {})
    const dropped = await consumed(worker, [{ id, site, deferredAt: beyond }], {}, async () => {})
    const ahead = await consumed(
      worker,
      [{ id, site, deferredAt: '2099-01-01T00:00:00.000Z' }],
      {},
      async () => {},
    )
    expect([first, kept, dropped, ahead]).toEqual([
      {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { id, site, deferredAt: NOW }, delaySeconds: 60 }],
      },
      {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { id, site, deferredAt: within }, delaySeconds: 60 }],
      },
      { sent: [], verdicts: [`ack ${id}`], again: [] },
      {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { id, site, deferredAt: NOW }, delaySeconds: 60 }],
      },
    ])
    expect(
      logs.entries().filter((line) => Reflect.get(Object(line), 'kind') === 'event_dropped'),
    ).toEqual([{ kind: 'event_dropped', site, id, generation: 0, deferredAt: beyond }])
  })

  it('keeps the intent of a dead letter during a restore and drops an obsolete copy', async () => {
    const worker = boot()
    await worker.ready()
    const { id, site } = await missingSite('queued')
    const outcome = await consumed(
      worker,
      [
        { site, id },
        { site, id, generation: 7 },
      ],
      {},
      async () => undefined,
      'hollware-events-dlq',
    )
    expect(outcome).toEqual({
      sent: [],
      verdicts: [`ack ${id}`, `ack ${id}`],
      again: [],
    })
    await consumed(worker, [{ site, id }], {}, async () => undefined)
    expect(await unsentEvents(connect(routed(env.DB, site)), site, NOW)).toEqual([
      { id, generation: 1, abandon: true },
    ])
  })

  it('defers the events of a site whose version it cannot read before one of them, and delivers the others', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const logs = captureLogs()
    const ids = ['evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2']
    const made = await hookedSite('queue-unread', ids, null)
    const other = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V3'
    const healthy = await hookedSite('queue-healthy', [other], null)
    let reads = 0
    const SITES = new Proxy(env.SITES, {
      get: (target, name) => {
        if (name !== 'get') {
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (id: DurableObjectId) => ({
          run: async (...args: Parameters<SiteStore['run']>) => {
            const version =
              args[1][0]?.query === 'SELECT version,created_at FROM sites WHERE id = ?1'
            if (version && id.equals(env.SITES.idFromName(made)) && ++reads === 4) {
              throw new Error('the store is away')
            }
            return target.get(id).run(...args)
          },
        })
      },
    })

    const outcome = await consumed(
      worker,
      [...ids.map((id) => ({ site: made, id })), { site: healthy, id: other }],
      { SITES },
      async () => undefined,
    )

    expect(outcome).toEqual({
      sent: [ids[0], other],
      verdicts: [`ack ${ids[0]}`, `ack ${other}`, `ack ${ids[1]}`],
      again: [{ body: { site: made, id: ids[1] }, delaySeconds: 60 }],
    })
    expect(
      logs.entries().filter((line) => Reflect.get(Object(line), 'kind') === 'events_deferred'),
    ).toEqual([{ kind: 'events_deferred', site: made, message: 'Error: the store is away' }])
  })

  it('delivers the event of a site restored while the batch delivers, which it read in the trash', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const first = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const back = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2'
    const hooked = await hookedSite('queue-first', [first], null)
    const restored = await hookedSite('queue-restored', [back], NOW)

    const outcome = await consumed(
      worker,
      [
        { site: hooked, id: first },
        { site: restored, id: back },
      ],
      {},
      () =>
        env.DB.prepare('UPDATE sites SET deleted_at = NULL, version = 2 WHERE id = ?1')
          .bind(restored)
          .run(),
    )

    expect(outcome).toEqual({
      sent: [first, back],
      verdicts: [`ack ${first}`, `ack ${back}`],
      again: [],
    })
  })

  it('defers the events of a site trashed while the batch delivers, after the Worker read its sites again', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const ids = ['evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2'] as const
    const trashed = await hookedSite('queue-trashed', ids, null)
    let trashing = true

    const outcome = await consumed(
      worker,
      ids.map((id) => ({ site: trashed, id })),
      {},
      async () => {
        if (!trashing) return
        trashing = false
        for (const db of [env.DB, siteDb(env, trashed)]) {
          await db
            .prepare('UPDATE sites SET deleted_at = ?2, version = 2 WHERE id = ?1')
            .bind(trashed, NOW)
            .run()
        }
        worker.clock.set('2026-10-13T12:00:05.000Z')
        await worker.worker.queue(
          { queue: 'hollware-events', messages: [] },
          worker.env,
          worker.ctx,
        )
      },
    )
    worker.clock.set('2026-10-13T12:01:05.000Z')
    let listings = 0
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        const value: unknown = Reflect.get(db, name)
        if (name !== 'prepare') return typeof value === 'function' ? value.bind(db) : value
        return (sql: string) => {
          if (sql === 'SELECT id, version, created_at AS createdAt FROM sites') listings += 1
          return db.prepare(sql)
        }
      },
    })
    const replayed = await consumed(
      worker,
      [ids[1], ids[1]].map((id) => ({ site: trashed, id })),
      { DB },
      async () => {},
    )
    for (const db of [env.DB, siteDb(env, trashed)]) {
      await db
        .prepare('UPDATE sites SET deleted_at = NULL, version = 3 WHERE id = ?1')
        .bind(trashed)
        .run()
    }
    worker.clock.set('2026-10-13T12:02:05.000Z')
    const restored = await consumed(worker, [{ site: trashed, id: ids[1] }], {}, async () => {})

    const waiting = { body: { site: trashed, id: ids[1] }, delaySeconds: 60 }
    expect(listings).toBe(2)
    expect([outcome, replayed, restored]).toEqual([
      {
        sent: [ids[0]],
        verdicts: ids.map((id) => `ack ${id}`),
        again: [{ body: { site: trashed, id: ids[0] }, delaySeconds: 60 }, waiting],
      },
      { sent: [], verdicts: [`ack ${ids[1]}`, `ack ${ids[1]}`], again: [waiting, waiting] },
      { sent: [ids[1]], verdicts: [`ack ${ids[1]}`], again: [] },
    ])
  })

  it.for([
    ['the Queue', 'hollware-events'],
    ['the dead-letter queue', 'hollware-events-dlq'],
    ['the sweep of the cron trigger, with no Queue', null],
  ] as const)(
    'defers the event of a site the Worker reads in the trash while it reads its version, from %s',
    async ([, queue]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const ids = ['evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2'] as const
      const trashed = await hookedSite('queue-raced', ids, null)
      await failedAt(trashed, ids)
      const sent: string[] = []
      let reads = 0
      let raced = false
      const SITES = new Proxy(env.SITES, {
        get: (target, name) => {
          if (name !== 'get') {
            const value: unknown = Reflect.get(target, name)
            return typeof value === 'function' ? value.bind(target) : value
          }
          return (id: DurableObjectId) => ({
            run: async (...args: Parameters<SiteStore['run']>) => {
              const answer = await target.get(id).run(...args)
              const version =
                args[1][0]?.query === 'SELECT version,created_at FROM sites WHERE id = ?1'
              if (!version || !id.equals(env.SITES.idFromName(trashed)) || raced) return answer
              reads += 1
              if (queue === null ? sent.length === 0 : reads < (queue.endsWith('-dlq') ? 3 : 4))
                return answer
              raced = true
              await env.DB.prepare('UPDATE sites SET deleted_at = ?2, version = 2 WHERE id = ?1')
                .bind(trashed, NOW)
                .run()
              worker.clock.set('2026-10-13T12:00:05.000Z')
              await worker.worker.queue(
                { queue: 'hollware-events', messages: [] },
                worker.env,
                worker.ctx,
              )
              return answer
            },
          })
        },
      })
      const rows = (where: string) =>
        routed(env.DB, trashed)
          .prepare(`SELECT id FROM outbox WHERE ${where} ORDER BY id`)
          .all<{ id: string }>()
          .then(({ results }) => results.map(({ id }) => id))

      if (queue === null) {
        await routed(env.DB, trashed)
          .prepare("UPDATE outbox SET state = 'pending', sent_at = NULL")
          .run()
        vi.stubGlobal('fetch', async (request: Request) => {
          if (request.url === 'https://hooks.example.com/in') {
            sent.push(JSON.parse(await request.text()).id)
          }
          return new Response(null, { status: 200 })
        })
        await worker.worker.scheduled(
          { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
          { ...worker.env, SITES },
          worker.ctx,
        )
        await worker.settle()
        vi.unstubAllGlobals()

        expect({ sent, unsent: await rows('sent_at IS NULL') }).toEqual({
          sent: [ids[0]],
          unsent: ids,
        })
        return
      }
      const outcome = await consumed(
        worker,
        ids.map((id) => ({ site: trashed, id })),
        { SITES },
        async () => {},
        queue,
      )
      const dead = queue === 'hollware-events-dlq'
      const waiting = dead
        ? { site: trashed, id: ids[1], abandon: true }
        : { site: trashed, id: ids[1] }
      for (const db of [env.DB, siteDb(env, trashed)]) {
        await db
          .prepare('UPDATE sites SET deleted_at = NULL, version = 3 WHERE id = ?1')
          .bind(trashed)
          .run()
      }
      worker.clock.set('2026-10-13T12:01:05.000Z')
      const restored = await consumed(worker, [waiting], {}, async () => {})

      expect([outcome, restored, await rows('abandoned_at IS NOT NULL')]).toEqual([
        {
          sent: dead ? [] : [ids[0]],
          verdicts: ids.map((id) => `ack ${id}`),
          again: [{ body: waiting, delaySeconds: 60 }],
        },
        { sent: dead ? [] : [ids[1]], verdicts: [`ack ${ids[1]}`], again: [] },
        dead ? ids : [],
      ])
    },
  )

  it('sends no event a message abandoned, to a duplicate of the Queue in the same batch', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-twice', [id], null)
    await failedAt(site, [id])

    const outcome = await consumed(
      worker,
      [
        { site, id, abandon: true },
        { site, id },
      ],
      {},
      async () => {},
    )
    const abandoned = await routed(env.DB, site)
      .prepare('SELECT abandoned_at FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('abandoned_at')

    expect({ ...outcome, abandoned }).toEqual({
      sent: [],
      verdicts: [`ack ${id}`, `ack ${id}`],
      again: [],
      abandoned: NOW,
    })
  })

  it('sends no abandoned event from the sweep of the cron trigger, with no Queue', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('sweep-abandoned', [id], null)
    await routed(env.DB, site)
      .prepare("UPDATE outbox SET state = 'abandoned', sent_at = NULL, abandoned_at = ?1")
      .bind(NOW)
      .run()
    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(request.url)
      return new Response(null, { status: 200 })
    })

    await worker.worker.scheduled(
      { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
      worker.env,
      worker.ctx,
    )
    await worker.settle()
    vi.unstubAllGlobals()

    expect(sent.filter((url) => url === 'https://hooks.example.com/in')).toEqual([])
  })

  it.for([
    [
      'delivers an event sent again, and abandons nothing by the dead letter of its first dispatch read before it',
      ['abandon', 'retry'],
      { sent: 1, abandoned: false },
    ],
    [
      'delivers an event sent again, and abandons nothing by the dead letter of its first dispatch read after it',
      ['retry', 'abandon'],
      { sent: 1, abandoned: false },
    ],
    [
      'abandons an event sent again by the dead letter of its new dispatch, not by that of its first',
      ['abandon', 'dead'],
      { sent: 0, abandoned: true },
    ],
  ] as const)('%s', async ([, order, expected]) => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-again', [id], null)
    await routed(env.DB, site)
      .prepare(
        "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, last_error, created_at, updated_at) VALUES ('dlv_01JAB3XQ8ZK4M6N2P5R7S9T0V1', ?1, ?2, 'webhook:hook', 5, 'HTTP 503', ?3, ?3)",
      )
      .bind(site, id, NOW)
      .run()
    const db = connect(siteDb(env, site))
    const queued: EventMessage[] = []
    const again = await sendAgain(db, site, id, NOW)
    await enqueue({
      queue: {
        sendBatch: async (messages) =>
          void queued.push(...Array.from(messages, ({ body }) => body)),
      },
      db,
      site,
      events: again === undefined ? [] : [again],
      clock: worker.clock,
    })
    const messages = {
      abandon: { site, id, generation: 0, abandon: true },
      retry: queued[0] ?? { site, id },
      dead: { ...queued[0], site, id, abandon: true },
    }

    const outcome = await consumed(
      worker,
      order.map((name) => messages[name]),
      {},
      async () => {},
    )
    const abandoned = await routed(env.DB, site)
      .prepare('SELECT abandoned_at FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string | null>('abandoned_at')

    expect({ queued, sent: outcome.sent, abandoned }).toEqual({
      queued: [{ site, id, generation: 1 }],
      sent: expected.sent === 1 ? [id] : [],
      abandoned: expected.abandoned ? NOW : null,
    })
  })

  async function failedOnce(prefix: string) {
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite(prefix, [id], null)
    await failedAt(site, [id])
    return { id, site, db: connect(siteDb(env, site)) }
  }

  it('leaves unsent the dispatch a person sent again, when the one before it is marked sent late', async () => {
    const worker = boot()
    await worker.ready()
    const { id, site, db } = await failedOnce('queue-late-mark')
    await routed(env.DB, site)
      .prepare("UPDATE outbox SET state = 'pending', sent_at = NULL, generation = 1")
      .run()

    await enqueue({
      queue: {
        sendBatch: async () => {
          const again = await sendAgain(db, site, id, NOW)
          await enqueue({
            queue: {
              sendBatch: async () => {
                throw new Error('the Queue is away')
              },
            },
            db,
            site,
            events: again === undefined ? [] : [again],
            clock: worker.clock,
          }).catch(() => undefined)
        },
      },
      db,
      site,
      events: [{ id, generation: 1 }],
      clock: worker.clock,
    })

    expect(await unsentEvents(db, site, NOW)).toEqual([{ id, generation: 2 }])
  })

  it.for([
    ['a dispatch a person sent again', true],
    ['a copy of its message', false],
  ] as const)(
    'keeps the delivery %s made while an older attempt failed, and neither sends it again nor abandons it',
    async ([, sentAgain]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const { id, site, db } = await failedOnce('queue-late-fail')
      const verdicts: string[] = []
      const message = (name: string, generation: number | undefined) => ({
        body: { site, id, generation },
        ack: () => verdicts.push(`ack ${name}`),
        retry: () => verdicts.push(`retry ${name}`),
      })
      let calls = 0
      vi.stubGlobal('fetch', async (request: Request) => {
        if (request.url !== 'https://hooks.example.com/in')
          return new Response(null, { status: 200 })
        calls += 1
        if (calls > 1) return new Response(null, { status: 200 })
        const again = sentAgain ? await sendAgain(db, site, id, NOW) : { generation: 0 }
        await worker.worker.queue(
          { queue: 'hollware-events', messages: [message('newer', again?.generation)] },
          worker.env,
          worker.ctx,
        )
        return new Response(null, { status: 503 })
      })
      const older = message('older', 0)

      await worker.worker.queue(
        { queue: 'hollware-events', messages: [older] },
        worker.env,
        worker.ctx,
      )
      await worker.worker.queue(
        { queue: 'hollware-events-dlq', messages: [older] },
        worker.env,
        worker.ctx,
      )
      vi.unstubAllGlobals()
      const row = await routed(env.DB, site)
        .prepare(
          'SELECT d.attempts, d.delivered_at, d.last_error, o.abandoned_at FROM deliveries AS d JOIN outbox AS o ON o.id = d.event_id WHERE d.event_id = ?1',
        )
        .bind(id)
        .first()

      expect({ calls, verdicts, row }).toEqual({
        calls: 2,
        verdicts: ['ack newer', 'ack older', 'ack older'],
        row: { attempts: 6, delivered_at: NOW, last_error: null, abandoned_at: null },
      })
    },
  )

  it('records no attempt of a dispatch a person sent again past, and sends that dispatch no more', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site, db } = await failedOnce('queue-past')
    const verdicts: string[] = []
    const message = (name: string, generation: number) => ({
      body: { site, id, generation },
      ack: () => verdicts.push(`ack ${name}`),
      retry: () => verdicts.push(`retry ${name}`),
    })
    let calls = 0
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.url !== 'https://hooks.example.com/in') return new Response(null, { status: 200 })
      calls += 1
      if (calls === 1) await sendAgain(db, site, id, NOW)
      return new Response(null, { status: calls === 1 ? 503 : 500 })
    })
    const run = (name: string, generation: number) =>
      worker.worker.queue(
        { queue: 'hollware-events', messages: [message(name, generation)] },
        worker.env,
        worker.ctx,
      )

    await run('older', 0)
    await run('older', 0)
    worker.clock.set('2026-10-13T12:05:00.000Z')
    await run('newer', 1)
    vi.unstubAllGlobals()
    const row = await routed(env.DB, site)
      .prepare('SELECT attempts, last_error, updated_at FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .first()

    expect({ calls, verdicts, row }).toEqual({
      calls: 2,
      verdicts: ['ack older', 'ack older', 'retry newer'],
      row: {
        attempts: 6,
        last_error: 'the webhook hook answered 500',
        updated_at: '2026-10-13T12:05:00.000Z',
      },
    })
  })

  it('stops sending a dispatch to its next subscribers once a person sent the event again', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site, db } = await failedOnce('queue-two-hooks')
    await env.DB.prepare(
      "UPDATE sites SET definition = json_set(definition, '$.events.webhooks', json(?2)) WHERE id = ?1",
    )
      .bind(
        site,
        JSON.stringify([
          { name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' },
          { name: 'other', url: 'https://hooks.example.com/other', secret: 'HOOK' },
        ]),
      )
      .run()
    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      if (!request.url.startsWith('https://hooks.example.com/')) {
        return new Response(null, { status: 200 })
      }
      sent.push(request.url)
      if (sent.length === 1) {
        const again = await sendAgain(db, site, id, NOW)
        await worker.worker.queue(
          {
            queue: 'hollware-events',
            messages: [
              { body: { site, id, generation: again?.generation }, ack: () => {}, retry: () => {} },
            ],
          },
          worker.env,
          worker.ctx,
        )
      }
      return new Response(null, { status: 200 })
    })

    await worker.worker.queue(
      {
        queue: 'hollware-events',
        messages: [{ body: { site, id, generation: 0 }, ack: () => {}, retry: () => {} }],
      },
      worker.env,
      worker.ctx,
    )
    vi.unstubAllGlobals()

    expect(sent).toEqual([
      'https://hooks.example.com/in',
      'https://hooks.example.com/in',
      'https://hooks.example.com/other',
    ])
  })

  it('delivers from the sweep of the cron trigger, with no Queue, the dispatch a person sent again', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site, db } = await failedOnce('sweep-again')
    await routed(env.DB, site)
      .prepare("UPDATE outbox SET state = 'pending', sent_at = NULL, generation = 1")
      .run()
    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(request.url)
      return new Response(null, { status: 200 })
    })
    const tick = async () => {
      await worker.worker.scheduled(
        { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
        worker.env,
        worker.ctx,
      )
      await worker.settle()
    }

    await tick()
    await tick()
    vi.unstubAllGlobals()
    const row = await routed(env.DB, site)
      .prepare('SELECT state, generation, sent_at FROM outbox WHERE id = ?1')
      .bind(id)
      .first()

    expect(sent.filter((url) => url === 'https://hooks.example.com/in')).toHaveLength(1)
    expect(row).toEqual({ state: 'delivered', generation: 1, sent_at: NOW })
    expect(await unsentEvents(db, site, NOW)).toEqual([])
  })

  it('lists for sending again an event whose every attempt failed before it was recorded, once its dead letter gave up', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const failing = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2'
    const site = await hookedSite('queue-unrecorded', [id, failing], null)
    await failedAt(site, [failing])
    const db = connect(siteDb(env, site))
    const SITES = new Proxy(env.SITES, {
      get: (target, name) => {
        if (name !== 'get') {
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (stub: DurableObjectId) => ({
          run: async (...args: Parameters<SiteStore['run']>) => {
            if (args[1][0]?.query.includes('from "outbox"')) throw new Error('the store is away')
            return target.get(stub).run(...args)
          },
        })
      },
    })
    const verdicts: string[] = []
    const run = (queue: string, bindings: Partial<HollwareEnv>) =>
      worker.worker.queue(
        {
          queue,
          messages: [
            {
              body: { site, id, generation: 0 },
              ack: () => verdicts.push(`ack ${queue}`),
              retry: () => verdicts.push(`retry ${queue}`),
            },
          ],
        },
        { ...worker.env, ...bindings },
        worker.ctx,
      )

    await run('hollware-events', { SITES })
    worker.clock.set('2026-10-13T12:05:00.000Z')
    await run('hollware-events-dlq', {})
    const listed = await failedDeliveries(db, site, 10)
    const again = await sendAgain(db, site, id, NOW)

    expect({ verdicts, listed, again }).toEqual({
      verdicts: ['retry hollware-events', 'ack hollware-events-dlq'],
      listed: [
        {
          event: id,
          kind: 'site.changed',
          payload: JSON.stringify({ id, kind: 'site.changed', site, at: NOW }),
          subscriber: '',
          attempts: 0,
          lastError: null,
          triedAt: '2026-10-13T12:05:00.000Z',
          abandonedAt: '2026-10-13T12:05:00.000Z',
        },
        {
          event: failing,
          kind: 'site.changed',
          payload: JSON.stringify({ id: failing, kind: 'site.changed', site, at: NOW }),
          subscriber: 'webhook:hook',
          attempts: 5,
          lastError: 'HTTP 503',
          triedAt: NOW,
          abandonedAt: null,
        },
      ],
      again: { id, generation: 1 },
    })
  })

  it.for([
    ['while its last attempt was delivering', 'fetch'],
    ['once its last attempt was recorded delivered', 'recorded'],
  ] as const)('delivers an event its dead letter gave up on %s', async ([, when]) => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site, db } = await failedOnce('queue-abandoned-late')
    const message = { body: { site, id, generation: 0 }, ack: () => {}, retry: () => {} }
    const seen: (string | null)[] = []
    const giveUp = async () => {
      await worker.worker.queue(
        { queue: 'hollware-events-dlq', messages: [message] },
        worker.env,
        worker.ctx,
      )
      seen.push(
        await routed(env.DB, site)
          .prepare('SELECT state FROM outbox WHERE id = ?1')
          .bind(id)
          .first<string>('state'),
      )
    }
    let calls = 0
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.url !== 'https://hooks.example.com/in') {
        return new Response(null, { status: 200 })
      }
      calls += 1
      if (when === 'fetch') await giveUp()
      return new Response(null, { status: 200 })
    })
    const SITES = new Proxy(env.SITES, {
      get: (target, name) => {
        if (name !== 'get') {
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (stub: DurableObjectId) => ({
          run: async (...args: Parameters<SiteStore['run']>) => {
            const answer = await target.get(stub).run(...args)
            if (when === 'recorded' && args[1][0]?.query.includes('INSERT INTO deliveries')) {
              await giveUp()
            }
            return answer
          },
        })
      },
    })

    await worker.worker.queue(
      { queue: 'hollware-events', messages: [message] },
      { ...worker.env, SITES },
      worker.ctx,
    )
    vi.unstubAllGlobals()
    const row = await routed(env.DB, site)
      .prepare(
        'SELECT o.state, o.abandoned_at, d.delivered_at FROM outbox AS o JOIN deliveries AS d ON d.event_id = o.id WHERE o.id = ?1',
      )
      .bind(id)
      .first()

    const audited = await routed(env.DB, site)
      .prepare(
        'SELECT action, outcome FROM audit_log WHERE site_id = ?2 AND target_id = ?1 ORDER BY rowid',
      )
      .bind(id, site)
      .all()

    expect({ calls, seen, row, listed: await failedDeliveries(db, site, 10) }).toEqual({
      calls: 1,
      seen: [when === 'fetch' ? 'abandoned' : 'delivered'],
      row: { state: 'delivered', abandoned_at: null, delivered_at: NOW },
      listed: [],
    })
    expect(audited.results).toEqual(
      when === 'fetch'
        ? [
            { action: 'event.abandon', outcome: 'failed' },
            { action: 'event.deliver', outcome: 'ok' },
          ]
        : [],
    )
  })

  function stalled(site: string, before: (query: string) => Promise<void>) {
    return new Proxy(env.SITES, {
      get: (target, name) => {
        if (name !== 'get') {
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (id: DurableObjectId) => ({
          run: async (...args: Parameters<SiteStore['run']>) => {
            if (id.equals(env.SITES.idFromName(site))) {
              for (const { query } of args[1]) await before(query)
            }
            return target.get(id).run(...args)
          },
        })
      },
    })
  }

  async function trash(worker: ReturnType<typeof boot>, site: string) {
    await env.DB.prepare('UPDATE sites SET deleted_at = ?2, version = 2 WHERE id = ?1')
      .bind(site, NOW)
      .run()
    worker.clock.set('2026-10-13T12:00:05.000Z')
    await worker.worker.queue({ queue: 'hollware-events', messages: [] }, worker.env, worker.ctx)
  }

  const stateOf = (site: string, id: string) =>
    routed(env.DB, site)
      .prepare('SELECT state FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('state')

  it('defers a dead letter whose site the Worker reads in the trash once it read the event', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('dead-moved')
    let moved = false
    const SITES = stalled(site, async (query) => {
      if (moved || !query.includes('from "outbox"')) return
      moved = true
      await trash(worker, site)
    })

    const outcome = await consumed(
      worker,
      [{ site, id, generation: 0 }],
      { SITES },
      async () => {},
      'hollware-events-dlq',
    )

    expect({ outcome, state: await stateOf(site, id) }).toEqual({
      outcome: {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0, abandon: true }, delaySeconds: 60 }],
      },
      state: 'queued',
    })
  })

  it.for([
    ['completes', 'hollware-events'],
    ['gives up on', 'hollware-events-dlq'],
  ] as const)(
    'defers the event it %s when the store of its site moves past the definition just before',
    async ([, queue]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const { id, site } = await failedOnce('moved-at-write')
      let moved = false
      const SITES = stalled(site, async (query) => {
        if (moved || !query.startsWith('update "outbox"')) return
        moved = true
        await siteDb(env, site)
          .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
          .bind(site)
          .run()
      })
      const dead = queue === 'hollware-events-dlq'

      const outcome = await consumed(
        worker,
        [{ site, id, generation: 0 }],
        { SITES },
        async () => {},
        queue,
      )

      expect({ outcome, state: await stateOf(site, id) }).toEqual({
        outcome: {
          sent: dead ? [] : [id],
          verdicts: [`ack ${id}`],
          again: [
            {
              body: dead ? { site, id, generation: 0, abandon: true } : { site, id, generation: 0 },
              delaySeconds: 60,
            },
          ],
        },
        state: 'queued',
      })
    },
  )

  it('completes by dead letter an event it gave up on whose last delivery was recorded since', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('dead-recovers')
    await routed(env.DB, site).batch([
      routed(env.DB, site)
        .prepare('UPDATE deliveries SET delivered_at = ?2, last_error = NULL WHERE event_id = ?1')
        .bind(id, NOW),
      routed(env.DB, site)
        .prepare("UPDATE outbox SET state = 'abandoned', abandoned_at = ?2 WHERE id = ?1")
        .bind(id, NOW),
    ])

    const outcome = await consumed(
      worker,
      [{ site, id, generation: 0 }],
      {},
      async () => {},
      'hollware-events-dlq',
    )
    const audited = await routed(env.DB, site)
      .prepare('SELECT action, outcome FROM audit_log WHERE site_id = ?2 AND target_id = ?1')
      .bind(id, site)
      .all()

    expect({ outcome, state: await stateOf(site, id), audited: audited.results }).toEqual({
      outcome: { sent: [], verdicts: [`ack ${id}`], again: [] },
      state: 'delivered',
      audited: [{ action: 'event.deliver', outcome: 'ok' }],
    })
  })

  it.for([
    ['message', 'hollware-events'],
    ['dead letter', 'hollware-events-dlq'],
  ] as const)(
    'defers the recovery by %s of an event given up on once delivered when the store moves past the definition just before',
    async ([, queue]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const { id, site } = await failedOnce('moved-at-recovery')
      await routed(env.DB, site).batch([
        routed(env.DB, site)
          .prepare('UPDATE deliveries SET delivered_at = ?2, last_error = NULL WHERE event_id = ?1')
          .bind(id, NOW),
        routed(env.DB, site)
          .prepare("UPDATE outbox SET state = 'abandoned', abandoned_at = ?2 WHERE id = ?1")
          .bind(id, NOW),
      ])
      let moved = false
      const SITES = stalled(site, async (query) => {
        if (moved || !query.startsWith('update "outbox"')) return
        moved = true
        await siteDb(env, site)
          .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
          .bind(site)
          .run()
      })
      const dead = queue === 'hollware-events-dlq'

      const outcome = await consumed(
        worker,
        [{ site, id, generation: 0 }],
        { SITES },
        async () => {},
        queue,
      )

      expect({ outcome, state: await stateOf(site, id) }).toEqual({
        outcome: {
          sent: [],
          verdicts: [`ack ${id}`],
          again: [
            {
              body: dead ? { site, id, generation: 0, abandon: true } : { site, id, generation: 0 },
              delaySeconds: 60,
            },
          ],
        },
        state: 'abandoned',
      })
    },
  )

  it('defers instead of retrying a failed attempt once the Worker reads the site in the trash', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('failed-moved')
    let moved = false
    const SITES = stalled(site, async (query) => {
      if (moved || !query.includes('INSERT INTO deliveries')) return
      moved = true
      await trash(worker, site)
    })

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {
      throw new Error('the hook is down')
    })

    expect(outcome).toEqual({
      sent: [id],
      verdicts: [`ack ${id}`],
      again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
    })
  })

  it('defers a delivered event once the Worker reads the site in the trash while it counts what reached', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('counted-moved')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (query.startsWith('select') && query.includes('from "outbox"') && ++reads === 3) {
        await trash(worker, site)
      }
    })

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {})

    expect({ outcome, state: await stateOf(site, id) }).toEqual({
      outcome: {
        sent: [id],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      state: 'queued',
    })
  })

  it('defers instead of retrying a failed attempt once the store of its site moves past the definition as it counts what reached', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('failed-counted-moved')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (!query.startsWith('select') || !query.includes('from "outbox"') || ++reads !== 3) return
      await siteDb(env, site)
        .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
        .bind(site)
        .run()
    })

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {
      throw new Error('the hook is down')
    })

    expect({ outcome, state: await stateOf(site, id) }).toEqual({
      outcome: {
        sent: [id],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      state: 'queued',
    })
  })

  it('sends nothing once the store of its site moves past the definition as it reads the dispatch before a send', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('moved-at-send')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (!query.startsWith('select') || !query.includes('from "outbox"') || ++reads !== 2) return
      await siteDb(env, site)
        .prepare('UPDATE sites SET version = version + 1 WHERE id = ?1')
        .bind(site)
        .run()
    })

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {})

    expect({ outcome, state: await stateOf(site, id) }).toEqual({
      outcome: {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      state: 'queued',
    })
  })

  it('sends nothing once the Worker reads a newer definition of the live site as it reads the dispatch before a send', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('redefined-at-send')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (!query.startsWith('select') || !query.includes('from "outbox"') || ++reads !== 2) return
      await env.DB.prepare('UPDATE sites SET version = version + 1 WHERE id = ?1').bind(site).run()
      worker.clock.set('2026-10-13T12:00:05.000Z')
      await worker.worker.queue({ queue: 'hollware-events', messages: [] }, worker.env, worker.ctx)
    })

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {})

    expect({ outcome, state: await stateOf(site, id) }).toEqual({
      outcome: {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      state: 'queued',
    })
  })

  it('sends nothing once the Worker reads the site in the trash as it reads the dispatch before a send', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('trashed-at-send')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (query.startsWith('select') && query.includes('from "outbox"') && ++reads === 2) {
        await trash(worker, site)
      }
    })
    let calls = 0

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {
      calls++
    })

    expect({ outcome, calls }).toEqual({
      outcome: {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      calls: 0,
    })
  })

  it('defers an event whose dispatch it cannot read before a subscriber', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const logs = captureLogs()
    const { id, site } = await failedOnce('unread-dispatch')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (query.startsWith('select') && query.includes('from "outbox"') && ++reads === 2) {
        throw new Error('the store is away')
      }
    })
    let calls = 0

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {
      calls++
    })
    const attempts = await routed(env.DB, site)
      .prepare('SELECT attempts, last_error FROM deliveries WHERE event_id = ?1')
      .bind(id)
      .all()

    expect({
      outcome,
      calls,
      attempts: attempts.results,
      deferred: logs
        .entries()
        .filter((line) => Reflect.get(Object(line), 'kind') === 'events_deferred')
        .map((line) => Reflect.get(Object(line), 'site')),
    }).toEqual({
      outcome: {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      calls: 0,
      attempts: [{ attempts: 5, last_error: 'HTTP 503' }],
      deferred: [site],
    })
  })

  it('defers an event whose site version it cannot read before a subscriber', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const logs = captureLogs()
    const { id, site } = await failedOnce('unread-before')
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (query === 'SELECT version,created_at FROM sites WHERE id = ?1' && ++reads === 2) {
        throw new Error('the store is away')
      }
    })

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], { SITES }, async () => {})

    expect({
      outcome,
      deferred: logs
        .entries()
        .filter((line) => Reflect.get(Object(line), 'kind') === 'events_deferred'),
    }).toEqual({
      outcome: {
        sent: [],
        verdicts: [`ack ${id}`],
        again: [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      },
      deferred: [{ kind: 'events_deferred', site, message: 'Error: the store is away' }],
    })
  })

  it('completes on its next message an event its dead letter gave up on while it was deferred', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('deferred-late')
    const body = { site, id, generation: 0 }
    let reads = 0
    const SITES = stalled(site, async (query) => {
      if (query === 'SELECT version,created_at FROM sites WHERE id = ?1' && ++reads === 3) {
        throw new Error('the store is away')
      }
    })
    const giveUp = () =>
      worker.worker.queue(
        { queue: 'hollware-events-dlq', messages: [{ body, ack: () => {}, retry: () => {} }] },
        worker.env,
        worker.ctx,
      )

    const first = await consumed(worker, [body], { SITES }, giveUp)
    const given = await stateOf(site, id)
    const next = await consumed(worker, [body], {}, async () => {})
    const audited = await routed(env.DB, site)
      .prepare(
        'SELECT action, outcome FROM audit_log WHERE site_id = ?2 AND target_id = ?1 ORDER BY rowid',
      )
      .bind(id, site)
      .all()

    expect({ first, given, next, state: await stateOf(site, id) }).toEqual({
      first: { sent: [id], verdicts: [`ack ${id}`], again: [{ body, delaySeconds: 60 }] },
      given: 'abandoned',
      next: { sent: [], verdicts: [`ack ${id}`], again: [] },
      state: 'delivered',
    })
    expect(audited.results).toEqual([
      { action: 'event.abandon', outcome: 'failed' },
      { action: 'event.deliver', outcome: 'ok' },
    ])
  })

  it('delivers by a message sent before the upgrade the event it left queued, to the subscribers it had not reached', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-upgraded', [id], null)
    await env.DB.prepare(
      "UPDATE sites SET definition = json_set(definition, '$.events.webhooks', json(?2)) WHERE id = ?1",
    )
      .bind(
        site,
        JSON.stringify([
          { name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' },
          { name: 'other', url: 'https://hooks.example.com/other', secret: 'HOOK' },
        ]),
      )
      .run()
    await routed(env.DB, site)
      .prepare(
        "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, created_at, updated_at) VALUES ('dlv_01JAB3XQ8ZK4M6N2P5R7S9T0V1', ?1, ?2, 'webhook:hook', 1, ?3, ?3, ?3)",
      )
      .bind(site, id, NOW)
      .run()

    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      if (request.url.startsWith('https://hooks.example.com/')) sent.push(request.url)
      return new Response(null, { status: 200 })
    })
    const verdicts: string[] = []
    const run = () =>
      worker.worker.queue(
        {
          queue: 'hollware-events',
          messages: [
            {
              body: { site, id },
              ack: () => verdicts.push('ack'),
              retry: () => verdicts.push('retry'),
            },
          ],
        },
        worker.env,
        worker.ctx,
      )

    await run()
    await run()
    vi.unstubAllGlobals()
    const state = await routed(env.DB, site)
      .prepare('SELECT state FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('state')

    expect({ sent, verdicts, state }).toEqual({
      sent: ['https://hooks.example.com/other'],
      verdicts: ['ack', 'ack'],
      state: 'delivered',
    })
  })

  it('keeps abandoned an event its dead letter gave up on before it reached every subscriber', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site } = await failedOnce('queue-abandoned-between')
    await env.DB.prepare(
      "UPDATE sites SET definition = json_set(definition, '$.events.webhooks', json(?2)) WHERE id = ?1",
    )
      .bind(
        site,
        JSON.stringify([
          { name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' },
          { name: 'other', url: 'https://hooks.example.com/other', secret: 'HOOK' },
        ]),
      )
      .run()
    const message = { body: { site, id, generation: 0 }, ack: () => {}, retry: () => {} }
    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      if (!request.url.startsWith('https://hooks.example.com/')) {
        return new Response(null, { status: 200 })
      }
      sent.push(request.url)
      await worker.worker.queue(
        { queue: 'hollware-events-dlq', messages: [message] },
        worker.env,
        worker.ctx,
      )
      return new Response(null, { status: 200 })
    })

    await worker.worker.queue(
      { queue: 'hollware-events', messages: [message] },
      worker.env,
      worker.ctx,
    )
    vi.unstubAllGlobals()
    const state = await routed(env.DB, site)
      .prepare('SELECT state FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('state')

    expect({ sent, state }).toEqual({ sent: ['https://hooks.example.com/in'], state: 'abandoned' })
  })

  it('completes, by its dead letter, an event every subscriber of which got it before its Worker stopped', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-stopped', [id], null)
    await routed(env.DB, site)
      .prepare(
        "INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, created_at, updated_at) VALUES ('dlv_01JAB3XQ8ZK4M6N2P5R7S9T0V1', ?1, ?2, 'webhook:hook', 1, ?3, ?3, ?3)",
      )
      .bind(site, id, NOW)
      .run()

    const outcome = await consumed(
      worker,
      [{ site, id, generation: 0 }],
      {},
      async () => {},
      'hollware-events-dlq',
    )
    const row = await routed(env.DB, site)
      .prepare('SELECT state, abandoned_at FROM outbox WHERE id = ?1')
      .bind(id)
      .first()
    const audited = await routed(env.DB, site)
      .prepare('SELECT action FROM audit_log WHERE site_id = ?2 AND target_id = ?1')
      .bind(id, site)
      .all()

    expect({ ...outcome, row, audited: audited.results }).toEqual({
      sent: [],
      verdicts: [`ack ${id}`],
      again: [],
      row: { state: 'delivered', abandoned_at: null },
      audited: [],
    })
    expect(await failedDeliveries(connect(siteDb(env, site)), site, 10)).toEqual([])
  })

  it.for([
    ['the Queue', 'hollware-events'],
    ['the sweep of the cron trigger, with no Queue', null],
  ] as const)(
    'sends an event to no webhook the site removed while %s sent it to another, and completes it by the new definition',
    async ([, queue]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
      const site = await hookedSite('queue-removed', [id], null)
      const hooks = (names: readonly string[]) =>
        JSON.stringify(
          names.map((name) => ({
            name,
            url: `https://hooks.example.com/${name}`,
            secret: 'HOOK',
          })),
        )
      const define = (version: number, names: readonly string[]) =>
        env.DB.prepare(
          "UPDATE sites SET version = ?2, definition = json_set(definition, '$.events.webhooks', json(?3)) WHERE id = ?1",
        )
          .bind(site, version, hooks(names))
          .run()
      await define(1, ['in', 'other'])
      if (queue === null) {
        await routed(env.DB, site)
          .prepare("UPDATE outbox SET state = 'pending', sent_at = NULL")
          .run()
      }
      const sent: string[] = []
      vi.stubGlobal('fetch', async (request: Request) => {
        if (!request.url.startsWith('https://hooks.example.com/')) {
          return new Response(null, { status: 200 })
        }
        sent.push(request.url)
        if (sent.length === 1) {
          await define(2, ['in'])
          await siteDb(env, site)
            .prepare('UPDATE sites SET version = 2 WHERE id = ?1')
            .bind(site)
            .run()
        }
        return new Response(null, { status: 200 })
      })
      const again: object[] = []
      const run = async (body: EventMessage) => {
        if (queue === null) {
          await worker.worker.scheduled(
            { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
            worker.env,
            worker.ctx,
          )
          await worker.settle()
          return
        }
        await worker.worker.queue(
          { queue, messages: [{ body, ack: () => {}, retry: () => {} }] },
          {
            ...worker.env,
            EVENTS: {
              sendBatch: async (messages: Iterable<object>) => {
                again.push(...messages)
              },
            },
          },
          worker.ctx,
        )
      }
      const state = () =>
        routed(env.DB, site)
          .prepare('SELECT state FROM outbox WHERE id = ?1')
          .bind(id)
          .first<string>('state')

      await run({ site, id, generation: 0 })
      const between = await state()
      worker.clock.set('2026-10-13T12:00:05.000Z')
      await run({ site, id, generation: 0 })
      vi.unstubAllGlobals()

      expect({ sent, between, after: await state() }).toEqual({
        sent: ['https://hooks.example.com/in'],
        between: queue === null ? 'pending' : 'queued',
        after: 'delivered',
      })
      expect(again).toEqual(
        queue === null ? [] : [{ body: { site, id, generation: 0 }, delaySeconds: 60 }],
      )
    },
  )

  it.for([
    ['the Queue', 'hollware-events'],
    ['the sweep of the cron trigger, with no Queue', null],
  ] as const)(
    'stops %s once the Worker reads its site again at the version the site holds',
    async ([, queue]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const ids = ['evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1', 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2'] as const
      const site = await hookedSite('read-again', ids, null)
      if (queue === null) {
        await routed(env.DB, site)
          .prepare("UPDATE outbox SET state = 'pending', sent_at = NULL")
          .run()
      }
      let reading = true
      const sending = async () => {
        if (!reading) return
        reading = false
        await env.DB.prepare('UPDATE sites SET version = 2 WHERE id = ?1').bind(site).run()
        worker.clock.set('2026-10-13T12:00:05.000Z')
        await worker.worker.queue(
          { queue: 'hollware-events', messages: [] },
          worker.env,
          worker.ctx,
        )
      }
      const rows = async () => {
        const { results } = await routed(env.DB, site)
          .prepare("SELECT id FROM outbox WHERE state IN ('pending', 'queued') ORDER BY id")
          .all<{ id: string }>()
        return results.map(({ id }) => id)
      }

      if (queue === null) {
        const sent: string[] = []
        vi.stubGlobal('fetch', async (request: Request) => {
          if (request.url === 'https://hooks.example.com/in') {
            sent.push(JSON.parse(await request.text()).id)
            await sending()
          }
          return new Response(null, { status: 200 })
        })
        await worker.worker.scheduled(
          { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
          worker.env,
          worker.ctx,
        )
        await worker.settle()
        vi.unstubAllGlobals()

        expect({ sent, open: await rows() }).toEqual({ sent: [ids[0]], open: ids })
        return
      }
      const outcome = await consumed(worker, [{ site, id: ids[0] }], {}, sending)

      expect({ ...outcome, open: await rows() }).toEqual({
        sent: [ids[0]],
        verdicts: [`ack ${ids[0]}`],
        again: [{ body: { site, id: ids[0] }, delaySeconds: 60 }],
        open: ids,
      })
    },
  )

  it('keeps the generation and the abandonment of a dead letter it defers twice, and abandons that dispatch once its site is back', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site, db } = await failedOnce('queue-deferred-twice')
    const again = await sendAgain(db, site, id, NOW)
    for (const target of [env.DB, siteDb(env, site)]) {
      await target
        .prepare('UPDATE sites SET deleted_at = ?2, version = 2 WHERE id = ?1')
        .bind(site, NOW)
        .run()
    }

    const first = await consumed(
      worker,
      [{ site, id, generation: again?.generation }],
      {},
      async () => {},
      'hollware-events-dlq',
    )
    const [replaced] = first.again
      .map((message) => Reflect.get(message, 'body'))
      .filter(isEventMessage)
    worker.clock.set('2026-10-13T12:01:05.000Z')
    const second = await consumed(
      worker,
      replaced === undefined ? [] : [replaced],
      {},
      async () => {},
    )
    for (const target of [env.DB, siteDb(env, site)]) {
      await target
        .prepare('UPDATE sites SET deleted_at = NULL, version = 3 WHERE id = ?1')
        .bind(site)
        .run()
    }
    worker.clock.set('2026-10-13T12:02:05.000Z')
    const [last] = second.again
      .map((message) => Reflect.get(message, 'body'))
      .filter(isEventMessage)
    const third = await consumed(worker, last === undefined ? [] : [last], {}, async () => {})
    const row = await routed(env.DB, site)
      .prepare('SELECT state, generation FROM outbox WHERE id = ?1')
      .bind(id)
      .first()

    const waiting = { site, id, generation: 1, abandon: true }
    expect([first.again, second.again]).toEqual([
      [{ body: waiting, delaySeconds: 60 }],
      [{ body: waiting, delaySeconds: 60 }],
    ])
    expect({ third, row }).toEqual({
      third: { sent: [], verdicts: [`ack ${id}`], again: [] },
      row: { state: 'abandoned', generation: 1 },
    })
  })

  it('takes as a message only a site, an id, a whole generation from 0, an abandonment of true or false and the time of a first deferral', () => {
    const site = 'queue-shapes'
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'

    expect(
      [
        { site, id },
        { site, id, generation: 3, abandon: false },
        { site, id, generation: 0.5 },
        { site, id, generation: -1 },
        { site, id, generation: 2 ** 53 },
        { site, id, abandon: 1 },
        { site },
        { site, id, deferredAt: NOW },
        { site, id, deferredAt: 'yesterday' },
        { site, id, deferredAt: 0 },
      ].map(isEventMessage),
    ).toEqual([true, true, false, false, false, false, false, true, false, false])
  })

  it.for([
    ['a generation written as text', { generation: '0' }],
    ['a generation of null', { generation: null }],
    ['an abandonment written as text', { generation: 0, abandon: 'true' }],
  ] as const)(
    'drops a message with %s, and neither delivers nor abandons its event',
    async ([, extra]) => {
      const worker = boot()
      Reflect.set(worker.env, 'HOOK', 'whsec_hook')
      await worker.ready()
      const { id, site } = await failedOnce('queue-malformed')
      const sent: string[] = []
      vi.stubGlobal('fetch', async (request: Request) => {
        sent.push(request.url)
        return new Response(null, { status: 200 })
      })
      const verdicts: string[] = []
      const message = (queue: string) => ({
        queue,
        messages: [
          {
            body: { site, id, ...extra },
            ack: () => verdicts.push(`ack ${queue}`),
            retry: () => verdicts.push(`retry ${queue}`),
          },
        ],
      })

      await worker.worker.queue(message('hollware-events'), worker.env, worker.ctx)
      await worker.worker.queue(message('hollware-events-dlq'), worker.env, worker.ctx)
      vi.unstubAllGlobals()
      const state = await routed(env.DB, site)
        .prepare('SELECT state FROM outbox WHERE id = ?1')
        .bind(id)
        .first<string>('state')

      expect({ sent, verdicts, state }).toEqual({
        sent: [],
        verdicts: ['ack hollware-events', 'ack hollware-events-dlq'],
        state: 'queued',
      })
    },
  )

  it('retries a message whose abandonment failed, and still defers and delivers the others of its batch', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const waiting = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const failing = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V2'
    const healthy = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V3'
    const trashed = await hookedSite('batch-trashed', [waiting], NOW)
    const broken = await hookedSite('batch-broken', [failing], null)
    await failedAt(broken, [failing])
    const fine = await hookedSite('batch-fine', [healthy], null)
    const SITES = new Proxy(env.SITES, {
      get: (target, name) => {
        if (name !== 'get') {
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (stub: DurableObjectId) => ({
          run: async (...args: Parameters<SiteStore['run']>) => {
            const abandoning = args[1].some(({ query }) => query.includes('"abandoned_at" = ?'))
            if (abandoning && stub.equals(env.SITES.idFromName(broken))) {
              throw new Error('the store is away')
            }
            return target.get(stub).run(...args)
          },
        })
      },
    })
    const logs = captureLogs()

    const outcome = await consumed(
      worker,
      [
        { site: trashed, id: waiting },
        { site: broken, id: failing, abandon: true },
        { site: fine, id: healthy },
      ],
      { SITES },
      async () => {},
    )

    expect(outcome).toEqual({
      sent: [healthy],
      verdicts: [`retry ${failing}`, `ack ${healthy}`, `ack ${waiting}`],
      again: [{ body: { site: trashed, id: waiting }, delaySeconds: 60 }],
    })
    expect(
      logs.entries().filter((line) => Reflect.get(Object(line), 'kind') === 'event_failed'),
    ).toEqual([
      {
        kind: 'event_failed',
        site: broken,
        id: failing,
        abandon: true,
        message: 'Error: the store is away',
      },
    ])
  })

  it('completes an event whose failed subscriber another copy delivered while it sent to the next, and asks for no retry', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const id = 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0V1'
    const site = await hookedSite('queue-superseded', [id], null)
    await env.DB.prepare(
      "UPDATE sites SET definition = json_set(definition, '$.events.webhooks', json(?2)) WHERE id = ?1",
    )
      .bind(
        site,
        JSON.stringify([
          { name: 'hook', url: 'https://hooks.example.com/in', secret: 'HOOK' },
          { name: 'other', url: 'https://hooks.example.com/other', secret: 'HOOK' },
        ]),
      )
      .run()
    const verdicts: string[] = []
    const message = (name: string) => ({
      body: { site, id, generation: 0 },
      ack: () => verdicts.push(`ack ${name}`),
      retry: () => verdicts.push(`retry ${name}`),
    })
    const sent: string[] = []
    vi.stubGlobal('fetch', async (request: Request) => {
      if (!request.url.startsWith('https://hooks.example.com/')) {
        return new Response(null, { status: 200 })
      }
      sent.push(request.url)
      if (sent.length === 1) return new Response(null, { status: 503 })
      if (sent.length === 2) {
        await worker.worker.queue(
          { queue: 'hollware-events', messages: [message('copy')] },
          worker.env,
          worker.ctx,
        )
        return new Response(null, { status: 200 })
      }
      return new Response(null, { status: request.url.endsWith('/other') ? 503 : 200 })
    })

    await worker.worker.queue(
      { queue: 'hollware-events', messages: [message('first')] },
      worker.env,
      worker.ctx,
    )
    vi.unstubAllGlobals()
    const state = await routed(env.DB, site)
      .prepare('SELECT state FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('state')

    expect({ sent, verdicts, state }).toEqual({
      sent: [
        'https://hooks.example.com/in',
        'https://hooks.example.com/other',
        'https://hooks.example.com/in',
        'https://hooks.example.com/other',
      ],
      verdicts: ['retry copy', 'ack first'],
      state: 'delivered',
    })
  })

  it('lists no failure of a webhook removed before its event was delivered to the others', async () => {
    const worker = boot()
    Reflect.set(worker.env, 'HOOK', 'whsec_hook')
    await worker.ready()
    const { id, site, db } = await failedOnce('queue-removed-failure')
    await env.DB.prepare(
      "UPDATE sites SET definition = json_set(definition, '$.events.webhooks', json(?2)) WHERE id = ?1",
    )
      .bind(
        site,
        JSON.stringify([{ name: 'other', url: 'https://hooks.example.com/other', secret: 'HOOK' }]),
      )
      .run()
    await worker.worker.queue({ queue: 'hollware-events', messages: [] }, worker.env, worker.ctx)

    const outcome = await consumed(worker, [{ site, id, generation: 0 }], {}, async () => {})
    const state = await routed(env.DB, site)
      .prepare('SELECT state FROM outbox WHERE id = ?1')
      .bind(id)
      .first<string>('state')

    expect({ verdicts: outcome.verdicts, state }).toEqual({
      verdicts: [`ack ${id}`],
      state: 'delivered',
    })
    expect(await failedDeliveries(db, site, 10)).toEqual([])
    expect(await sendAgain(db, site, id, NOW)).toBeUndefined()
  })

  it('acks a message of a site the deployment does not serve, and throws nothing', async () => {
    const worker = boot()
    const verdicts: string[] = []

    await worker.worker.queue(
      {
        messages: [
          {
            body: { site: 'a-site-nobody-serves', id: 'evt_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
            ack: () => verdicts.push('ack'),
            retry: () => verdicts.push('retry'),
          },
        ],
      },
      worker.env,
      worker.ctx,
    )

    expect(verdicts).toEqual(['ack'])
  })
})
