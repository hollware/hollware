import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  agentWith,
  createPlaygroundHarness,
  HOLLWARE_URL,
  migrate,
  seedOwnerToken,
  seedToken,
} from '../v0.1/support/harness.ts'
import { field } from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()

const MODEL = { name: 'claude-opus', version: '5.5' }
const DIGEST = /^v1:[0-9a-f]{64}$/
const TOKEN_ISSUER = /^token:tok_\w{26}$/

let owner = ''

const draft = (slug: string) => ({
  collection: 'blog',
  locale: 'en',
  slug,
  markdown: `---\ntitle: ${slug}\ndate: 2026-12-01\n---\n\nA post.\n`,
  idempotencyKey: slug,
})

async function overHttp(
  token: string,
  operation: string,
  input: unknown,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${operation}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(input),
  })
  return response.json()
}

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  owner = await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

describe('AC-2.2-9: every receipt names its actor, the model its client claimed and digests of its input and result', () => {
  it('keeps the model an agent claims over MCP, with the token that asserted it, and its digests', async () => {
    const agent = agentWith(server, owner)

    await agent.call('create_draft', draft('claimed-over-mcp'), { 'com.hollware/model': MODEL })
    const read = await agent.call('get_operation', { key: 'claimed-over-mcp' })

    expect(read.output['operation']).toMatchObject({
      name: 'create_draft',
      state: 'succeeded',
      actor: expect.stringMatching(/^usr_/),
      claims: [{ type: 'model', ...MODEL, issuer: expect.stringMatching(TOKEN_ISSUER) }],
      inputDigest: expect.stringMatching(DIGEST),
      resultDigest: expect.stringMatching(DIGEST),
    })
  })

  it('keeps the model a client claims over HTTP in the hollware-model header', async () => {
    await overHttp(owner, 'create_draft', draft('claimed-over-http'), {
      'hollware-model': JSON.stringify(MODEL),
    })
    const read = await overHttp(owner, 'get_operation', { key: 'claimed-over-http' })

    expect(field(read, 'operation')).toMatchObject({
      claims: [{ type: 'model', ...MODEL, issuer: expect.stringMatching(TOKEN_ISSUER) }],
      inputDigest: expect.stringMatching(DIGEST),
      resultDigest: expect.stringMatching(DIGEST),
    })
  })

  it('answers conflict to another token that sends the same key and input, and replays nothing', async () => {
    const other = await seedToken(server, { scopes: ['content:read', 'content:write'] })
    await overHttp(owner, 'create_draft', draft('replayed-by-another'))

    const replayed = await overHttp(other, 'create_draft', draft('replayed-by-another'))
    const again = await overHttp(owner, 'create_draft', draft('replayed-by-another'))

    expect(field(replayed, 'code')).toBe('conflict')
    expect(field(again, 'outcome')).toBe('saved')
  })

  it('shows no receipt to a token that may not read operations', async () => {
    const writer = await seedToken(server, { scopes: ['entries:write'] })

    const read = await overHttp(writer, 'get_operation', { key: 'claimed-over-http' })

    expect(field(read, 'code')).toBe('insufficient_scope')
  })
})
