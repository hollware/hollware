import { describe, expect, it } from 'vite-plus/test'

import type { Principal } from '../../src/auth/types.ts'
import type { CopyProgress, StoredOperation } from '../../src/ports.ts'
import type { McpCall } from '../../src/mcp/types.ts'
import { callRaw, endpointWith, makeCall, rpc, STORE, tokenPrincipal } from './support.ts'

const TASK_ID = 'opn_01JAB3XQ8ZK4M6N2P5R7S9T0TK'

const ANOTHER_TOKEN: Principal = {
  kind: 'token',
  userId: 'usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
  tokenId: 'tok_01JAB3XQ8ZK4M6N2P5R7S9T0ZZ',
  site: 'playground',
  scopes: ['content:read', 'versions:manage'],
}

const OWNER_ELSEWHERE: Principal = {
  kind: 'oauth',
  userId: 'usr_01JAB3XQ8ZK4M6N2P5R7S9T0OW',
  clientId: 'https://other.example/client.json',
  site: 'playground',
  scopes: ['site:owner', 'content:read', 'versions:manage'],
}

function withoutMeta(result: Record<string, unknown>): Record<string, unknown> {
  const { _meta: _, ...rest } = result
  return rest
}
const TASKS = { extensions: { 'io.modelcontextprotocol/tasks': {} } }
const INPUT = { collection: 'blog', key: '2.x', from: '1.x', mode: 'published' }

const RECEIPT: StoredOperation = {
  id: TASK_ID,
  key: 'copy-2',
  name: 'create_content_version',
  argsHash: 'v1:hash',
  state: 'running',
  outcome: null,
  actorUserId: 'usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
  identity: { run: null, parent: null, onBehalfOf: null, agent: null },
  grant: null,
  resultHash: null,
  createdAt: '2026-10-12T12:00:00.000Z',
  updatedAt: '2026-10-12T12:00:03.000Z',
  result: null,
  actor: {
    kind: 'token',
    userId: 'usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
    tokenId: 'tok_01JAB3XQ8ZK4M6N2P5R7S9T0VB',
    meta: null,
  },
}

const COPYING: CopyProgress = {
  phase: 'entries',
  copied: 2,
  done: 2,
  total: 4,
  job: 'running',
  retries: 0,
  cancelRequestedAt: null,
}

function callWith(
  receipt: StoredOperation,
  progress: CopyProgress,
  principal = tokenPrincipal(),
): McpCall {
  const call = makeCall({ principal })
  return {
    ...call,
    context: {
      ...call.context,
      store: {
        ...STORE,
        findOperation: async (_site, ref) =>
          'id' in ref && ref.id === receipt.id ? receipt : null,
        copyProgress: async (_site, id) => (id === receipt.id ? progress : null),
      },
    },
  }
}

function copying(cancelled: string[] = []) {
  return endpointWith({
    create_content_version: async () => ({
      outcome: 'preparing',
      version: 3,
      receipt: { id: TASK_ID, key: 'copy-2', replayed: false },
    }),
    cancel_operation: async (input) => {
      cancelled.push(input.id)
      return { outcome: 'cancelling', state: 'running' }
    },
  }).endpoint
}

const task = (method: string, call: McpCall, capabilities: object = TASKS) =>
  rpc(
    copying(),
    'modern',
    method,
    { taskId: TASK_ID },
    {
      call,
      capabilities: { ...capabilities },
      headers: { 'mcp-name': TASK_ID },
    },
  )

