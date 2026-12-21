import { defineCollection, defineConfig, resolveConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { AuditLog } from '../../src/audit/log.ts'
import { runDueActivations } from '../../src/schedule/run.ts'
import { mayActivate } from '../../src/schedule/standing.ts'
import type { ContentStore } from '../../src/ports.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const AT = '2026-10-13T11:00:00.000Z'
const FAR = '2099-01-01T00:00:00.000Z'
const LATER = '2026-10-13T12:00:00.000Z'
const AFTER = '2026-10-13T11:00:01.000Z'

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

async function rows<Row>(site: string, query: string): Promise<Row[]> {
  const { results } = await routed(env.DB, site).prepare(query).bind(site).all<Row>()
  return results
}

const jobsOf = (site: string) =>
  rows<{ state: string; run_at: string; failure: string | null; done: number }>(
    site,
    'SELECT state, run_at, failure, release_id IS NOT NULL AS done FROM activation_jobs WHERE site_id = ?1 ORDER BY created_at, run_at',
  )

const releasesOf = async (site: string) =>
  (await rows<{ kind: string }>(site, 'SELECT kind FROM releases WHERE site_id = ?1 ORDER BY seq'))
    .map((release) => release.kind)
    .join(',')

async function scheduled(label: string, wrap?: (store: ContentStore) => ContentStore) {
  const world = await newHelp(label, wrap)
  await world.page('pagos')
  await world.page('envios')
  await world.publishAll('pagos', 'envios')
  const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
  const edit = async (slug: string, body: string) => {
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug,
      changeset: id,
    })
    const saved = await world.writer.updateDraft({
      id: inIt.entry?.id ?? '',
      version: inIt.entry?.version ?? 0,
      markdown: page(slug, body),
      changeset: id,
    })
    if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
  }
  await edit('pagos', 'Con tarjeta.')
  const review = (await world.writer.requestReview({ changeset: id })).changesetReview?.id ?? ''
  const decided = await world.approver.approveReview({ id: review, seen: await world.seen(id) })
  if (decided.outcome !== 'approved') throw new Error(`not approved: ${JSON.stringify(decided)}`)
  const generation = (await world.writer.getChangeset({ id })).changeset?.generation ?? -1
  const site = world.tenant.key
  const audited: { action: string; outcome: string; errorCode: string | null }[] = []
  const audit = (): AuditLog => ({
    statement: () => Promise.reject(new Error('not used')),
    write: async (_, line) => {
      audited.push({
        action: line.action,
        outcome: line.outcome,
        errorCode: line.errorCode ?? null,
      })
    },
  })
  const cron = (site = world.tenant.site, held: readonly boolean[] = []) => {
    const left = [...held]
    return runDueActivations({
      key: site.key,
      site: async () => ((left.shift() ?? true) ? site : null),
      store: world.context().store,
      clock: world.time.clock,
      mayActivate: (userId, askedAt) => mayActivate(env.DB, world.tenant.key, userId, askedAt),
      log: () => undefined,
      audit,
    })
  }
  const live = async () =>
    (await agent(world.reader).getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })).entry
      ?.markdown ?? ''
  return { world, id, site, generation, edit, cron, live, audited }
}

function stricter(key: string) {
  const site = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          locales: ['es', 'en'],
          defaultLocale: 'es',
          collections: {
            help: defineCollection({
              schema: z.looseObject({ title: z.string().min(1), summary: z.string() }),
              routes: { es: '/ayuda/:slug/', en: '/en/help/:slug/' },
              nesting: { maxDepth: 3 },
            }),
          },
        },
      },
    }),
  ).sites.get(key)
  if (site === undefined) throw new Error('no site')
  return site
}

