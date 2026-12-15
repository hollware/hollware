import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { OPERATIONS } from '../../../packages/core/src/index.ts'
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

const WRITTEN_WITH_CONTENT_WRITE = [
  'abandon_changeset',
  'comment_review',
  'complete_upload',
  'create_changeset',
  'create_draft',
  'delete_entry',
  'delete_menu',
  'delete_section',
  'insert_section',
  'move_entry',
  'move_section',
  'port_change',
  'preview_changeset',
  'preview_entry',
  'publish',
  'rebase_changeset',
  'request_review',
  'request_upload',
  'resolve_item',
  'restore_entry',
  'restore_revision',
  'set_menu',
  'update_asset',
  'update_draft',
  'update_fields',
  'update_section',
  'upload_asset',
]

const WRITES: readonly string[] = OPERATIONS.filter((operation) => operation.effect !== 'read').map(
  (operation) => operation.name,
)

let owner = ''

async function codeOf(token: string, operation: string): Promise<unknown> {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${operation}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{}',
  })
  return field(await response.json(), 'code')
}

async function answers(token: string, operations: readonly string[]) {
  const codes: Record<string, unknown> = {}
  for (const operation of operations) codes[operation] = await codeOf(token, operation)
  return codes
}

async function listedWrites(token: string): Promise<string[]> {
  const response = await server.fetch(`${HOLLWARE_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  })
  const data = (await response.text()).split('\n').find((line) => line.startsWith('data: '))
  const tools = field(JSON.parse(data?.slice('data: '.length) ?? '{}'), 'result', 'tools')
  return (Array.isArray(tools) ? tools : [])
    .map((tool: unknown) => String(field(tool, 'name')))
    .filter((name) => WRITES.includes(name))
}

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  owner = await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

describe('AC-2.2-8: a broad scope keeps every operation it reached, and a fine scope reaches one primitive', () => {
  it('lets a token of content:read and content:write reach every operation that writes it reached before', async () => {
    const token = await seedToken(server, { scopes: ['content:read', 'content:write'] })

    expect(await answers(token, WRITTEN_WITH_CONTENT_WRITE)).toEqual(
      Object.fromEntries(WRITTEN_WITH_CONTENT_WRITE.map((name) => [name, 'invalid_input'])),
    )
  })

  it('lets a token of menus:manage alone set a menu, and refuses it every other write', async () => {
    const token = await seedToken(server, { scopes: ['menus:manage'] })
    const opened = await agentWith(server, owner).call('create_changeset', { title: 'Menus' })
    const set = await agentWith(server, token).call('set_menu', {
      changeset: field(opened.output, 'changeset', 'id'),
      name: 'main',
      revision: 0,
      items: [{ depth: 0, label: { es: 'Ayuda', en: 'Help' }, link: null }],
    })
    const others = WRITES.filter((name) => name !== 'set_menu' && name !== 'delete_menu')

    expect(set.output['outcome']).toBe('recorded')
    expect(await listedWrites(token)).toEqual(['delete_menu', 'set_menu'])
    expect(await answers(token, others)).toEqual(
      Object.fromEntries(others.map((name) => [name, 'insufficient_scope'])),
    )
  })
})