describe('tools/call with the tasks extension', () => {
  it('answers a copy as a task, working, that lives as long as its receipt', async () => {
    const answer = await callRaw(copying(), 'modern', 'create_content_version', INPUT, {
      call: callWith(RECEIPT, COPYING),
      capabilities: TASKS,
    })

    expect(withoutMeta(answer.result)).toEqual({
      content: [],
      resultType: 'task',
      taskId: TASK_ID,
      status: 'working',
      createdAt: '2026-10-12T12:00:00.000Z',
      lastUpdatedAt: '2026-10-12T12:00:03.000Z',
      ttlMs: 7_776_000_000,
      pollIntervalMs: 2_000,
    })
  })

  it('answers preparing, as before, to a client that declares no tasks', async () => {
    const answer = await callRaw(copying(), 'modern', 'create_content_version', INPUT, {
      call: callWith(RECEIPT, COPYING),
    })

    expect([answer.result['resultType'], answer.result['structuredContent']]).toEqual([
      'complete',
      {
        outcome: 'preparing',
        version: 3,
        receipt: { id: TASK_ID, key: 'copy-2', replayed: false },
      },
    ])
  })

  it('answers at once what is no task, such as an empty version', async () => {
    const receipt = { id: TASK_ID, key: 'empty-2', replayed: false }
    const { endpoint } = endpointWith({
      create_content_version: async () => ({ outcome: 'updated', version: 3, receipt }),
    })

    const answer = await callRaw(endpoint, 'modern', 'create_content_version', INPUT, {
      capabilities: TASKS,
    })

    expect([answer.result['resultType'], answer.result['structuredContent']]).toEqual([
      'complete',
      { outcome: 'updated', version: 3, receipt },
    ])
  })

  it('refuses arguments its input refuses as invalid params, as without tasks', async () => {
    const answer = await callRaw(
      copying(),
      'modern',
      'create_content_version',
      { collection: 'blog' },
      { capabilities: TASKS },
    )

    expect(answer.message['error']).toMatchObject({ code: -32602 })
  })
})

describe('tasks/get', () => {
  it('reads a running copy as working, with its step', async () => {
    const answer = await task('tasks/get', callWith(RECEIPT, COPYING))

    expect(withoutMeta(answer.result)).toEqual({
      resultType: 'complete',
      taskId: TASK_ID,
      status: 'working',
      statusMessage: 'entries: 2 of 4',
      createdAt: '2026-10-12T12:00:00.000Z',
      lastUpdatedAt: '2026-10-12T12:00:03.000Z',
      ttlMs: 7_776_000_000,
      pollIntervalMs: 2_000,
    })
  })

  it('says when a copy retries, and when it is asked to stop', async () => {
    const retrying = await task('tasks/get', callWith(RECEIPT, { ...COPYING, retries: 2 }))
    const stopping = await task(
      'tasks/get',
      callWith(RECEIPT, { ...COPYING, cancelRequestedAt: '2026-10-12T12:00:04.000Z' }),
    )

    expect([retrying.result['statusMessage'], stopping.result['statusMessage']]).toEqual([
      'Retrying after 2 failed steps (entries: 2 of 4).',
      'Cancelling at its next step (entries: 2 of 4).',
    ])
  })

  it('reads a copy that ended as completed, with its answer as the result of the tool', async () => {
    const ended = {
      ...RECEIPT,
      state: 'succeeded' as const,
      outcome: 'updated',
      result: { outcome: 'updated', version: 4 },
    }

    const answer = await task('tasks/get', callWith(ended, { ...COPYING, job: 'done' }))

    expect([answer.result['status'], answer.result['result']]).toEqual([
      'completed',
      {
        content: [{ type: 'text', text: '{"outcome":"updated","version":4}' }],
        structuredContent: { outcome: 'updated', version: 4 },
        isError: false,
      },
    ])
  })

  it('reads a copy that failed as failed, with an error and no result', async () => {
    const failed = {
      ...RECEIPT,
      state: 'failed' as const,
      outcome: 'internal',
      result: { code: 'internal', message: 'It failed.', fix: 'Try again.' },
    }

    const answer = await task('tasks/get', callWith(failed, { ...COPYING, job: 'failed' }))

    expect([answer.result['status'], answer.result['error'], 'result' in answer.result]).toEqual([
      'failed',
      { code: -32603, message: 'It failed.', data: { code: 'internal', fix: 'Try again.' } },
      false,
    ])
  })

  it('reads a cancelled copy as cancelled', async () => {
    const cancelled = { ...RECEIPT, state: 'failed' as const, outcome: 'conflict', result: {} }

    const answer = await task('tasks/get', callWith(cancelled, { ...COPYING, job: 'cancelled' }))

    expect(answer.result['status']).toBe('cancelled')
  })

  it('knows no task that another token ran, unless the caller owns the site', async () => {
    const stranger = await task('tasks/get', callWith(RECEIPT, COPYING, ANOTHER_TOKEN))
    const owner = await task('tasks/get', callWith(RECEIPT, COPYING, OWNER_ELSEWHERE))

    expect(stranger.message['error']).toMatchObject({ code: -32602 })
    expect(owner.result['status']).toBe('working')
  })

  it('knows no task by an id that is no receipt of a task', async () => {
    const other = { ...RECEIPT, name: 'create_changeset' }

    const unknown = await rpc(
      copying(),
      'modern',
      'tasks/get',
      { taskId: 'nope' },
      {
        call: callWith(RECEIPT, COPYING),
        capabilities: TASKS,
        headers: { 'mcp-name': 'nope' },
      },
    )
    const notATask = await task('tasks/get', callWith(other, COPYING))

    expect([unknown.message['error'], notATask.message['error']]).toMatchObject([
      { code: -32602 },
      { code: -32602 },
    ])
  })
})

