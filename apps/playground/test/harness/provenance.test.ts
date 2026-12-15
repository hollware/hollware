import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { agentWith, migrate, seedOwnerToken } from './support.ts'
import { createPlaygroundHarness } from './workers.ts'

const server = createPlaygroundHarness()

let token = ''

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  token = await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

describe('the provenance of a write over MCP', () => {
  it('keeps the model its client claimed in _meta, with the token that asserted it, and its digests', async () => {
    const agent = agentWith(server, token)
    const model = { name: 'claude-opus', version: '5.5' }

    const created = await agent.call(
      'create_draft',
      {
        collection: 'blog',
        locale: 'en',
        slug: 'claimed-by-a-model',
        markdown: '---\ntitle: Claimed\ndate: 2026-12-01\n---\n\nA post.\n',
        idempotencyKey: 'claimed-by-a-model',
      },
      { 'com.hollware/model': model },
    )
    const read = await agent.call('get_operation', { key: 'claimed-by-a-model' })

    expect(created.output['outcome']).toBe('saved')
    expect(read.output['operation']).toMatchObject({
      name: 'create_draft',
      state: 'succeeded',
      claims: [{ type: 'model', ...model, issuer: expect.stringMatching(/^token:tok_\w{26}$/) }],
      inputDigest: expect.stringMatching(/^v1:[0-9a-f]{64}$/),
      resultDigest: expect.stringMatching(/^v1:[0-9a-f]{64}$/),
    })
  })
})
