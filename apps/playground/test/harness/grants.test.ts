import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { agentWith, migrate, seedOwnerToken, signInToAdmin } from './support.ts'
import { createPlaygroundHarness } from './workers.ts'

const server = createPlaygroundHarness()

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

function textAt(value: unknown, ...path: string[]): string {
  let current = value
  for (const key of path) {
    current = typeof current === 'object' && current !== null ? Reflect.get(current, key) : null
  }
  return typeof current === 'string' ? current : ''
}

describe('a grant issued in the admin of the built Worker', () => {
  it('is issued by an editor who signed in, and lets its agent write drafts across the site, while one bound to collections is refused', async () => {
    const owner = await signInToAdmin(server, 'owner')
    const editor = await signInToAdmin(server, 'editor')
    const agent = textAt(
      await (await owner.call('/v1/admin/agents', { name: 'harness-grantee' })).json(),
      'id',
    )

    const bounded = await editor.call('/v1/admin/grants', {
      agent,
      intent: 'Draft the harness post',
      collections: ['blog'],
    })
    const response = await editor.call('/v1/admin/grants', {
      agent,
      intent: 'Draft the harness post',
    })
    const issued: unknown = await response.json()
    const writer = agentWith(server, textAt(issued, 'token'))
    const saved = await writer.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'drafted-under-a-grant',
      markdown: '---\ntitle: Drafted\ndate: 2026-12-01\n---\n\nUnder a grant.\n',
    })
    const elsewhere = await writer.call('create_draft', {
      collection: 'reports',
      locale: 'en',
      slug: 'reported-under-a-grant',
      markdown: '---\ntitle: Reported\ndate: 2026-12-01\n---\n\nAnywhere in the site.\n',
    })

    expect([bounded.status, textAt(await bounded.json(), 'code')]).toEqual([400, 'invalid_input'])
    expect([response.status, textAt(issued, 'grant', 'issuedBy')]).toEqual([201, editor.userId])
    expect([textAt(saved.output, 'outcome'), textAt(elsewhere.output, 'outcome')]).toEqual([
      'saved',
      'saved',
    ])
  })
})
