import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { signInToAdmin } from '../../../apps/playground/test/harness/support.ts'
import { HOLLWARE_URL } from '../../../apps/playground/test/harness/workers.ts'
import {
  agentWith,
  createPlaygroundHarness,
  migrate,
  seedOwnerToken,
} from '../v0.1/support/harness.ts'
import { field } from '../v2.0/support/site.ts'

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

  it('takes no collections or paths, writes any entry but no ChangeSet of another, and each receipt names it on behalf of the person who issued it', async () => {
    const owned = agentWith(server, owner)
    const opened = await owned.call('create_changeset', { title: 'Of a person' })
    const theirs = String(field(opened.output, 'changeset', 'id'))
    const bounded = await Promise.all([
      granted({ collections: ['help'] }),
      granted({ paths: ['launch'] }),
    ])
    const issued = await granted({})
    const agent = agentWith(server, issued.token)

    const help = await agent.call('create_draft', {
      collection: 'help',
      locale: 'en',
      slug: 'checklist',
      markdown: post('Checklist'),
      idempotencyKey: 'granted-checklist',
    })
    const blog = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'granted-post',
      markdown: post('Granted'),
    })
    const abandoned = await agent.call('abandon_changeset', { id: theirs })
    const receipt = await owned.call('get_operation', { key: 'granted-checklist' })

    expect(bounded.map(({ status }) => status)).toEqual([400, 400])
    expect([issued.status, help.output['outcome'], blog.output['outcome']]).toEqual([
      201,
      'saved',
      'saved',
    ])
    expect(abandoned.output['code']).toBe('insufficient_scope')
    expect(receipt.output['operation']).toMatchObject({
      grant: issued.grant,
      onBehalfOf: issued.admin.userId,
    })
  })

  it('answers over_budget past its revisions, with what it used, and list_grants shows the usage', async () => {
    const issued = await granted({ budget: { revisions: 2 } })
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

  it('writes nothing once the person revokes it', async () => {
    const issued = await granted({})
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