describe('a scheduled activation of a ChangeSet', () => {
  it('waits for its time, keeping what the person approved, and writes nothing to the site until then', async () => {
    const { world, id, site, generation, cron, live } = await scheduled('schedule-waits')

    const answer = await world.approver.activateChangeset({ id, generation, publishAt: FAR })
    const read = await world.writer.getChangeset({ id })
    const early = await cron()
    const [kept] = await rows<{ write: string }>(
      site,
      'SELECT write FROM activation_jobs WHERE site_id = ?1',
    )

    expect([answer.outcome, answer.job?.runAt, answer.job?.id === read.scheduled?.id]).toEqual([
      'scheduled',
      FAR,
      true,
    ])
    expect([read.changeset?.status, read.scheduled?.runAt, early]).toEqual(['open', FAR, 0])
    expect(await jobsOf(site)).toEqual([
      { state: 'scheduled', run_at: FAR, failure: null, done: 0 },
    ])
    expect(JSON.parse(kept?.write ?? '{}')).toEqual({
      generation,
      hash: read.hash,
      review: read.approval?.review,
      baseSeq: read.base?.activationSeq,
    })
    expect([await releasesOf(site), await live()]).toEqual([
      '',
      expect.not.stringContaining('tarjeta'),
    ])
  })

  it('is put live by the cron once its time comes, once, in the name of who scheduled it', async () => {
    const { world, id, site, generation, cron, live, audited } = await scheduled('schedule-cron')
    const asked = await world.operator.activateChangeset({ id, generation, publishAt: AT })
    world.time.set(AFTER)

    const ran = await cron()
    const again = await cron()
    const pointers = await rows<{ kind: string; operation_id: string | null }>(
      site,
      `SELECT 'release' AS kind, operation_id FROM releases WHERE site_id = ?1
        UNION ALL SELECT 'publication', operation_id FROM publications WHERE site_id = ?1
          AND created_at = (SELECT max(created_at) FROM publications WHERE site_id = ?1)
        UNION ALL SELECT 'site', operation_id FROM sites WHERE id = ?1`,
    )

    expect([ran, again]).toEqual([1, 0])
    expect((await world.writer.getChangeset({ id })).changeset?.status).toBe('activated')
    expect(await jobsOf(site)).toEqual([{ state: 'done', run_at: AT, failure: null, done: 1 }])
    expect([await releasesOf(site), await live()]).toEqual([
      'genesis,changeset',
      expect.stringContaining('Con tarjeta.'),
    ])
    expect(audited).toEqual([{ action: 'schedule.activate', outcome: 'ok', errorCode: null }])
    expect([asked.outcome, asked.receipt?.replayed]).toEqual(['scheduled', false])
    expect(pointers).toEqual([
      { kind: 'release', operation_id: asked.receipt?.id },
      { kind: 'release', operation_id: asked.receipt?.id },
      { kind: 'publication', operation_id: asked.receipt?.id },
      { kind: 'site', operation_id: null },
    ])
  })

  it('goes behind what is due after it when the store fails, and is put live on a later run', async () => {
    let away = true
    const { world, id, site, generation, cron } = await scheduled('schedule-behind', (store) => ({
      ...store,
      activateChangeset: async (key, write) => {
        if (away) throw new Error('the store of the site is away')
        return store.activateChangeset(key, write)
      },
    }))
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    world.time.set(AFTER)
    const failed = await cron()
    const other = (await world.writer.createChangeset({ title: 'Other' })).changeset.id
    await world.plain.scheduleActivation(site, {
      id: 'ajb_01M9PRVZEPNMS2XMNAQMBC5N60',
      runAt: '2026-10-13T11:00:30.000Z',
      changeset: other,
      actor: { kind: 'user', userId: world.tenant.userId, tokenId: null, meta: null },
      intention: { generation: 1, hash: 'h', review: 'r', baseSeq: 0 },
    })
    const due = await world.plain.dueActivations(site, LATER)
    away = false
    await world.plain.cancelActivation(site, other, 1)

    expect(due.map((one) => one.changeset)).toEqual([other, id])
    expect([failed, await cron()]).toEqual([0, 1])
  })

  it('is put live on a later run when a draft it replaces is written while it runs', async () => {
    let meanwhile: (() => Promise<unknown>) | null = null
    const { world, id, site, generation, cron } = await scheduled(
      'schedule-redrafted',
      (store) => ({
        ...store,
        activateChangeset: async (key, write) => {
          const first = meanwhile
          meanwhile = null
          await first?.()
          return store.activateChangeset(key, write)
        },
      }),
    )
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const draft = await world.current('pagos')
    meanwhile = () =>
      world.writer.updateDraft({
        id: draft.id,
        version: draft.version,
        markdown: page('pagos', 'Con efectivo.'),
      })
    world.time.set(AFTER)

    const first = await cron()
    const waiting = (await jobsOf(site)).map(({ state }) => state)
    const second = await cron()

    expect([first, waiting, second]).toEqual([0, ['scheduled'], 1])
    expect(await releasesOf(site)).toBe('genesis,changeset')
  })

  it('activates once when two crons run together', async () => {
    const { world, id, site, generation, cron, audited } = await scheduled('schedule-both')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    world.time.set(AFTER)

    const [first, second] = await Promise.all([cron(), cron()])

    expect(first + second).toBe(1)
    expect(audited).toEqual([{ action: 'schedule.activate', outcome: 'ok', errorCode: null }])
    expect(await jobsOf(site)).toEqual([{ state: 'done', run_at: AT, failure: null, done: 1 }])
    expect(await releasesOf(site)).toBe('genesis,changeset')
  })

  it.for([[false], [true, false]])(
    'waits for a later run when the site is in the trash at its time, held %j',
    async (held) => {
      const { world, id, site, generation, cron } = await scheduled(`trashed-${held.length}`)
      await world.approver.activateChangeset({ id, generation, publishAt: LATER })
      await routed(env.DB, site)
        .prepare('UPDATE sites SET deleted_at = ?2 WHERE id = ?1')
        .bind(site, AT)
        .run()
      world.time.set(LATER)

      const first = await cron(undefined, held)
      const jobs = await jobsOf(site)
      const now = await world.approver.activateChangeset({ id, generation })
      const releases = await releasesOf(site)
      await routed(env.DB, site)
        .prepare('UPDATE sites SET deleted_at = NULL WHERE id = ?1')
        .bind(site)
        .run()

      expect([first, jobs[0]?.state, now.outcome, releases]).toEqual([
        0,
        'scheduled',
        'conflict',
        '',
      ])
      expect([await cron(), await releasesOf(site)]).toEqual([1, 'genesis,changeset'])
    },
  )

  it('is blocked at its time by a contract that fails then, as an activation now is', async () => {
    const { world, id, site, generation, cron, audited } = await scheduled('schedule-blocked')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    world.time.set(AFTER)

    const ran = await cron(stricter(site))

    expect(ran).toBe(0)
    expect(await jobsOf(site)).toEqual([
      { state: 'failed', run_at: AT, failure: 'blocked', done: 0 },
    ])
    expect(await releasesOf(site)).toBe('')
    expect(audited).toEqual([
      { action: 'schedule.activate', outcome: 'failed', errorCode: 'blocked' },
    ])
  })

  it('fails, writing nothing, when what the site publishes moved before its time', async () => {
    const { world, id, site, generation, cron, live, audited } = await scheduled('schedule-moved')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const envios = await world.current('envios')
    await world.writer.updateDraft({
      id: envios.id,
      version: envios.version,
      markdown: page('envios', 'Gratis.'),
    })
    await world.publishAll('envios')
    world.time.set(AFTER)

    const ran = await cron()

    expect(ran).toBe(0)
    expect(await jobsOf(site)).toEqual([
      { state: 'failed', run_at: AT, failure: 'production_moved', done: 0 },
    ])
    expect([
      (await world.writer.getChangeset({ id })).changeset?.status,
      await releasesOf(site),
      await live(),
    ]).toEqual(['open', '', expect.not.stringContaining('tarjeta')])
    expect(audited).toEqual([
      { action: 'schedule.activate', outcome: 'failed', errorCode: 'production_moved' },
    ])
  })

  it('fails when what the site publishes moved, though a person approved the ChangeSet again since', async () => {
    const { world, id, site, generation, cron } = await scheduled('schedule-approved-again')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const envios = await world.current('envios')
    await world.writer.updateDraft({
      id: envios.id,
      version: envios.version,
      markdown: page('envios', 'Gratis.'),
    })
    await world.publishAll('envios')
    const review = (await world.writer.requestReview({ changeset: id })).changesetReview?.id ?? ''
    const again = await world.approver.approveReview({ id: review, seen: await world.seen(id) })
    world.time.set(AFTER)

    const ran = await cron()

    expect([again.outcome, ran]).toEqual(['approved', 0])
    expect(await jobsOf(site)).toEqual([
      { state: 'failed', run_at: AT, failure: 'production_moved', done: 0 },
    ])
  })

  it('fails when the ChangeSet changed before its time', async () => {
    const { world, id, site, generation, edit, cron } = await scheduled('schedule-changed')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    await edit('envios', 'Gratis.')
    world.time.set(AFTER)

    await cron()

    expect(await jobsOf(site)).toEqual([
      { state: 'failed', run_at: AT, failure: 'changed', done: 0 },
    ])
    expect(await releasesOf(site)).toBe('')
  })

  it('is cancelled when its ChangeSet is abandoned', async () => {
    const { world, id, site, generation } = await scheduled('schedule-abandoned')
    await world.approver.activateChangeset({ id, generation, publishAt: FAR })

    await world.writer.abandonChangeset({ id })

    expect(await jobsOf(site)).toEqual([
      { state: 'cancelled', run_at: FAR, failure: null, done: 0 },
    ])
    expect((await world.writer.getChangeset({ id })).scheduled).toBeNull()
  })

  it.each([
    ['fails', 1, { state: 'failed', failure: 'forbidden' }],
    ['runs', 0, { state: 'done', failure: null }],
  ])('%s when who asked it proved their address %i ms after', async (_, after, expected) => {
    const { world, id, site, generation, cron } = await scheduled(`schedule-proved-${after}`)
    const asked = world.time.clock.now().getTime()
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const [job] = await rows<{ actor_user_id: string }>(
      site,
      'SELECT actor_user_id FROM activation_jobs WHERE site_id = ?1',
    )
    await env.DB.prepare(
      'UPDATE users SET sign_ins_since = CASE id WHEN ?2 THEN ?3 ELSE ?4 END WHERE id IN (SELECT user_id FROM members WHERE site_id = ?1)',
    )
      .bind(
        site,
        job?.actor_user_id ?? '',
        new Date(asked + after).toISOString(),
        new Date(asked + 1 - after).toISOString(),
      )
      .run()
    world.time.set(AFTER)

    await cron()

    expect(await jobsOf(site)).toMatchObject([expected])
  })

  it.each([
    ['fails', 1, { state: 'failed', failure: 'forbidden' }],
    ['runs', 0, { state: 'done', failure: null }],
  ])('%s when who asked it signed out everywhere %i ms after', async (_, after, expected) => {
    const { world, id, site, generation, cron } = await scheduled(`schedule-signed-out-${after}`)
    const asked = world.time.clock.now().getTime()
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const [job] = await rows<{ actor_user_id: string }>(
      site,
      'SELECT actor_user_id FROM activation_jobs WHERE site_id = ?1',
    )
    await env.DB.prepare(
      'UPDATE users SET admin_sign_ins_since = CASE id WHEN ?2 THEN ?3 ELSE ?4 END WHERE id IN (SELECT user_id FROM members WHERE site_id = ?1)',
    )
      .bind(
        site,
        job?.actor_user_id ?? '',
        new Date(asked + after).toISOString(),
        new Date(asked + 1 - after).toISOString(),
      )
      .run()
    world.time.set(AFTER)

    await cron()

    expect(await jobsOf(site)).toMatchObject([expected])
  })

  it('fails when who asked it proved their address while the run was at the job before', async () => {
    let prove = async () => {}
    const { world, id, site, generation, cron } = await scheduled(
      'schedule-proved-meanwhile',
      (store) => ({
        ...store,
        dueActivations: async (...given) => {
          const due = await store.dueActivations(...given)
          return due.flatMap((job) => [
            { ...job, id: 'another', actor: { ...job.actor, userId: 'usr_gone' } },
            job,
          ])
        },
        failActivation: async (...given) => {
          await prove()
          return store.failActivation(...given)
        },
      }),
    )
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    prove = async () => {
      await env.DB.prepare(
        'UPDATE users SET sign_ins_since = ?2 WHERE id IN (SELECT user_id FROM members WHERE site_id = ?1)',
      )
        .bind(site, AT)
        .run()
    }
    world.time.set(AFTER)

    await cron()

    expect(await jobsOf(site)).toMatchObject([{ state: 'failed', failure: 'forbidden' }])
  })

  it('fails as forbidden when who scheduled it may no longer activate on the site', async () => {
    const { world, id, site, generation, cron, audited } = await scheduled('schedule-forbidden')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const job = (await world.writer.getChangeset({ id })).scheduled?.id ?? ''
    const [owner] = await rows<{ actor_user_id: string }>(
      site,
      `SELECT actor_user_id FROM activation_jobs WHERE site_id = ?1 AND id = '${job}'`,
    )
    await env.DB.prepare("UPDATE members SET role = 'author' WHERE site_id = ?1 AND user_id = ?2")
      .bind(site, owner?.actor_user_id ?? '')
      .run()
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, role, created_at, updated_at) VALUES ('usr_' || ?1, 'Other', 'editor', ?2, ?2)",
      ).bind(site, AT),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES ('mbr_' || ?1, ?1, 'usr_' || ?1, 'owner', ?2, ?2)",
      ).bind(site, AT),
    ])
    world.time.set(AFTER)

    await cron()

    expect(await jobsOf(site)).toEqual([
      { state: 'failed', run_at: AT, failure: 'forbidden', done: 0 },
    ])
    expect([
      (await world.writer.getChangeset({ id })).changeset?.status,
      await releasesOf(site),
    ]).toEqual(['open', ''])
    expect(audited).toEqual([
      { action: 'schedule.activate', outcome: 'failed', errorCode: 'forbidden' },
    ])
  })

  it('writes nothing for a job cancelled after the run planned it', async () => {
    let cancel = async () => {}
    const { world, id, site, generation, cron, live } = await scheduled(
      'schedule-picked',
      (store) => ({
        ...store,
        activateChangeset: async (key, write) => {
          await cancel()
          return store.activateChangeset(key, write)
        },
      }),
    )
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    cancel = async () => {
      await world.plain.cancelActivation(site, id, generation)
    }
    world.time.set(AFTER)

    const ran = await cron()

    expect(ran).toBe(0)
    expect(await jobsOf(site)).toEqual([{ state: 'cancelled', run_at: AT, failure: null, done: 0 }])
    expect([
      (await world.writer.getChangeset({ id })).changeset?.status,
      await releasesOf(site),
      await live(),
    ]).toEqual(['open', '', expect.not.stringContaining('tarjeta')])
  })

  it('moves to the time it is scheduled again, and null cancels the one of the generation it names', async () => {
    const { world, id, site, generation, cron } = await scheduled('schedule-cancel')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const moved = await world.approver.activateChangeset({ id, generation, publishAt: LATER })

    const stale = await world.approver.activateChangeset({
      id,
      generation: generation - 1,
      publishAt: null,
    })
    const cancelled = await world.approver.activateChangeset({ id, generation, publishAt: null })
    const none = await world.approver.activateChangeset({ id, generation, publishAt: null })
    world.time.set(LATER)
    const ran = await cron()

    expect([stale.job, cancelled.outcome, cancelled.job, none.job]).toEqual([
      null,
      'cancelled',
      { id: moved.job?.id, runAt: LATER },
      null,
    ])
    expect(await jobsOf(site)).toEqual([
      { state: 'cancelled', run_at: AT, failure: null, done: 0 },
      { state: 'cancelled', run_at: LATER, failure: null, done: 0 },
    ])
    expect([ran, (await world.writer.getChangeset({ id })).scheduled]).toEqual([0, null])
  })

  it('activates now with a time that has passed', async () => {
    const { world, id, site, generation } = await scheduled('schedule-past')
    world.time.set(AFTER)

    const answer = await world.approver.activateChangeset({ id, generation, publishAt: AT })

    expect(answer.outcome).toBe('activated')
    expect(await jobsOf(site)).toEqual([])
  })

  it('is scheduled only by a person of the admin', async () => {
    const { world, id, site, generation } = await scheduled('schedule-passkey')

    await expect(
      world.writer.activateChangeset({ id, generation, publishAt: AT }),
    ).rejects.toMatchObject({ code: 'insufficient_scope' })
    await expect(
      world.writer.activateChangeset({ id, generation, publishAt: null }),
    ).rejects.toMatchObject({ code: 'insufficient_scope' })
    expect(await jobsOf(site)).toEqual([])
  })
})
