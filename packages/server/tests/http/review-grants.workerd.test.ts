import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'

import { allHandlers } from '../../src/ops/index.ts'
import { rpc } from '../mcp/support.ts'
import { adminPerson, call } from './admin-session.ts'
import { boot, CONFIG, type Booted } from './support.ts'

const handlers = allHandlers()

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

  it('reaches no route of HTTP but its operations, and nothing once its row holds no snapshot', async () => {
    const { worker, owner, agent, open, ask, issue } = await world()
    const { id } = await open('Launch')
    await ask(id)
    const token = String((await issue(owner.access, id)).body['token'])
    const routes = await Promise.all(
      [
        '/v1/site',
        '/v1/assets/ast_01M9PRVZEPNMS2XMNAQMBC5N60/original',
        '/v1/backups/2026-10-13',
      ].map(async (path) => {
        const response = await worker.send(path, { token })
        return [response.status, await response.json<Record<string, unknown>>()]
      }),
    )
    const read = await op(worker, token, 'get_changeset', { id })
    await env.DB.prepare('UPDATE agent_grants SET snapshot = NULL WHERE user_id = ?1')
      .bind(agent)
      .run()
    const unsnapshotted = await worker.send('/v1/ops/get_changeset', {
      method: 'POST',
      token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    })

    const gate = {
      code: 'insufficient_scope',
      message:
        'This grant reviews one ChangeSet over MCP or /v1/ops: get_changeset, list_evidence and record_evidence, and no other route.',
      fix: 'Call those operations with the ChangeSet the grant was issued for.',
    }
    expect(routes).toEqual([
      [403, gate],
      [403, gate],
      [403, gate],
    ])
    expect([codeOf(read), unsnapshotted.status]).toEqual([[200, 'ok'], 401])
  })

  it('reads a ChangeSet that only takes an entry down as reviewed, and is refused once that draft or what the site publishes moves outside it', async () => {
    const { worker, owner, ask, issue } = await world()
    const body = (text: string) => `---\ntitle: Launch\n---\n\n${text}\n`
    const published = async (slug: string) => {
      const made = await op(worker, owner.token, 'create_draft', {
        collection: 'blog',
        locale: 'en',
        slug,
        markdown: body('It ships.'),
      })
      const entry = String(Reflect.get(Object(made.body['entry']), 'id'))
      const live = await op(worker, owner.token, 'publish', { id: entry, version: 1 })
      const version = Reflect.get(Object(live.body['entry']), 'version')
      const saved = await op(worker, owner.token, 'update_draft', {
        id: entry,
        version,
        markdown: body('It ships soon.'),
      })
      return { id: entry, version: Number(Reflect.get(Object(saved.body['entry']), 'version')) }
    }
    const takenDown = async ({ id: entry }: { readonly id: string }) => {
      const made = await op(worker, owner.token, 'create_changeset', { title: 'Down' })
      const id = String(Reflect.get(Object(made.body['changeset']), 'id'))
      await op(worker, owner.token, 'unpublish', { id: entry, changeset: id })
      await ask(id)
      return { id, entry, token: String((await issue(owner.access, id)).body['token']) }
    }
    const drafted = await published(`drafted-${crypto.randomUUID().slice(0, 8)}`)
    const republished = await published(`republished-${crypto.randomUUID().slice(0, 8)}`)
    const draft = await takenDown(drafted)
    const publication = await takenDown(republished)
    const read = (grant: { readonly id: string; readonly entry: string; readonly token: string }) =>
      op(worker, grant.token, 'get_changeset', { id: grant.id, item: grant.entry })
    const shown = (answer: Answer) => {
      const items = answer.body['items']
      return Reflect.get(Array.isArray(items) ? Object(items[0]) : {}, 'published')
    }

    const before = await Promise.all([read(draft), read(publication)])
    await op(worker, owner.token, 'update_draft', { ...drafted, markdown: body('It ships later.') })
    const [edited, kept] = await Promise.all([read(draft), read(publication)])
    await op(worker, owner.token, 'publish', republished)
    const after = await read(publication)
    const pending = await Promise.all(
      [draft.id, publication.id].map((id) => op(worker, owner.token, 'get_changeset', { id })),
    )

    const refusal = (id: string) => [
      403,
      'insufficient_scope',
      `This grant reads the ChangeSet ${id} as it was reviewed, and it has changed since: what it holds, a draft it shows, what the site publishes, its definition or its pending review is no more as it was.`,
    ]
    const told = (answer: Answer) => [answer.status, answer.body['code'], answer.body['message']]
    expect(before.map(codeOf)).toEqual([
      [200, 'ok'],
      [200, 'ok'],
    ])
    expect(before.map(shown)).toEqual([body('It ships.'), body('It ships.')])
    expect(
      pending.map((answer) => [
        Reflect.get(Object(answer.body['review']), 'status'),
        answer.body['hash'],
      ]),
    ).toEqual(before.map((answer) => ['pending', answer.body['hash']]))
    expect([told(edited), codeOf(kept)]).toEqual([refusal(draft.id), [200, 'ok']])
    expect(told(after)).toEqual(refusal(publication.id))
  })

  it('is refused while the ChangeSet is no more as its pending review asked, and says to resolve it and ask again', async () => {
    const { worker, owner, ask, issue } = await world()
    const recipe = async (node: Record<string, unknown>) => {
      const made = await op(worker, owner.token, 'create_changeset', { title: 'Landing' })
      const id = String(Reflect.get(Object(made.body['changeset']), 'id'))
      await op(worker, owner.token, 'set_recipe', {
        changeset: id,
        name: 'landing',
        revision: 0,
        label: { en: 'Landing' },
        nodes: [{ depth: 0, ...node }],
      })
      return id
    }
    const mine = await recipe({ kind: 'slot', bind: { body: true } })
    const theirs = await recipe({ kind: 'spacer', props: { size: 'xl' } })
    await ask(mine)
    const asked = await ask(theirs)
    const read = await op(worker, owner.token, 'get_changeset', { id: theirs })
    const generation = Reflect.get(Object(read.body['changeset']), 'generation')
    const approved = await op(worker, owner.access, 'approve_review', {
      id: Reflect.get(Object(asked.body['changesetReview']), 'id'),
      seen: { generation, hash: read.body['hash'], base: read.body['base'] },
    })
    const activated = await op(worker, owner.access, 'activate_changeset', {
      id: theirs,
      generation,
    })

    const stale = await issue(owner.access, mine)
    const live = await op(worker, owner.token, 'get_recipe', { name: 'landing' })
    const held = await op(worker, owner.token, 'get_recipe', { name: 'landing', changeset: mine })
    const resolved = await op(worker, owner.token, 'set_recipe', {
      changeset: mine,
      name: 'landing',
      revision: Reflect.get(Object(live.body['recipe']), 'revision'),
      proposal: Reflect.get(Object(held.body['recipe']), 'revision'),
      label: { en: 'Landing' },
      nodes: [{ depth: 0, kind: 'slot', bind: { body: true } }],
    })
    const again = await ask(mine)
    const issued = await issue(owner.access, mine)
    const reads = await op(worker, String(issued.body['token']), 'get_changeset', { id: mine })

    expect([codeOf(approved), activated.status]).toEqual([[200, 'approved'], 200])
    expect([
      codeOf(resolved),
      codeOf(again),
      issued.status,
      codeOf(reads),
      Reflect.get(Object(Object(reads.body['recipes'])[0]), 'stale'),
    ]).toEqual([[200, 'recorded'], [200, 'pending_review'], 201, [200, 'ok'], false])
    expect(stale).toEqual({
      status: 409,
      body: {
        code: 'conflict',
        message: `The ChangeSet ${mine} is no more as its pending review asked: a block type, recipe or layout it changes moved live since, or what it holds changed.`,
        fix: 'Resolve the stale definition: call set_block_type, set_recipe or set_layout in the ChangeSet again with revision, the one that is live now, and proposal, the one the ChangeSet has, which takes what is live as its base. Then request the review again, and issue the grant.',
      },
    })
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