describe('tasks/cancel and tasks/update', () => {
  it('cancels through cancel_operation, and acknowledges with nothing else', async () => {
    const cancelled: string[] = []
    const endpoint = copying(cancelled)

    const answer = await rpc(
      endpoint,
      'modern',
      'tasks/cancel',
      { taskId: TASK_ID },
      {
        call: callWith(RECEIPT, COPYING),
        capabilities: TASKS,
        headers: { 'mcp-name': TASK_ID },
      },
    )

    expect(withoutMeta(answer.result)).toEqual({ resultType: 'complete' })
    expect(cancelled).toEqual([TASK_ID])
  })

  it('cancels nothing another token ran', async () => {
    const cancelled: string[] = []

    const answer = await rpc(
      copying(cancelled),
      'modern',
      'tasks/cancel',
      { taskId: TASK_ID },
      {
        call: callWith(RECEIPT, COPYING, ANOTHER_TOKEN),
        capabilities: TASKS,
        headers: { 'mcp-name': TASK_ID },
      },
    )

    expect(answer.message['error']).toMatchObject({ code: -32602 })
    expect(cancelled).toEqual([])
  })

  it('answers invalid params when cancel_operation refuses to cancel it', async () => {
    const { endpoint } = endpointWith({
      cancel_operation: async () => ({ outcome: 'not_cancellable', state: 'succeeded' }),
    })

    const answer = await rpc(
      endpoint,
      'modern',
      'tasks/cancel',
      { taskId: TASK_ID },
      {
        call: callWith(RECEIPT, COPYING),
        capabilities: TASKS,
        headers: { 'mcp-name': TASK_ID },
      },
    )

    expect(answer.message['error']).toMatchObject({ code: -32602 })
  })

  it('answers tasks/update with invalid params: no task asks for input', async () => {
    const answer = await task('tasks/update', callWith(RECEIPT, COPYING))

    expect(answer.message['error']).toMatchObject({ code: -32602 })
  })

  it.each(['tasks/get', 'tasks/cancel', 'tasks/update'])(
    'answers %s with -32021 to a client that declares no tasks',
    async (method) => {
      const answer = await task(method, callWith(RECEIPT, COPYING), {})

      expect([answer.status, answer.message['error']]).toMatchObject([
        400,
        {
          code: -32021,
          data: { requiredCapabilities: { extensions: { 'io.modelcontextprotocol/tasks': {} } } },
        },
      ])
    },
  )
})
