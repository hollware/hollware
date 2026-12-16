import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { signInToAdmin } from '../../../apps/playground/test/harness/support.ts'
import { HOLLWARE_URL } from '../../../apps/playground/test/harness/workers.ts'
import {
  agentWith,
  createPlaygroundHarness,
  migrate,
  seedOwnerToken,
} from '../v0.1/support/harness.ts'
import { field, post, publishDirectly } from '../v2.0/support/site.ts'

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

const firstItem = (output: Record<string, unknown>): unknown => {
  const items = output['items']
  return Array.isArray(items) ? items[0] : undefined
}

const outcomeOf = (output: Record<string, unknown>) => output['outcome'] ?? output['code']

async function waiting(title: string) {
  const author = agentWith(server, owner)
  const opened = await author.call('create_changeset', { title })
  const changeset = String(field(opened.output, 'changeset', 'id'))
  const slug = `evidence-${crypto.randomUUID().slice(0, 8)}`
  const saved = await author.call('create_draft', {
    collection: 'blog',
    locale: 'en',
    slug,
    markdown: post(title, slug),
    changeset,
  })
  await author.call('request_review', { changeset })
  const read = await author.call('get_changeset', { id: changeset })
  return {
    author,
    changeset,
    slug,
    entry: String(field(saved.output, 'entry', 'id')),
    revision: String(field(firstItem(read.output), 'revision')),
  }
}

async function reviewGrant(changeset: string) {
  const admin = await signInToAdmin(server, 'owner')
  const agent = field(
    await (
      await admin.call('/v1/admin/agents', { name: `reviewer-${crypto.randomUUID().slice(0, 8)}` })
    ).json(),
    'id',
  )
  const response = await admin.call(`/v1/admin/changesets/${changeset}/review-grants`, { agent })
  const issued: unknown = await response.json()
  return {
    admin,
    status: response.status,
    grant: String(field(issued, 'grant', 'id')),
    reviewer: agentWith(server, String(field(issued, 'token'))),
    token: String(field(issued, 'token')),
  }
}

async function snapshotOf(changeset: string) {
  const read = await agentWith(server, owner).call('get_changeset', { id: changeset })
  return String(field(read.output, 'evidence', 'snapshot'))
}

