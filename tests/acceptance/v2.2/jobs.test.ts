import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  agentWith,
  createPlaygroundHarness,
  HOLLWARE_URL,
  inSiteStore,
  seedOwnerToken,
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

const TASKS = { extensions: { 'io.modelcontextprotocol/tasks': {} } }

interface Answered {
  readonly status: number
  readonly message: Record<string, unknown>
}

async function raw(
  token: string,
  method: string,
  name: string,
  params: Record<string, unknown>,
  capabilities: object = TASKS,
): Promise<Answered> {
  const response = await server.fetch(`${HOLLWARE_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      'mcp-name': name,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'tasks-client', version: '0.0.0' },
          'io.modelcontextprotocol/clientCapabilities': capabilities,
        },
      },
    }),
  })
  const message: unknown = await response.json()
  return { status: response.status, message: isRecord(message) ? message : {} }
}

const taskOf = (token: string, taskId: string, capabilities: object = TASKS) =>
  raw(token, 'tasks/get', taskId, { taskId }, capabilities)

describe('AC-2.2-42: a client that declares tasks follows a copy as a task, and one that does not reads its receipt', () => {
  it('answers a task that shows its retries, refuses another token, and is cancelled with tasks/cancel', async () => {
    const token = await seedOwnerToken(server)
    const started = await raw(token, 'tools/call', 'create_content_version', {
      name: 'create_content_version',
      arguments: { collection: 'help', key: '10.x', from: '1.x', mode: 'published' },
    })
    const taskId = String(field(started.message, 'result', 'taskId'))
    const retrying = await eventually(
      () => taskOf(token, taskId),
      (read) => String(field(read.message, 'result', 'statusMessage')).startsWith('Retrying'),
    )
    const stranger = await taskOf(
      await seedToken(server, { scopes: ['content:read', 'schema:admin'] }),
      taskId,
    )
    const undeclared = await taskOf(token, taskId, {})

    const cancelled = await raw(token, 'tasks/cancel', taskId, { taskId })
    const ended = await eventually(
      () => taskOf(token, taskId),
      (read) => field(read.message, 'result', 'status') !== 'working',
    )

    expect(taskId).toMatch(/^opn_/)
    expect(field(started.message, 'result')).toMatchObject({
      resultType: 'task',
      status: 'working',
      ttlMs: 7_776_000_000,
      pollIntervalMs: 2_000,
    })
    expect(field(retrying.message, 'result')).toMatchObject({
      taskId,
      status: 'working',
      statusMessage: 'Retrying after 1 failed steps (entries: 0).',
    })
    expect(field(stranger.message, 'error', 'code')).toBe(-32602)
    expect([undeclared.status, field(undeclared.message, 'error', 'code')]).toEqual([400, -32021])
    expect(field(cancelled.message, 'result', 'resultType')).toBe('complete')
    expect(field(ended.message, 'result', 'status')).toBe('cancelled')
    expect(field(await versionState('10.x'), 'state')).toBe('deleted')
  })
})
