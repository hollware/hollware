import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  agentWith,
  createPlaygroundHarness,
  inSiteStore,
  seedToken,
  SITE_KEY,
} from '../v0.1/support/harness.ts'
import {
  cron,
  eventually,
  expectOutcome,
  field,
  isRecord,
  openSite,
  type Site,
} from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site

const BREAKS = `CREATE TRIGGER copy_breaks BEFORE INSERT ON entries
  WHEN NEW.collection LIKE 'help@%' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`

beforeAll(async () => {
  site = await openSite(server)
  expectOutcome(
    await site.agent.call('enable_content_versions', { collection: 'help', key: '1.x' }),
    'updated',
  )
  await inSiteStore(server, SITE_KEY, [{ query: BREAKS, params: [] }])
})

afterAll(async () => {
  await server.close()
})

async function copying(key: string): Promise<string> {
  const started = expectOutcome(
    await site.agent.call('create_content_version', {
      collection: 'help',
      key,
      from: '1.x',
      mode: 'published',
    }),
    'preparing',
  )
  return String(field(started.output, 'receipt', 'id'))
}

async function operation(id: string): Promise<unknown> {
  return field((await site.agent.call('get_operation', { id })).output, 'operation')
}

async function versionState(key: string): Promise<unknown> {
  const structure = await site.agent.call('get_structure', {})
  const versions = field(structure.output, 'definition', 'contentVersions', 'help', 'versions')
  if (!isRecord(versions)) return undefined
  return Object.values(versions).find((version) => field(version, 'key') === key)
}

async function refusalOf(call: () => Promise<unknown>): Promise<unknown> {
  try {
    return field(await call(), 'outcome')
  } catch (error) {
    return Reflect.get(Object(error), 'code')
  }
}

async function retryNow(): Promise<void> {
  await inSiteStore(server, SITE_KEY, [
    {
      query: `UPDATE jobs SET next_run_at = NULL, updated_at = '2000-01-01T00:00:00.000Z'
        WHERE state = 'running'`,
      params: [],
    },
  ])
  await cron(server)
}

describe('AC-2.2-40: a copy whose step keeps throwing is retried with backoff, then fails with its receipt', () => {
  it('waits 5 s after the first throw, fails at the fifth, and deletes the version it prepared', async () => {
    const id = await copying('7.x')
    const first = await eventually(
      () => operation(id),
      (read) => field(read, 'progress', 'retries') === 1,
    )
    const [waiting] = await inSiteStore(server, SITE_KEY, [
      {
        query: `SELECT (julianday(next_run_at) - julianday(updated_at)) * 86400 AS seconds
          FROM jobs WHERE operation_id = ?1`,
        params: [id],
      },
    ])
    for (let retries = 2; retries <= 5; retries += 1) {
      await retryNow()
      await eventually(
        () => operation(id),
        (read) =>
          field(read, 'progress', 'retries') === retries ||
          field(read, 'progress', 'job') === 'failed',
      )
    }
    await retryNow()
    const ended = await eventually(
      () => operation(id),
      (read) => field(read, 'state') === 'failed',
    )
    const read = await refusalOf(async () =>
      (await site.rpc()).getEntry(SITE_KEY, 'help', 'cuenta', 'es', { contentVersion: '7.x' }),
    )

    expect(field(first, 'progress')).toMatchObject({ job: 'running', retries: 1, done: 0 })
    expect(Math.round(Number(field(waiting?.[0], 'seconds')))).toBe(5)
    expect(ended).toMatchObject({
      state: 'failed',
      outcome: 'internal',
      answer: { code: 'internal' },
      progress: { job: 'failed', retries: 5, done: 0 },
    })
    expect(field(await versionState('7.x'), 'state')).toBe('deleted')
    expect(read).toBe('unknown_content_version')
  })
})

describe('AC-2.2-41: a copy is cancelled by who ran it, or by an owner in the admin, and by no other token', () => {
  it('refuses another token, and the owner’s cancellation deletes the version at the next step', async () => {
    const id = await copying('8.x')
    await eventually(
      () => operation(id),
      (read) => field(read, 'progress', 'retries') === 1,
    )
    const writer = agentWith(
      server,
      await seedToken(server, { scopes: ['content:read', 'schema:admin'] }),
    )

    const stranger = await writer.call('cancel_operation', { id })
    const owner = await site.person.call('cancel_operation', { id })
    const ended = await eventually(
      () => operation(id),
      (read) => field(read, 'state') === 'failed',
    )
    const again = await site.agent.call('cancel_operation', { id })

    expect(field(stranger.output, 'code')).toBe('insufficient_scope')
    expect([owner.status, field(owner, 'outcome')]).toEqual([200, 'cancelling'])
    expect(ended).toMatchObject({
      state: 'failed',
      outcome: 'conflict',
      progress: { job: 'cancelled' },
    })
    expect(field(await versionState('8.x'), 'state')).toBe('deleted')
    expect(again.output).toMatchObject({ outcome: 'finished', state: 'failed' })
  })

  it('answers cancelling to the agent that ran it, and the copy never becomes ready', async () => {
    const id = await copying('9.x')

    const cancelled = await site.agent.call('cancel_operation', { id })
    const ended = await eventually(
      () => operation(id),
      (read) => field(read, 'state') !== 'running',
    )

    expect(cancelled.output).toMatchObject({ outcome: 'cancelling', state: 'running' })
    expect(ended).toMatchObject({ state: 'failed', progress: { job: 'cancelled' } })
    expect(field(await versionState('9.x'), 'state')).toBe('deleted')
  })
})
