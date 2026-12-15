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

async function overHttp(token: string, operation: string, input: unknown) {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${operation}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  const body: unknown = await response.json()
  return field(body, 'outcome') ?? field(body, 'code')
}

const draft = (slug: string) => ({
  collection: 'blog',
  locale: 'en',
  slug,
  markdown: `---\ntitle: ${slug}\ndate: 2026-12-01\n---\n\nA post.\n`,
})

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

  it('lets each fine scope do one thing of its primitive, and refuses it another of another', async () => {
    const opened = await agentWith(server, owner).call('create_changeset', { title: 'Scopes' })
    const changeset = field(opened.output, 'changeset', 'id')
    await agentWith(server, owner).call('enable_content_versions', {
      collection: 'help',
      key: '1.x',
    })
    const menu = {
      changeset,
      name: 'main',
      revision: 0,
      items: [{ depth: 0, label: { es: 'Ayuda', en: 'Help' }, link: null }],
    }
    const privateVersion = { collection: 'help', key: '2.x', mode: 'empty', visibility: 'private' }
    const publicVersion = { collection: 'help', key: '3.x', mode: 'empty' }
    const upload = { filename: 'launch.mp4', alt: 'The launch', bytes: 1024 }
    const tried = async (scopes: string[], calls: readonly (readonly [string, unknown])[]) => {
      const token = await seedToken(server, { scopes: ['content:read', ...scopes] })
      const answered: unknown[] = []
      for (const [operation, input] of calls) answered.push(await overHttp(token, operation, input))
      return answered
    }

    expect({
      entries: await tried(
        ['entries:write'],
        [
          ['create_draft', draft('fine-entries')],
          ['set_menu', menu],
          ['resolve_item', {}],
        ],
      ),
      changesets: await tried(
        ['changesets:write'],
        [
          ['create_changeset', { title: 'Fine' }],
          ['create_draft', draft('fine-changesets')],
          ['resolve_item', {}],
          ['port_change', {}],
        ],
      ),
      both: await tried(
        ['entries:write', 'changesets:write'],
        [
          ['resolve_item', {}],
          ['port_change', {}],
        ],
      ),
      media: await tried(
        ['media:write'],
        [
          ['request_upload', upload],
          ['create_draft', draft('fine-media')],
        ],
      ),
      versions: await tried(
        ['versions:manage'],
        [
          ['create_content_version', privateVersion],
          ['create_content_version', publicVersion],
          ['update_site', {}],
        ],
      ),
      analytics: await tried(
        ['analytics:manage'],
        [
          ['get_analytics', {}],
          ['make_webhook_secret', { webhook: 'nowhere' }],
        ],
      ),
      webhooks: await tried(
        ['webhooks:manage'],
        [
          ['make_webhook_secret', { webhook: 'nowhere' }],
          ['get_analytics', {}],
        ],
      ),
      admin: await tried(
        ['schema:admin'],
        [
          ['create_content_version', publicVersion],
          ['get_analytics', {}],
          ['make_webhook_secret', { webhook: 'nowhere' }],
          ['create_draft', draft('fine-admin')],
        ],
      ),
    }).toEqual({
      entries: ['saved', 'insufficient_scope', 'insufficient_scope'],
      changesets: ['created', 'insufficient_scope', 'insufficient_scope', 'insufficient_scope'],
      both: ['invalid_input', 'invalid_input'],
      media: ['ready', 'insufficient_scope'],
      versions: ['updated', 'insufficient_scope', 'insufficient_scope'],
      analytics: ['not_connected', 'insufficient_scope'],
      webhooks: ['not_found', 'insufficient_scope'],
      admin: ['updated', 'not_connected', 'not_found', 'insufficient_scope'],
    })
  })
})
