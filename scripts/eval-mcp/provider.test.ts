import { describe, expect, it } from 'vite-plus/test'

import { OPERATIONS } from '../../packages/core/src/index.ts'
import { countedBy, drive } from '../eval-mcp.ts'
import { Unanswered } from './mcp.ts'
import {
  claude,
  clientOptions,
  REDACTED,
  redacted,
  SHOWN_ONCE,
  Failed,
  failureOf,
  Refusal,
  retried,
  safely,
  sameModel,
  apiKeyOf,
  Usage,
  type Messaging,
} from './provider.ts'

const SECRET = 'sk-ant-api03-SYNTHETIC0secret0value'

const statusError = (status: number, body = '') =>
  Object.assign(new Error(`${status} ${body}`), { status })

const answer = (model: string) => ({
  model,
  stop_reason: 'tool_use',
  content: [
    { type: 'thinking' },
    { type: 'tool_use', id: 'toolu_1', name: 'get_entry', input: { slug: 'a' } },
  ],
  usage: {
    input_tokens: 100,
    output_tokens: 20,
    cache_creation_input_tokens: 3,
    cache_read_input_tokens: null,
  },
})

const conversation = {
  system: 'S',
  prompt: 'Do it.',
  tools: [{ name: 'get_entry', description: 'Reads.', inputSchema: { $schema: 'x' } }],
  steps: [
    { kind: 'calls' as const, calls: [], raw: [{ type: 'tool_use', id: 'toolu_0' }] },
    {
      kind: 'results' as const,
      results: [{ id: 'toolu_0', output: { outcome: 'ok' }, isError: true }],
    },
  ],
}

describe('the failures of a provider', () => {
  it.each([
    [statusError(429), 'rate_limited (429)'],
    [statusError(529), 'overloaded (529)'],
    [statusError(503), 'server_error (503)'],
    [statusError(408), 'transport (408)'],
    [statusError(401), 'authentication (401)'],
    [statusError(400), 'invalid_request (400)'],
    [Object.assign(new Error('x'), { name: 'APIConnectionTimeoutError' }), 'transport'],
    [Object.assign(new Error('x'), { name: 'APIConnectionError' }), 'transport'],
    [new TypeError('a bug of the harness'), 'unknown'],
    [new Unanswered('tools/call', null), 'mcp_unanswered'],
    [new Unanswered('tools/call', 502), 'mcp_unanswered (502)'],
    [new Refusal(), 'refused'],
    [new Error('anything'), 'unknown'],
  ])('names %s %s', (error, named) => {
    expect(safely(error)).toBe(named)
  })

  it('retries what the provider failed to serve with a growing wait, and gives up after five attempts', async () => {
    const waits: number[] = []
    let attempts = 0
    const served = await retried(
      async () => {
        attempts += 1
        if (attempts < 3) throw statusError(529)
        return 'served'
      },
      async (ms) => {
        waits.push(ms)
      },
    )

    expect([served, waits]).toEqual(['served', [2000, 4000]])
    waits.length = 0
    await expect(
      retried(
        async () => {
          throw statusError(429)
        },
        async (ms) => {
          waits.push(ms)
        },
      ),
    ).rejects.toEqual(new Failed({ category: 'rate_limited', status: 429 }, { attempts: 5 }))
    expect(waits).toEqual([2000, 4000, 8000, 16000])
  })

  it.each([
    new TypeError('a bug of the harness'),
    new SyntaxError('a bug of the harness'),
    new Error('a bug of the harness'),
  ])('lets %s through as it is, from the model and from the count', async (bug) => {
    const broken = async () => {
      throw bug
    }
    const client = { messages: { create: broken, countTokens: broken } }
    const asked = { system: '', prompt: 'p', tools: [], steps: [] }
    await expect(claude(client, 'm', async () => {})(asked)).rejects.toBe(bug)
    await expect(countedBy(client, async () => {})('m', [])).rejects.toBe(bug)
  })

  it('does not retry a request the provider refuses', async () => {
    let attempts = 0
    await expect(
      retried(
        async () => {
          attempts += 1
          throw statusError(401)
        },
        async () => {},
      ),
    ).rejects.toEqual(new Failed({ category: 'authentication', status: 401 }, { attempts: 1 }))
    expect(attempts).toBe(1)
  })

  it('takes a dated name of the model asked as that model, and no other', () => {
    expect([
      sameModel('claude-opus-5-5', 'claude-opus-5-5'),
      sameModel('claude-opus-5-5', 'claude-opus-5-5-20261101'),
      sameModel('claude-opus-5-5', 'claude-sonnet-5-5'),
      sameModel('claude-opus-5-5', 'claude-opus-5-5-fast'),
    ]).toEqual([true, true, false, false])
  })
})

