import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'

import { handlers } from '../../src/ops/index.ts'
import { rpc } from '../mcp/support.ts'
import { adminPerson, call } from './admin-session.ts'
import { boot, CONFIG, type Booted } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })

interface Answer {
  readonly status: number
  readonly body: Record<string, unknown>
}

async function send(worker: Booted, token: string, path: string, input: unknown): Promise<Answer> {
  const response = await call(worker, token, path, input)
  return { status: response.status, body: await response.json<Record<string, unknown>>() }
}

const op = (worker: Booted, token: string, name: string, input: unknown) =>
  send(worker, token, `/v1/ops/${name}`, input)

const codeOf = ({ status, body }: Answer) => [status, body['outcome'] ?? body['code']]

async function world(config = CONFIG) {
  const worker = boot({ handlers, config })
  const owner = await adminPerson(worker, 'owner')
  const agent = (
    await send(worker, owner.access, '/v1/admin/agents', {
      name: `reviewer-${crypto.randomUUID().slice(0, 8)}`,
    })
  ).body['id']
  if (typeof agent !== 'string') throw new Error('no agent')
  const open = async (title: string) => {
    const made = await op(worker, owner.token, 'create_changeset', { title })
    const id = String(Reflect.get(Object(made.body['changeset']), 'id'))
    const saved = await op(worker, owner.token, 'create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: `launch-${crypto.randomUUID().slice(0, 8)}`,
      markdown: '---\ntitle: Launch\n---\n\nIt ships.\n',
      changeset: id,
    })
    const entry = Reflect.get(Object(saved.body['entry']), 'id')
    return { id, entry: String(entry) }
  }
  const ask = (changeset: string) => op(worker, owner.token, 'request_review', { changeset })
  const issue = (access: string, changeset: string, body: Record<string, unknown> = { agent }) =>
    send(worker, access, `/v1/admin/changesets/${changeset}/review-grants`, body)
  return { worker, owner, agent, open, ask, issue }
}

describe('a grant a person issues an agent to review one ChangeSet', () => {
  it('is issued by an owner for an agent of the site, once the ChangeSet waits for review at its generation', async () => {
    const { worker, owner, agent, open, ask, issue } = await world()
    const editor = await adminPerson(worker, 'editor')
    const { id } = await open('Launch')

    const early = await issue(owner.access, id)
    await ask(id)
    const byEditor = await issue(editor.access, id)
    const toPerson = await issue(owner.access, id, { agent: editor.userId })
    const missing = await issue(owner.access, 'chs_01M9PRVZEPNMS2XMNAQMBC5N60')
    const issued = await issue(owner.access, id)
    const row = await env.DB.prepare(
      'SELECT kind, changeset_id, generation, scopes FROM agent_grants WHERE user_id = ?1',
    )
      .bind(agent)
      .first()

    expect([early, byEditor, toPerson, missing].map(codeOf)).toEqual([
      [404, 'not_found'],
      [403, 'insufficient_scope'],
      [404, 'not_found'],
      [404, 'not_found'],
    ])
    expect(issued.status).toBe(201)
    expect(issued.body['token']).toMatch(/^hw_agt_/)
    expect(issued.body['grant']).toMatchObject({
      kind: 'changeset_review',
      changeset: id,
      agentId: agent,
      issuedBy: owner.userId,
      scopes: ['content:read', 'review:read', 'review:comment'],
    })
    expect(row).toEqual({
      kind: 'changeset_review',
      changeset_id: id,
      generation: 1,
      scopes: '["content:read","review:read","review:comment"]',
    })
  })

  it('is refused to a person who did not sign in as auth.decideWith asks', async () => {
    const { worker, open, ask, issue } = await world({
      ...CONFIG,
      auth: { decideWith: ['passkey'] },
    })
    const federated = await adminPerson(worker, 'owner', [], 'google')
    const { id } = await open('Launch')
    await ask(id)

    expect(codeOf(await issue(federated.access, id))).toEqual([403, 'insufficient_scope'])
  })

  it('lists, reads and records evidence on its ChangeSet only, and ends once the ChangeSet moves', async () => {
    const { worker, owner, open, ask, issue } = await world()
    const { id, entry } = await open('Launch')
    const other = await open('Other')
    await ask(id)
    const token = String((await issue(owner.access, id)).body['token'])

    const tools = await rpc(worker.endpoint(token), 'modern', 'tools/list')
    const read = await op(worker, token, 'get_changeset', { id })
    const snapshot = Reflect.get(Object(read.body['evidence']), 'snapshot')
    const items = read.body['items']
    const revision = Array.isArray(items) ? Reflect.get(Object(items[0]), 'revision') : null
    const recorded = await op(worker, token, 'record_evidence', {
      idempotencyKey: 'links-1',
      changeset: id,
      snapshot,
      check: 'links',
      verdict: 'pass',
      coverage: [{ entry, revision }],
    })
    const refused = await Promise.all([
      op(worker, token, 'get_changeset', { id: other.id }),
      op(worker, token, 'list_evidence', { changeset: other.id }),
      op(worker, token, 'list_entries', { collection: 'blog' }),
      op(worker, token, 'comment_review', { id: 'rvw_01M9PRVZEPNMS2XMNAQMBC5N60', body: 'Hi.' }),
    ])
    await op(worker, owner.token, 'update_draft', {
      id: entry,
      version: 1,
      markdown: '---\ntitle: Launch\n---\n\nIt ships today.\n',
      changeset: id,
    })
    const moved = await op(worker, token, 'get_changeset', { id })
    const stalePending = await issue(owner.access, id)

    const listed: unknown = Reflect.get(tools.result, 'tools')
    expect(
      (Array.isArray(listed) ? listed : []).map((tool: unknown) =>
        Reflect.get(Object(tool), 'name'),
      ),
    ).toEqual(['get_changeset', 'list_evidence', 'record_evidence'])
    expect(codeOf(read)).toEqual([200, 'ok'])
    expect(codeOf(recorded)).toEqual([200, 'recorded'])
    expect(Reflect.get(Object(recorded.body['evidence']), 'producer')).toMatchObject({
      kind: 'agent',
      onBehalfOf: owner.userId,
      independent: false,
    })
    expect(refused.map(codeOf)).toEqual([
      [403, 'insufficient_scope'],
      [403, 'insufficient_scope'],
      [403, 'insufficient_scope'],
      [403, 'insufficient_scope'],
    ])
    expect(moved.status).toBe(401)
    expect(codeOf(stalePending)).toEqual([404, 'not_found'])
  })

  it('ends once the person who decides sends the ChangeSet back', async () => {
    const { worker, owner, open, ask, issue } = await world()
    const { id } = await open('Launch')
    const asked = await ask(id)
    const token = String((await issue(owner.access, id)).body['token'])
    const review = String(Reflect.get(Object(asked.body['changesetReview']), 'id'))

    const before = await op(worker, token, 'get_changeset', { id })
    await op(worker, owner.access, 'request_changes', { id: review, note: 'Shorter.' })
    const after = await op(worker, token, 'get_changeset', { id })

    expect([before.status, after.status]).toEqual([200, 401])
  })
})
