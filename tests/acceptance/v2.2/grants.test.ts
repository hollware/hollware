import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { signInToAdmin } from '../../../apps/playground/test/harness/support.ts'
import { HOLLWARE_URL } from '../../../apps/playground/test/harness/workers.ts'
import {
  agentWith,
  createPlaygroundHarness,
  migrate,
  seedOwnerToken,
} from '../v0.1/support/harness.ts'
import { field, publishDirectly } from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()

let owner = ''

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  owner = await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

const post = (title: string, body = 'Plain words.') =>
  `---\ntitle: ${title}\ndate: 2026-12-01\n---\n\n${body}\n`

async function granted(body: Record<string, unknown>) {
  const admin = await signInToAdmin(server, 'owner')
  const agent = field(
    await (
      await admin.call('/v1/admin/agents', { name: `grantee-${crypto.randomUUID().slice(0, 8)}` })
    ).json(),
    'id',
  )
  const response = await admin.call('/v1/admin/grants', {
    agent,
    intent: 'Write the posts of the launch',
    ...body,
  })
  const issued: unknown = await response.json()
  return {
    admin,
    status: response.status,
    grant: String(field(issued, 'grant', 'id')),
    token: String(field(issued, 'token')),
  }
}

async function statusOver(token: string, name: string, args: Record<string, unknown>) {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  return response.status
}