describe('a model over the API', () => {
  const clientOf = (served = 'claude-opus-5-5', stop = 'tool_use') => {
    const asked: unknown[] = []
    const client: Messaging = {
      messages: {
        create: async (params) => {
          asked.push(params)
          return { ...answer(served), stop_reason: stop }
        },
      },
    }
    return { asked, client }
  }

  it('builds the client with no retries of its own, so each attempt is counted here', () => {
    expect([clientOptions(undefined), clientOptions(SECRET)]).toEqual([
      { maxRetries: 0 },
      { maxRetries: 0, apiKey: SECRET },
    ])
  })

  it('asks every model with no fallback, and names the model that served each turn', async () => {
    const { asked, client } = clientOf()
    let now = 100
    const reply = await claude(
      client,
      'claude-opus-5-5',
      async () => {},
      () => (now += 250),
    )(conversation)

    expect(asked).toEqual([
      {
        model: 'claude-opus-5-5',
        max_tokens: 16000,
        system: 'S',
        tools: [{ name: 'get_entry', description: 'Reads.', input_schema: { type: 'object' } }],
        messages: [
          { role: 'user', content: 'Do it.' },
          { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_0' }] },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_0',
                content: '{"outcome":"ok"}',
                is_error: true,
              },
            ],
          },
        ],
      },
    ])
    expect(reply).toEqual({
      calls: [{ id: 'toolu_1', name: 'get_entry', input: { slug: 'a' } }],
      raw: answer('claude-opus-5-5').content,
      served: 'claude-opus-5-5',
      usage: { input: 100, output: 20, cacheCreation: 3, cacheRead: 0 },
      attempts: 1,
      elapsedMs: 250,
    })
  })

  it('makes a trial invalid when another model served it, even a refusal, and failed when the model asked refused', async () => {
    const mcp = {
      list: async () => ({ tools: [], instructions: '' }),
      call: async () => ({ output: {}, isError: false }),
    }
    const received = { system: 'S', prompt: 'P', tools: [] }
    const other = await drive(
      mcp,
      claude(clientOf('claude-sonnet-5-5', 'refusal').client, 'claude-opus-5-5'),
      received,
      'claude-opus-5-5',
    )
    const refused = await drive(
      mcp,
      claude(clientOf('claude-opus-5-5', 'refusal').client, 'claude-opus-5-5'),
      received,
      'claude-opus-5-5',
    )

    expect([other.outcome, other.served, other.calls, refused.outcome]).toEqual([
      { kind: 'invalid', stage: 'provider', failure: { category: 'model_mismatch', status: null } },
      ['claude-sonnet-5-5'],
      0,
      { kind: 'refused' },
    ])
    expect([refused.turns, refused.usage, refused.served, refused.attempts]).toEqual([
      1,
      { input: 100, output: 20, cacheCreation: 3, cacheRead: 0 },
      ['claude-opus-5-5'],
      1,
    ])
  })

  it('counts the attempts and the time of a turn the provider fails, apart from Hollware', async () => {
    let now = 0
    const failing: Messaging = {
      messages: {
        create: async () => {
          now += 1000
          throw statusError(529)
        },
      },
    }
    const driven = await drive(
      {
        list: async () => ({ tools: [], instructions: '' }),
        call: async () => ({ output: {}, isError: false }),
      },
      claude(
        failing,
        'claude-opus-5-5',
        async () => {},
        () => now,
      ),
      { system: 'S', prompt: 'P', tools: [] },
      'claude-opus-5-5',
    )
    expect([driven.outcome, driven.attempts, driven.providerMs, driven.turns]).toEqual([
      { kind: 'invalid', stage: 'provider', failure: { category: 'overloaded', status: 529 } },
      5,
      5000,
      0,
    ])
  })

  it('makes a trial invalid at MCP when a tool call cannot reach Hollware', async () => {
    const driven = await drive(
      {
        list: async () => ({ tools: [], instructions: '' }),
        call: async () => {
          throw new Unanswered('tools/call', null)
        },
      },
      async () => ({ calls: [{ id: 'a', name: 'get_entry', input: {} }] }),
      { system: 'S', prompt: 'P', tools: [] },
      'scripted',
    )

    expect([driven.calls, driven.outcome]).toEqual([
      1,
      {
        kind: 'invalid',
        stage: 'mcp',
        failure: { category: 'mcp_unanswered', status: null },
        unresolved: false,
      },
    ])
  })

  it('hands the model no credential a tool answers: a secret shown once, the URLs of an upload, a token in a URL', async () => {
    const seen: unknown[] = []
    await drive(
      {
        list: async () => ({ tools: [], instructions: '' }),
        call: async () => ({
          output: {
            outcome: 'made',
            secret: 'whsec_synthetic',
            urls: ['https://r2.example/part?X-Amz-Signature=abc'],
            preview: 'https://site.example/en/a/?hollware-preview=tkt_synthetic&lang=en',
            note: `use hw_pat_SYNTHETIC0 or ${SECRET}`,
            link: 'https://user:pass@site.example/a/',
            page: 'https://site.example/en/a/?page=2',
          },
          isError: false,
        }),
      },
      async (conversation) => {
        const last = conversation.steps.at(-1)
        if (last?.kind === 'results') {
          seen.push(last.results[0]?.output)
          return { calls: [] }
        }
        return { calls: [{ id: 'a', name: 'make_webhook_secret', input: {} }] }
      },
      { system: 'S', prompt: 'P', tools: [] },
      'scripted',
    )
    expect(seen).toEqual([
      {
        outcome: 'made',
        secret: REDACTED,
        urls: REDACTED,
        preview: 'https://site.example/en/a/?hollware-preview=%5Bredacted%5D&lang=en',
        note: `use ${REDACTED} or ${REDACTED}`,
        link: 'https://site.example/a/',
        page: 'https://site.example/en/a/?page=2',
      },
    ])
    expect(redacted({ secret: null, nested: [{ urls: undefined }] })).toEqual({
      secret: null,
      nested: [{ urls: undefined }],
    })
  })
})

describe('the secrets of a run', () => {
  it('redacts every field an operation of Hollware shows once', () => {
    expect(
      OPERATIONS.flatMap((spec) => spec.shownOnce ?? []).filter((name) => !SHOWN_ONCE.has(name)),
    ).toEqual([])
  })

  it('takes a key file of one line with the prefix of a key, and names neither line nor key when it refuses one', () => {
    expect(apiKeyOf(`${SECRET}\n`)).toBe(SECRET)
    expect(() => apiKeyOf(`${SECRET}\nsecond`)).toThrow(
      new Usage('The file does not hold an Anthropic API key alone on one line'),
    )
    expect(() => apiKeyOf('hw_pat_abc')).toThrow(Usage)
  })

  it('says of an error its category and status alone', () => {
    expect(
      [
        new Error(SECRET),
        statusError(500, SECRET),
        Object.assign(new Error('x'), { status: SECRET }),
      ].map(safely),
    ).toEqual(['unknown', 'server_error (500)', 'unknown'])
    expect(failureOf(statusError(529, SECRET))).toEqual({ category: 'overloaded', status: 529 })
  })
})
