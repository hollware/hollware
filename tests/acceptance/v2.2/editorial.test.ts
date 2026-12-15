import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  agentWith,
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
  seedToken,
  siteFetch,
  type Agent,
} from '../v0.1/support/harness.ts'
import {
  eventually,
  expectOutcome,
  field,
  openSite,
  post,
  seenOf,
  type Site,
} from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site
let owner = ''
let editorial: Agent

const TOOLS = [
  'apply_change',
  'check_change',
  'commit_change',
  'describe_site',
  'get_change',
  'open_change',
  'read_site',
  'search',
  'upload_asset',
]

beforeAll(async () => {
  site = await openSite(server)
  owner = await seedOwnerToken(server)
  editorial = agentWith(server, owner, '/mcp/editorial')
})

afterAll(async () => {
  await server.close()
})

async function listed(path: string, token: string): Promise<{ names: unknown[]; bytes: number }> {
  const response = await server.fetch(`${HOLLWARE_URL}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  })
  const text = await response.text()
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice('data: '.length))
    .join('')
  const tools = field(JSON.parse(data === '' ? text : data), 'result', 'tools')
  const list = Array.isArray(tools) ? tools : []
  return {
    names: list.map((tool) => field(tool, 'name')),
    bytes: new TextEncoder().encode(JSON.stringify(list)).length,
  }
}

async function opened(title: string): Promise<string> {
  const answer = expectOutcome(await editorial.call('open_change', { title }), 'created')
  return String(field(answer.output, 'change', 'id'))
}

const create = (slug: string, markdown = post(slug, slug)) => ({
  kind: 'create',
  collection: 'blog',
  locale: 'en',
  slug,
  markdown,
})

const outcomes = (answer: { output: Record<string, unknown> }) => {
  const results = answer.output['results']
  return Array.isArray(results)
    ? results.map((result) => [field(result, 'outcome'), field(result, 'receipt', 'replayed')])
    : []
}

describe('AC-2.2-30: the editorial profile is a second endpoint, and /mcp stays as it was', () => {
  it('lists nine tools in under 64 KiB at /mcp/editorial, its own OAuth resource, while /mcp lists every operation', async () => {
    const compact = await listed('/mcp/editorial', owner)
    const full = await listed('/mcp', owner)
    const metadata = await (
      await server.fetch(`${HOLLWARE_URL}/.well-known/oauth-protected-resource/mcp/editorial`)
    ).json()

    expect(compact.names).toEqual(TOOLS)
    expect(compact.bytes).toBeLessThan(65_536)
    expect(full.names).toEqual(expect.arrayContaining(['create_draft', 'publish', 'set_menu']))
    expect(full.names).not.toContain('apply_change')
    expect(field(metadata, 'resource')).toBe(`${HOLLWARE_URL}/mcp/editorial`)
  })
})

describe('AC-2.2-31: a batch writes a ChangeSet that no site reads until a person puts it live', () => {
  it('writes its patches in the ChangeSet, hands it to a person with commit_change, and the site reads it once live', async () => {
    const change = await opened('Two posts at once')
    const applied = await editorial.call('apply_change', {
      change,
      idempotencyKey: 'two-posts',
      patches: [create('editorial-one'), create('editorial-two')],
    })
    const ready = await editorial.call('check_change', { change })
    const before = (await siteFetch(server, '/en/blog/editorial-one/')).status
    const committed = await editorial.call('commit_change', { change })
    const pending = (await siteFetch(server, '/en/blog/editorial-one/')).status
    const seen = await seenOf(site.agent, change)
    const approved = await site.person.call('approve_review', {
      id: committed.output['review'],
      seen,
    })
    await site.person.call('activate_changeset', { id: change, generation: seen['generation'] })
    const after = await eventually(
      async () => (await siteFetch(server, '/en/blog/editorial-one/')).status,
      (status) => status === 200,
    )

    expect([
      applied.isError,
      applied.output['outcome'],
      field(applied.output, 'change', 'generation'),
    ]).toEqual([false, 'applied', 2])
    expect(field(ready.output, 'ready')).toBe(true)
    expect([before, committed.output['outcome'], pending]).toEqual([404, 'pending_review', 404])
    expect([approved['outcome'], after]).toEqual(['approved', 200])
  })
})

describe('AC-2.2-32: a batch is one change under its idempotencyKey', () => {
  it('runs on a retry only what did not go through, answers conflict to other patches under the key, and its receipt names the batch', async () => {
    const change = await opened('A batch that fails halfway')
    const fixed = {
      kind: 'fields',
      id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      fields: { title: { hash: '0'.repeat(64), value: 'None' } },
    }
    const batch = {
      change,
      idempotencyKey: 'halfway',
      patches: [create('editorial-halfway'), fixed, create('editorial-after')],
    }

    const first = await editorial.call('apply_change', batch)
    const again = await editorial.call('apply_change', batch)
    const shorter = await editorial.call('apply_change', {
      ...batch,
      patches: batch.patches.slice(0, 1),
    })
    const receipt = await site.agent.call('get_operation', { key: 'halfway' })
    const child = await site.agent.call('get_operation', {
      key: `${String(field(first.output, 'receipt', 'id'))}/0`,
    })

    expect([first.output['outcome'], outcomes(first)]).toEqual([
      'partial',
      [
        ['saved', false],
        ['not_found', false],
        ['skipped', undefined],
      ],
    ])
    expect(outcomes(again)).toEqual([
      ['saved', true],
      ['not_found', false],
      ['skipped', undefined],
    ])
    expect([shorter.isError, field(shorter.output, 'code')]).toEqual([true, 'conflict'])
    expect(field(receipt.output, 'operation')).toMatchObject({
      name: 'apply_change',
      state: 'succeeded',
      outcome: 'accepted',
      answer: { change, patches: 3, stopOnError: true },
    })
    expect(field(child.output, 'operation')).toMatchObject({
      name: 'create_draft',
      parent: field(first.output, 'receipt', 'id'),
    })
  })
})

describe('AC-2.2-33: each patch is checked as its operation', () => {
  it('lets a token of menus:manage write a menu patch and refuses it a create as insufficient_scope', async () => {
    const menus = agentWith(
      server,
      await seedToken(server, { scopes: ['menus:manage', 'changesets:write', 'content:read'] }),
      '/mcp/editorial',
    )
    const change = String(
      field((await menus.call('open_change', { title: 'Menus only' })).output, 'change', 'id'),
    )

    const answer = await menus.call('apply_change', {
      change,
      idempotencyKey: 'menus-only',
      stopOnError: false,
      patches: [
        create('editorial-not-mine'),
        {
          kind: 'menu',
          name: 'main',
          revision: 0,
          items: [{ depth: 0, label: { es: 'Blog', en: 'Blog' }, link: null }],
        },
      ],
    })

    expect(outcomes(answer)).toEqual([
      ['error', undefined],
      ['recorded', false],
    ])
    expect(field(answer.output, 'results')).toMatchObject([
      { error: { code: 'insufficient_scope' } },
      { kind: 'menu' },
    ])
  })
})

describe('AC-2.2-34: check_change reads the whole ChangeSet', () => {
  it('finds an error past its first page of entries, and the ChangeSet is not ready', async () => {
    const change = await opened('More than a page')
    const broken = [
      '---',
      'title: Broken',
      'date: 2026-12-12',
      '---',
      '',
      'No description.',
      '',
    ].join('\n')
    expectOutcome(
      await editorial.call('apply_change', {
        change,
        idempotencyKey: 'page-0',
        patches: [create('editorial-broken', broken)],
      }),
      'applied',
    )
    for (let batch = 0; batch < 4; batch += 1) {
      expectOutcome(
        await editorial.call('apply_change', {
          change,
          idempotencyKey: `page-${batch + 1}`,
          patches: Array.from({ length: 25 }, (_, index) =>
            create(`editorial-page-${batch}-${index}`),
          ),
        }),
        'applied',
      )
    }
    const firstPage = await site.agent.call('get_changeset', { id: change, limit: 100 })

    const checked = await editorial.call('check_change', { change })

    const items = field(firstPage.output, 'items')
    const firstIds = Array.isArray(items) ? items.map((item) => field(item, 'entry', 'slug')) : []
    expect(firstIds).not.toContain('editorial-broken')
    expect(checked.output).toMatchObject({ complete: true, ready: false, entries: 101 })
    expect(field(checked.output, 'blocking')).toEqual([
      { kind: 'errors', entry: expect.stringMatching(/^ent_/), count: 3 },
    ])
  })
})
