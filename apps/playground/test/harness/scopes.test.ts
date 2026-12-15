import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { agentWith, migrate, seedOwnerToken } from './support.ts'
import { createPlaygroundHarness, HOLLWARE_URL, HOLLWARE_WORKER } from './workers.ts'

const server = createPlaygroundHarness()

type Ops = { ops(name: string, input: unknown, options: { token: string }): Promise<unknown> }

let older = ''
let menus = ''

function field(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>(
    (at, key) => (typeof at === 'object' && at !== null ? Reflect.get(at, key) : undefined),
    value,
  )
}

function draft(slug: string) {
  return {
    collection: 'blog',
    locale: 'en',
    slug,
    markdown: `---\ntitle: ${slug}\ndate: 2026-12-01\n---\n\nA post.\n`,
  }
}

async function overHttp(token: string, name: string, input: unknown) {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  const body: unknown = await response.json()
  return { status: response.status, body }
}

async function overRpc(token: string, name: string, input: unknown) {
  const { OPS } = await server.getWorker<{ OPS: Ops }>(HOLLWARE_WORKER).getEnv()
  return OPS.ops(name, input, { token })
}

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  older = await seedOwnerToken(server, ['content:read', 'content:write'])
  menus = await seedOwnerToken(server, ['menus:manage'])
})

afterAll(async () => {
  await server.close()
})

describe('a token made before the fine scopes, with content:write', () => {
  it('writes a draft, opens a ChangeSet and sets a menu over MCP, HTTP and RPC', async () => {
    const agent = agentWith(server, older)
    const created = await agent.call('create_draft', draft('older-over-mcp'))
    const opened = await agent.call('create_changeset', { title: 'Menu of an older token' })
    const set = await agent.call('set_menu', {
      changeset: field(opened.output, 'changeset', 'id'),
      name: 'main',
      revision: 0,
      items: [{ depth: 0, label: { es: 'Blog', en: 'Blog' }, link: null }],
    })
    const http = await overHttp(older, 'create_draft', draft('older-over-http'))
    const rpc = await overRpc(older, 'create_changeset', { title: 'Over RPC' })

    expect([created.output['outcome'], opened.output['outcome'], set.output['outcome']]).toEqual([
      'saved',
      'created',
      'recorded',
    ])
    expect([http.status, field(http.body, 'outcome')]).toEqual([200, 'saved'])
    expect(field(rpc, 'outcome')).toBe('created')
  })
})

describe('a token of menus:manage alone', () => {
  it('is refused a draft over HTTP with the scope it lacks, and over RPC', async () => {
    const refused = await overHttp(menus, 'create_draft', draft('menus-over-http'))

    expect(refused.status).toBe(403)
    expect(field(refused.body, 'message')).toBe(
      'The token lacks a scope this operation requires. Missing: entries:write.',
    )
    await expect(overRpc(menus, 'create_draft', draft('menus-over-rpc'))).rejects.toThrow(
      'Missing: entries:write.',
    )
  })

  it('sets a menu in a ChangeSet another token opened, over HTTP', async () => {
    const opened = await overHttp(older, 'create_changeset', { title: 'For the menus token' })

    const set = await overHttp(menus, 'set_menu', {
      changeset: field(opened.body, 'changeset', 'id'),
      name: 'footer',
      revision: 0,
      items: [{ depth: 0, label: { es: 'Acerca', en: 'About' }, link: null }],
    })

    expect([set.status, field(set.body, 'outcome')]).toEqual([200, 'recorded'])
  })
})