describe('AC-2.2-11: a grant a person issues in the admin bounds what its agent writes, until it ends', () => {
  it('is issued in the admin only: the tools of MCP list and revoke a grant, none issues one', async () => {
    const response = await server.fetch(`${HOLLWARE_URL}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${owner}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/list',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'acceptance', version: '0.0.0' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    })
    const tools = field(await response.json(), 'result', 'tools')
    const names = Array.isArray(tools) ? tools.map((tool) => field(tool, 'name')) : []

    expect(names.filter((name) => String(name).includes('grant'))).toEqual([
      'list_grants',
      'revoke_grant',
    ])
  })

  it('writes the entries of its collections and paths only, each receipt naming it on behalf of the person who issued it', async () => {
    const owned = agentWith(server, owner)
    await owned.call('create_draft', {
      collection: 'help',
      locale: 'en',
      slug: 'launch',
      markdown: post('Launch'),
    })
    const issued = await granted({ collections: ['help'], paths: ['launch'] })
    const agent = agentWith(server, issued.token)

    const inside = await agent.call('create_draft', {
      collection: 'help',
      locale: 'en',
      slug: 'checklist',
      parent: 'launch',
      markdown: post('Checklist'),
      idempotencyKey: 'granted-checklist',
    })
    const elsewhere = await agent.call('create_draft', {
      collection: 'help',
      locale: 'en',
      slug: 'launches',
      markdown: post('Launches'),
    })
    const blog = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'granted-post',
      markdown: post('Granted'),
    })
    const receipt = await owned.call('get_operation', { key: 'granted-checklist' })

    expect([issued.status, inside.output['outcome']]).toEqual([201, 'saved'])
    expect([elsewhere.output['code'], blog.output['code']]).toEqual([
      'insufficient_scope',
      'insufficient_scope',
    ])
    expect(receipt.output['operation']).toMatchObject({
      grant: issued.grant,
      onBehalfOf: issued.admin.userId,
    })
  })

  it('answers over_budget past its revisions, with what it used, and list_grants shows the usage', async () => {
    const issued = await granted({ collections: ['blog'], budget: { revisions: 2 } })
    const agent = agentWith(server, issued.token)
    const write = (slug: string) =>
      agent.call('create_draft', {
        collection: 'blog',
        locale: 'en',
        slug,
        markdown: post(slug),
      })

    const answers = [
      await write('budget-one'),
      await write('budget-two'),
      await write('budget-three'),
    ]
    const listed = await agent.call('list_grants', {})

    expect(answers.map(({ output }) => output['outcome'] ?? output['code'])).toEqual([
      'saved',
      'saved',
      'over_budget',
    ])
    expect(answers[2]?.output['message']).toBe(
      `The grant ${issued.grant} used 2 of its 2 revisions: 0 left, and this change needs more.`,
    )
    expect(field(listed.output, 'grants')).toMatchObject([
      { id: issued.grant, usage: { revisions: { used: 2, limit: 2 } } },
    ])
  })

  it('reads over both MCP profiles and /v1/ops only the entries of its collections and paths, and the ChangeSets of its agent that hold nothing else', async () => {
    const owned = agentWith(server, owner)
    const id = crypto.randomUUID().slice(0, 8)
    const opened = await owned.call('create_changeset', { title: `Unrelated ${id}` })
    const unrelated = String(field(opened.output, 'changeset', 'id'))
    await owned.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: `hidden-${id}`,
      markdown: post('Hidden'),
      changeset: unrelated,
    })
    const helping = await owned.call('create_changeset', { title: `Help of a person ${id}` })
    const theirs = String(field(helping.output, 'changeset', 'id'))
    await owned.call('create_draft', {
      collection: 'help',
      locale: 'en',
      slug: `theirs-${id}`,
      markdown: post('Theirs'),
      changeset: theirs,
    })
    const drafted = await owned.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: `unpublished-${id}`,
      markdown: post('Unpublished'),
    })
    const draft = String(field(drafted.output, 'entry', 'id'))
    await publishDirectly(owned, `harbor-${id}`, 'Bounded harbor')
    const outcome = (answer: { output: Record<string, unknown> }) =>
      answer.output['outcome'] ?? answer.output['code']
    const readsOf = async (token: string) => {
      const agent = agentWith(server, token)
      const editorial = agentWith(server, token, '/mcp/editorial')
      const own = String(
        field((await agent.call('create_changeset', { title: 'Own' })).output, 'changeset', 'id'),
      )
      const helped = await agent.call('create_draft', {
        collection: 'help',
        locale: 'en',
        slug: `own-${crypto.randomUUID().slice(0, 8)}`,
        markdown: post('Own'),
      })
      const listed = field((await agent.call('list_changesets', {})).output, 'changesets')
      const ids = Array.isArray(listed) ? listed.map((one) => field(one, 'id')) : []
      const operations = field((await agent.call('list_operations', {})).output, 'operations')
      const found = field(
        (await agent.call('search', { query: 'Bounded harbor', mode: 'fulltext' })).output,
        'results',
      )
      const read = field(
        (
          await editorial.call('read_site', {
            reads: [
              { kind: 'entry', collection: 'blog', locale: 'en', slug: `unpublished-${id}` },
              { kind: 'revisions', id: String(field(helped.output, 'entry', 'id')) },
            ],
          })
        ).output,
        'results',
      )
      return {
        mcp: [
          outcome(
            await agent.call('get_entry', {
              collection: 'blog',
              locale: 'en',
              slug: `unpublished-${id}`,
            }),
          ),
          outcome(await agent.call('list_entries', { collection: 'blog' })),
          outcome(await agent.call('list_revisions', { id: draft })),
          outcome(await agent.call('get_changeset', { id: unrelated })),
          outcome(await agent.call('get_changeset', { id: theirs })),
          outcome(await agent.call('get_changeset', { id: own })),
          outcome(await agent.call('list_assets', {})),
          outcome(await agent.call('preview_entry', { id: draft, idempotencyKey: `see-${id}` })),
        ],
        changesets: [ids.includes(unrelated), ids.includes(own)],
        grants: [
          ...new Set(Array.isArray(operations) ? operations.map((one) => field(one, 'grant')) : []),
        ].includes(null),
        found: Array.isArray(found) ? found.length : 0,
        editorial: Array.isArray(read) ? read.map((one) => field(one, 'outcome')) : [],
        ops: [
          await statusOver(token, 'get_entry', {
            collection: 'blog',
            locale: 'en',
            slug: `unpublished-${id}`,
          }),
          await statusOver(token, 'get_changeset', { id: unrelated }),
          await statusOver(token, 'list_evidence', { changeset: unrelated }),
        ],
      }
    }

    const bounded = await readsOf((await granted({ collections: ['help'] })).token)
    const unbounded = await readsOf((await granted({})).token)

    expect(bounded).toEqual({
      mcp: [
        'insufficient_scope',
        'insufficient_scope',
        'insufficient_scope',
        'insufficient_scope',
        'insufficient_scope',
        'ok',
        'insufficient_scope',
        'insufficient_scope',
      ],
      changesets: [false, true],
      grants: false,
      found: 0,
      editorial: ['error', 'ok'],
      ops: [403, 403, 403],
    })
    expect(unbounded).toEqual({
      mcp: ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok'],
      changesets: [true, true],
      grants: true,
      found: 1,
      editorial: ['ok', 'ok'],
      ops: [200, 200, 200],
    })
  })

  it('reads the site over the read API only when bound to no collection or path', async () => {
    const collections = await granted({ collections: ['help'] })
    const paths = await granted({ paths: ['launch'] })
    const unbound = await granted({})
    const read = async (token: string, route: string) =>
      (
        await server.fetch(`${HOLLWARE_URL}${route}`, {
          headers: { authorization: `Bearer ${token}` },
        })
      ).status
    const uploaded = await agentWith(server, owner).call('upload_asset', {
      filename: 'launch.pdf',
      alt: 'Launch',
      data: btoa('%PDF-1.7\n% launch\n%%EOF\n'),
    })
    const routes = [
      '/v1/site',
      '/v1/blog',
      '/v1/help',
      '/v1/search?q=launch',
      `/v1/assets/${String(field(uploaded.output, 'asset', 'id'))}/original`,
    ]
    const readAll = (token: string) => Promise.all(routes.map((route) => read(token, route)))

    const answers = {
      collections: await readAll(collections.token),
      paths: await readAll(paths.token),
      unbound: await readAll(unbound.token),
    }

    expect(answers).toEqual({
      collections: [403, 403, 403, 403, 403],
      paths: [403, 403, 403, 403, 403],
      unbound: [200, 200, 200, 200, 200],
    })
  })

  it('writes nothing once the person revokes it', async () => {
    const issued = await granted({ collections: ['blog'] })
    const before = await statusOver(issued.token, 'create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'before-revoking',
      markdown: post('Before'),
    })

    const revoked: unknown = await (
      await issued.admin.call('/v1/ops/revoke_grant', { id: issued.grant })
    ).json()
    const after = await statusOver(issued.token, 'create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'after-revoking',
      markdown: post('After'),
    })

    expect([before, field(revoked, 'outcome'), after]).toEqual([200, 'revoked', 401])
  })
})