async function toolsOf(token: string) {
  const response = await server.fetch(`${HOLLWARE_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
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
  return Array.isArray(tools) ? tools.map((tool) => field(tool, 'name')) : []
}

async function statusOver(token: string, name: string, args: Record<string, unknown>) {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  return response.status
}

async function readStatus(token: string, path: string) {
  const response = await server.fetch(`${HOLLWARE_URL}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  return response.status
}

describe('AC-2.2-13: a person grants an agent the review of one ChangeSet, and nothing else', () => {
  it('lists and reaches only the reads and evidence of that ChangeSet, and ends once the ChangeSet changes', async () => {
    const { author, changeset, entry, revision, slug } = await waiting('Reviewed alone')
    const other = await waiting('Not reviewed')
    const { status, reviewer, token } = await reviewGrant(changeset)

    const tools = await toolsOf(token)
    const read = await reviewer.call('get_changeset', { id: changeset })
    const refused = await Promise.all([
      statusOver(token, 'get_changeset', { id: other.changeset }),
      statusOver(token, 'list_evidence', { changeset: other.changeset }),
      statusOver(token, 'list_entries', { collection: 'blog' }),
      statusOver(token, 'update_draft', {
        id: entry,
        version: 1,
        markdown: post('Reviewed alone', slug, 'Rewritten.'),
        changeset,
      }),
    ])
    await author.call('update_draft', {
      id: entry,
      version: 1,
      markdown: post('Reviewed alone', slug, 'Changed by its author.'),
      changeset,
    })
    const after = await statusOver(token, 'get_changeset', { id: changeset })

    expect(status).toBe(201)
    expect(tools).toEqual(['get_changeset', 'list_evidence', 'record_evidence'])
    expect([outcomeOf(read.output), field(firstItem(read.output), 'revision')]).toEqual([
      'ok',
      revision,
    ])
    expect(refused).toEqual([403, 403, 403, 403])
    expect(after).toBe(401)
  })

  it('reads nothing of the site over the read API, which the owner reads', async () => {
    const { author, changeset, slug } = await waiting('Read over HTTP')
    await publishDirectly(author, `${slug}-live`, 'Live')
    const uploaded = await author.call('upload_asset', {
      filename: 'reviewed.pdf',
      alt: 'Reviewed',
      data: btoa('%PDF-1.7\n% reviewed\n%%EOF\n'),
    })
    const { token } = await reviewGrant(changeset)
    const paths = [
      `/v1/assets/${String(field(uploaded.output, 'asset', 'id'))}/original`,
      '/v1/site',
      '/v1/blog',
      `/v1/blog/en/${slug}-live`,
      `/v1/resolve?path=/en/blog/${slug}-live/`,
      '/v1/search?q=Live',
      '/v1/blog/navigation',
      '/v1/redirects',
    ]

    const reviewer = await Promise.all(paths.map((path) => readStatus(token, path)))
    const site = await Promise.all(paths.map((path) => readStatus(owner, path)))

    expect(reviewer).toEqual([403, 403, 403, 403, 403, 403, 403, 403])
    expect(site).toEqual([200, 200, 200, 200, 200, 200, 200, 200])
  })
})

describe('AC-2.2-14: evidence names the producer its credential proves, independent only of who never changed the ChangeSet', () => {
  it('names the grant and the person it acted for, and is independent for a reviewer, not for the author', async () => {
    const { author, changeset, entry, revision } = await waiting('Checked by two')
    const { admin, grant, reviewer } = await reviewGrant(changeset)
    const record = async (by: typeof author, key: string) =>
      by.call('record_evidence', {
        idempotencyKey: key,
        changeset,
        snapshot: await snapshotOf(changeset),
        check: 'links',
        verdict: 'pass',
        coverage: [{ entry, revision }],
      })

    const checked = await record(reviewer, 'reviewer-checks')
    const own = await record(author, 'author-checks')

    expect(field(checked.output, 'evidence', 'producer')).toMatchObject({
      kind: 'agent',
      grant,
      onBehalfOf: admin.userId,
      independent: true,
    })
    expect(field(own.output, 'evidence', 'producer')).toMatchObject({
      grant: null,
      independent: false,
    })
  })
})

describe('AC-2.2-15: evidence only informs the person who decides', () => {
  it('approves, activates and publishes nothing, however it reads', async () => {
    const { author, changeset, entry, revision, slug } = await waiting('Passed but waiting')
    const { reviewer } = await reviewGrant(changeset)

    const recorded = await reviewer.call('record_evidence', {
      changeset,
      snapshot: await snapshotOf(changeset),
      check: 'reviewer',
      verdict: 'pass',
      coverage: [{ entry, revision }],
    })
    const read = await author.call('get_changeset', { id: changeset })
    const live = await author.call('get_entry', { collection: 'blog', locale: 'en', slug })

    expect(outcomeOf(recorded.output)).toBe('recorded')
    expect([
      field(read.output, 'changeset', 'status'),
      field(read.output, 'review', 'status'),
      read.output['approval'],
      field(read.output, 'evidence', 'current'),
    ]).toEqual(['open', 'pending', null, 1])
    expect(field(live.output, 'entry', 'status')).not.toBe('published')
  })
})

describe('AC-2.2-16: evidence goes stale once what it was recorded on moves, and nothing makes it current again', () => {
  it('is stale once the ChangeSet changes or its grant is revoked, and a stale snapshot records nothing', async () => {
    const edited = await waiting('Edited after its check')
    const revoked = await waiting('Its grant revoked')
    const first = await reviewGrant(edited.changeset)
    const second = await reviewGrant(revoked.changeset)
    const check = async (grant: typeof first, set: typeof edited, key: string, snapshot?: string) =>
      grant.reviewer.call('record_evidence', {
        idempotencyKey: key,
        changeset: set.changeset,
        snapshot: snapshot ?? (await snapshotOf(set.changeset)),
        check: 'links',
        verdict: 'pass',
        coverage: [{ entry: set.entry, revision: set.revision }],
      })
    const old = await snapshotOf(edited.changeset)
    await check(first, edited, 'edited-checks')
    await check(second, revoked, 'revoked-checks')

    await edited.author.call('update_draft', {
      id: edited.entry,
      version: 1,
      markdown: post('Edited after its check', edited.slug, 'Edited.'),
      changeset: edited.changeset,
    })
    await second.admin.call('/v1/ops/revoke_grant', { id: second.grant })
    const late = await edited.author.call('record_evidence', {
      changeset: edited.changeset,
      snapshot: old,
      check: 'links',
      verdict: 'pass',
      coverage: [{ entry: edited.entry, revision: edited.revision }],
    })
    const listed = async (changeset: string, includeStale: boolean) =>
      field(
        (await edited.author.call('list_evidence', { changeset, includeStale })).output,
        'evidence',
      )

    expect(outcomeOf(late.output)).toBe('stale')
    expect(await listed(edited.changeset, false)).toEqual([])
    expect(await listed(edited.changeset, true)).toMatchObject([
      { state: 'stale', staleBecause: 'changed' },
    ])
    expect(await listed(revoked.changeset, true)).toMatchObject([
      { state: 'stale', staleBecause: 'trust_revoked' },
    ])
  })
})
