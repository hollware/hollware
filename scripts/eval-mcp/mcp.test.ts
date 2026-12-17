import { describe, expect, it } from 'vite-plus/test'

import { HollwareError } from '../../packages/core/src/errors.ts'
import { errorResult } from '../../packages/server/src/mcp/result.ts'
import { drive } from '../eval-mcp.ts'
import { mcpOver, outputOf, Unanswered, type Fetcher } from './mcp.ts'

const REFUSED = errorResult(
  new HollwareError(
    'invalid_input',
    'The slug "Not A Slug" is not lowercase words joined by hyphens.',
    'Use a slug such as not-a-slug.',
  ),
)

const rpc = (id: number, result: unknown) =>
  JSON.stringify({ jsonrpc: '2.0', id, result: JSON.parse(JSON.stringify(result)) })

describe('the answers of MCP that the evaluation reads', () => {
  it('reads an error that only has text, as Hollware serializes it, into what it says', () => {
    expect(outputOf(JSON.parse(JSON.stringify(REFUSED)))).toEqual({
      code: 'invalid_input',
      message: 'The slug "Not A Slug" is not lowercase words joined by hyphens.',
      fix: 'Use a slug such as not-a-slug.',
    })
    expect(
      outputOf({
        content: [
          { type: 'text', text: 'Input validation error:' },
          { type: 'image', data: '' },
          { type: 'text', text: 'slug: Invalid string' },
        ],
        isError: true,
      }),
    ).toBe('Input validation error:\nslug: Invalid string')
  })

  it('hands the model the text of a refused patch, and the correction that follows goes through', async () => {
    let calls = 0
    const fetcher: Fetcher = async (_url, init) => {
      const body = JSON.parse(init.body)
      calls += 1
      const result =
        body.method === 'tools/call' && calls === 1
          ? REFUSED
          : { content: [], structuredContent: { outcome: 'applied' }, isError: false }
      return { status: 200, text: async () => rpc(body.id, result) }
    }
    const seen: unknown[] = []
    const driven = await drive(
      mcpOver(fetcher, 'http://localhost/mcp/editorial', 'hw_pat_x'),
      async (conversation) => {
        const last = conversation.steps.at(-1)
        if (last?.kind === 'results') seen.push(last.results[0]?.output)
        const told = JSON.stringify(seen[0] ?? null)
        if (conversation.steps.length === 0) {
          return { calls: [{ id: 'a', name: 'apply_change', input: { slug: 'Not A Slug' } }] }
        }
        if (conversation.steps.length === 2 && told.includes('not-a-slug')) {
          return { calls: [{ id: 'b', name: 'apply_change', input: { slug: 'not-a-slug' } }] }
        }
        return { calls: [] }
      },
      { system: 'S', prompt: 'P', tools: [] },
      'scripted',
    )

    expect([driven.calls, driven.errors, seen]).toEqual([
      2,
      1,
      [
        {
          code: 'invalid_input',
          message: 'The slug "Not A Slug" is not lowercase words joined by hyphens.',
          fix: 'Use a slug such as not-a-slug.',
        },
        { outcome: 'applied' },
      ],
    ])
  })

  it('throws an answer it cannot read, with its status alone', async () => {
    const mcp = mcpOver(
      async () => ({ status: 502, text: async () => '<html>sk-ant-hidden</html>' }),
      'http://localhost/mcp',
      'hw_pat_x',
    )

    await expect(mcp.call('get_entry', {})).rejects.toThrow(/^tools\/call answered 502$/)
  })

  it('throws a fetch that fails as unanswered, without what it said', async () => {
    const mcp = mcpOver(
      async () => {
        throw new TypeError('fetch failed: sk-ant-hidden')
      },
      'http://localhost/mcp',
      'hw_pat_x',
    )

    const thrown = await mcp.call('get_entry', {}).catch((error: unknown) => error)
    expect([thrown instanceof Unanswered, String(thrown)]).toEqual([
      true,
      'Unanswered: tools/call got no answer',
    ])
  })

  it('throws a listing whose discovery fails, rather than listing it with no instructions', async () => {
    const mcp = mcpOver(
      async () => ({
        status: 200,
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601 } }),
      }),
      'http://localhost/mcp',
      'hw_pat_x',
    )

    await expect(mcp.list()).rejects.toThrow(/^server\/discover answered 200$/)
  })

  const failing = (code: 'timeout' | 'internal') =>
    errorResult(new HollwareError(code, 'It failed.', 'Try again.'))
  const inBatch = {
    content: [],
    structuredContent: {
      outcome: 'partial',
      results: [
        { index: 0, outcome: 'saved', isError: false },
        { index: 1, outcome: 'error', isError: true, error: { code: 'internal' } },
      ],
    },
    isError: true,
  }

  it.each([
    ['a write that timed out', 'create_draft', failing('timeout'), 'answered 200 timeout', true],
    ['a read that timed out', 'get_entry', failing('timeout'), 'answered 200 timeout', false],
    [
      'a write the server failed',
      'create_draft',
      failing('internal'),
      'answered 200 internal',
      false,
    ],
    ['a batch with one the server failed', 'create_draft', inBatch, 'answered 200 internal', false],
    ['a write with no answer', 'create_draft', null, 'got no answer', true],
    ['a read with no answer', 'get_entry', null, 'got no answer', false],
  ])(
    'takes %s as unanswered, and as unresolved when it may still write',
    async (_, name, result, said, unresolved) => {
      const mcp = mcpOver(
        async (_url, init) => {
          const { id, method } = JSON.parse(init.body)
          if (method === 'tools/call' && result === null) throw new TypeError('fetch failed')
          const listed = {
            tools: [
              { name: 'get_entry', annotations: { readOnlyHint: true } },
              { name: 'create_draft', annotations: { readOnlyHint: false } },
            ],
          }
          return {
            status: 200,
            text: async () => rpc(id, method === 'tools/call' ? result : listed),
          }
        },
        'http://localhost/mcp',
        'hw_pat_x',
      )
      await mcp.list()

      const thrown = await mcp.call(name, {}).catch((error: unknown) => error)

      expect(thrown).toBeInstanceOf(Unanswered)
      expect(thrown).toMatchObject({ message: `tools/call ${said}`, unresolved })
    },
  )

  it('takes a write the server answers 503 as unresolved', async () => {
    const mcp = mcpOver(
      async () => ({ status: 503, text: async () => '{"error":{"code":-32000}}' }),
      'http://localhost/mcp',
      'hw_pat_x',
    )

    await expect(mcp.call('create_draft', {})).rejects.toMatchObject({
      status: 503,
      unresolved: true,
    })
  })

  it('takes an unanswered call thrown by another copy of this module as unanswered', async () => {
    const driven = await drive(
      {
        list: async () => ({ tools: [], instructions: '' }),
        call: async () => {
          throw Object.assign(new Error('tools/call answered 502'), {
            name: 'Unanswered',
            status: 502,
            unresolved: true,
          })
        },
      },
      async () => ({ calls: [{ id: 'c1', name: 'get_entry', input: {} }] }),
      { system: 'S', prompt: 'P', tools: [] },
      'm',
    )

    expect(driven.outcome).toEqual({
      kind: 'invalid',
      stage: 'mcp',
      failure: { category: 'mcp_unanswered', status: 502 },
      unresolved: true,
    })
  })
})
