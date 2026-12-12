import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { AuditLog } from '../../src/audit/log.ts'
import { runDueActivations } from '../../src/schedule/run.ts'
import { activatorsOf } from '../../src/schedule/standing.ts'
import { SiteStore } from '../../src/site/object.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const ON_SITE = env.STORE_BACKEND === 'site'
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

const alarmOf = (site: string) =>
  runInDurableObject(env.SITES.get(env.SITES.idFromName(site)), (_: SiteStore, state) =>
    state.storage.getAlarm(),
  )

const alarmAudit = async (changeset: string) =>
  (
    await env.DB.prepare(
      'SELECT action, outcome, error_code AS errorCode FROM audit_log WHERE target_id = ?1',
    )
      .bind(changeset)
      .all<{ action: string; outcome: string; errorCode: string | null }>()
  ).results

const restarted = (site: string) =>
  runInDurableObject(env.SITES.get(env.SITES.idFromName(site)), (_: SiteStore, state) =>
    new SiteStore(state, env).alarm(),
  )

async function scheduled(label: string) {
  const world = await newHelp(label)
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
  const decided = await world.approver.approveReview({ id: review })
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
  const cron = () =>
    runDueActivations({
      site: world.tenant.site,
      store: world.plain,
      clock: world.time.clock,
      activators: () => activatorsOf(env.DB, world.tenant.key),
      log: () => undefined,
      audit,
    })
  const live = async () =>
    (await agent(world.reader).getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })).entry
      ?.markdown ?? ''
  return { world, id, site, generation, edit, cron, live, audited }
}

describe('a scheduled activation of a ChangeSet', () => {
  it('waits for its time, planned and checked, and writes nothing to the site until then', async () => {
    const { world, id, site, generation, cron, live } = await scheduled('schedule-waits')

    const answer = await world.approver.activateChangeset({ id, generation, publishAt: FAR })
    const read = await world.writer.getChangeset({ id })
    const armed = await alarmOf(site)
    const early = await cron()

    expect([answer.outcome, answer.job?.runAt, answer.job?.id === read.scheduled?.id]).toEqual([
      'scheduled',
      FAR,
      true,
    ])
    expect([read.changeset?.status, read.scheduled?.runAt, early]).toEqual(['open', FAR, 0])
    expect(await jobsOf(site)).toEqual([
      { state: 'scheduled', run_at: FAR, failure: null, done: 0 },
    ])
    expect([await releasesOf(site), await live()]).toEqual([
      '',
      expect.not.stringContaining('tarjeta'),
    ])
    expect(armed).toBe(ON_SITE ? Date.parse(FAR) : null)
  })

  it('is put live by the cron once its time comes, even with no alarm, in the name of who scheduled it', async () => {
    const { world, id, site, generation, cron, live, audited } = await scheduled('schedule-cron')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    if (ON_SITE) {
      await runInDurableObject(env.SITES.get(env.SITES.idFromName(site)), (_: SiteStore, state) =>
        state.storage.deleteAlarm(),
      )
    }
    world.time.set(AFTER)

    const ran = await cron()
    const again = await cron()

    expect([ran, again]).toEqual([1, 0])
    expect((await world.writer.getChangeset({ id })).changeset?.status).toBe('activated')
    expect(await jobsOf(site)).toEqual([{ state: 'done', run_at: AT, failure: null, done: 1 }])
    expect([await releasesOf(site), await live()]).toEqual([
      'genesis,changeset',
      expect.stringContaining('Con tarjeta.'),
    ])
    expect(audited).toEqual([{ action: 'schedule.activate', outcome: 'ok', errorCode: null }])
  })

  it('is put live by the alarm of a site in its SiteStore, after a restart, and by the cron in D1', async () => {
    const { world, id, site, generation, cron } = await scheduled('schedule-alarm')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    world.time.set(AFTER)

    await restarted(site)
    const ran = await cron()

    expect(ran).toBe(ON_SITE ? 0 : 1)
    expect(await alarmAudit(id)).toEqual(
      ON_SITE ? [{ action: 'schedule.activate', outcome: 'ok', errorCode: null }] : [],
    )
    expect((await world.writer.getChangeset({ id })).changeset?.status).toBe('activated')
    expect(await jobsOf(site)).toEqual([{ state: 'done', run_at: AT, failure: null, done: 1 }])
    expect(await releasesOf(site)).toBe('genesis,changeset')
    expect(await alarmOf(site)).toBeNull()
  })

  it('activates once when alarms and crons run together', async () => {
    const { world, id, site, generation, cron } = await scheduled('schedule-both')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    world.time.set(AFTER)

    const [, first, , second] = await Promise.all([
      restarted(site),
      cron(),
      restarted(site),
      cron(),
    ])

    const reported = (first ?? 0) + (second ?? 0)
    expect(ON_SITE ? reported <= 1 : reported === 1).toBe(true)

    expect(await jobsOf(site)).toEqual([{ state: 'done', run_at: AT, failure: null, done: 1 }])
    expect(await releasesOf(site)).toBe('genesis,changeset')
    expect(
      await rows<{ n: number }>(
        site,
        'SELECT count(*) AS n FROM activation_receipts WHERE site_id = ?1',
      ),
    ).toEqual([{ n: 1 }])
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

  it('is cancelled, with its alarm, when its ChangeSet is abandoned', async () => {
    const { world, id, site, generation } = await scheduled('schedule-abandoned')
    await world.approver.activateChangeset({ id, generation, publishAt: FAR })

    await world.writer.abandonChangeset({ id })

    expect(await jobsOf(site)).toEqual([
      { state: 'cancelled', run_at: FAR, failure: null, done: 0 },
    ])
    expect([(await world.writer.getChangeset({ id })).scheduled, await alarmOf(site)]).toEqual([
      null,
      null,
    ])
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
    world.time.set(AFTER)

    await restarted(site)
    await cron()

    expect(await jobsOf(site)).toEqual([
      { state: 'failed', run_at: AT, failure: 'forbidden', done: 0 },
    ])
    expect([
      (await world.writer.getChangeset({ id })).changeset?.status,
      await releasesOf(site),
    ]).toEqual(['open', ''])
    expect([...audited, ...(await alarmAudit(id))]).toEqual([
      { action: 'schedule.activate', outcome: 'failed', errorCode: 'forbidden' },
    ])
  })

  it('writes nothing for a job cancelled after the run picked it', async () => {
    const { world, id, site, generation, live } = await scheduled('schedule-picked')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const [job] = await rows<{ id: string; write: string; actor_user_id: string }>(
      site,
      'SELECT id, write, actor_user_id FROM activation_jobs WHERE site_id = ?1',
    )
    await world.approver.activateChangeset({ id, generation, publishAt: null })

    const answer = await world.plain.activateChangeset(site, {
      ...JSON.parse(job?.write ?? '{}'),
      actor: { kind: 'user', userId: job?.actor_user_id ?? null, tokenId: null, meta: null },
      job: job?.id,
    })

    expect(answer.outcome).toBe('conflict')
    expect([
      (await world.writer.getChangeset({ id })).changeset?.status,
      await releasesOf(site),
      await live(),
    ]).toEqual(['open', '', expect.not.stringContaining('tarjeta')])
  })

  it('marks its job done in the write that puts it live', async () => {
    const { world, id, site, generation } = await scheduled('schedule-atomic')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const [job] = await rows<{ id: string; write: string; actor_user_id: string }>(
      site,
      'SELECT id, write, actor_user_id FROM activation_jobs WHERE site_id = ?1',
    )

    const answer = await world.plain.activateChangeset(site, {
      ...JSON.parse(job?.write ?? '{}'),
      actor: { kind: 'user', userId: job?.actor_user_id ?? null, tokenId: null, meta: null },
      job: job?.id,
    })

    expect(answer.outcome).toBe('activated')
    expect(await jobsOf(site)).toEqual([{ state: 'done', run_at: AT, failure: null, done: 1 }])
  })

  it('moves to the time it is scheduled again, and null cancels it with its alarm', async () => {
    const { world, id, site, generation, cron } = await scheduled('schedule-cancel')
    await world.approver.activateChangeset({ id, generation, publishAt: AT })
    const moved = await world.approver.activateChangeset({ id, generation, publishAt: LATER })

    const cancelled = await world.approver.activateChangeset({ id, generation, publishAt: null })
    const none = await world.approver.activateChangeset({ id, generation, publishAt: null })
    world.time.set(LATER)
    const ran = await cron()

    expect([cancelled.outcome, cancelled.job, none.job]).toEqual([
      'cancelled',
      { id: moved.job?.id, runAt: LATER },
      null,
    ])
    expect(await jobsOf(site)).toEqual([
      { state: 'cancelled', run_at: AT, failure: null, done: 0 },
      { state: 'cancelled', run_at: LATER, failure: null, done: 0 },
    ])
    expect([ran, (await world.writer.getChangeset({ id })).scheduled]).toEqual([0, null])
    if (ON_SITE) expect(await alarmOf(site)).toBeNull()
  })

  it('activates now with a time that has passed', async () => {
    const { world, id, site, generation } = await scheduled('schedule-past')
    world.time.set(AFTER)

    const answer = await world.approver.activateChangeset({ id, generation, publishAt: AT })

    expect(answer.outcome).toBe('activated')
    expect(await jobsOf(site)).toEqual([])
  })

  it('is scheduled only by a person signed in with a passkey', async () => {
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
