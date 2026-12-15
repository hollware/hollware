import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { signInToAdmin } from '../../../apps/playground/test/harness/support.ts'
import {
  agentWith,
  createPlaygroundHarness,
  inSiteStore,
  migrate,
  seedOwnerToken,
  SITE_KEY,
} from '../v0.1/support/harness.ts'
import { field } from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()

const AT = '2026-12-14T10:00:00.000Z'

const COUNT = (n: number) =>
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})`

let owner = ''

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  owner = await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

describe('AC-2.2-10: each hard limit answers limit_reached, and a site over one keeps working without growing', () => {
  it('keeps 200 ChangeSets open, and lets one close to make room', async () => {
    const agent = agentWith(server, owner)
    const opened = await agent.call('create_changeset', { title: 'First' })
    const actor = await inSiteStore(server, SITE_KEY, [
      {
        query: 'SELECT actor_user_id AS id FROM changesets WHERE id = ?1',
        params: [field(opened.output, 'changeset', 'id')],
      },
    ])
    await inSiteStore(server, SITE_KEY, [
      {
        query: `${COUNT(199)} INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at)
          SELECT printf('chs_01M9XGG2NCAWAR4TAY1ZC3%04d', i), ?1, 'Open', 'open', 'token', ?2, ?3, ?3 FROM n`,
        params: [SITE_KEY, actor[0]?.[0]?.['id'], AT],
      },
    ])

    const refused = await agent.call('create_changeset', { title: 'One too many' })
    const closed = await agent.call('abandon_changeset', { id: 'chs_01M9XGG2NCAWAR4TAY1ZC30001' })
    const made = await agent.call('create_changeset', { title: 'With room' })

    expect(refused).toMatchObject({
      isError: true,
      output: {
        code: 'limit_reached',
        message: 'A site keeps at most 200 ChangeSets open.',
      },
    })
    expect(closed.output['outcome']).toBe('abandoned')
    expect(field(made.output, 'changeset', 'status')).toBe('open')
  })

  it('keeps a ChangeSet at 1,000 entries', async () => {
    const agent = agentWith(server, owner)
    await inSiteStore(server, SITE_KEY, [
      {
        query: `UPDATE changesets SET status = 'abandoned', abandoned_at = ?1
          WHERE id LIKE 'chs_01M9XGG2NCAWAR4TAY1ZC3%' AND status = 'open'`,
        params: [AT],
      },
    ])
    const opened = await agent.call('create_changeset', { title: 'Large' })
    const changeset = String(field(opened.output, 'changeset', 'id'))
    await inSiteStore(server, SITE_KEY, [
      {
        query: `${COUNT(1000)} INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev, slug_path, created_at, updated_at)
          SELECT 'ent_LIMIT' || i, ?1, 'blog', 'en', 'limit-' || i, 'draft', 1, 'rev_LIMIT' || i, 'limit-' || i, ?2, ?2 FROM n`,
        params: [SITE_KEY, AT],
      },
      {
        query: `${COUNT(1000)} INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, version, created_at, updated_at)
          SELECT 'csi_LIMIT' || i, ?1, ?2, 'ent_LIMIT' || i, 1, ?3, ?3 FROM n`,
        params: [SITE_KEY, changeset, AT],
      },
    ])

    const refused = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: 'the-thousand-and-first',
      markdown: '---\ntitle: One more\ndate: 2026-12-01\n---\n\nText.\n',
      changeset,
    })

    expect(refused).toMatchObject({
      isError: true,
      output: { code: 'limit_reached', message: 'A ChangeSet holds at most 1000 entries.' },
    })
  })

  it('keeps 50 agents in a site and 50 personal tokens per member, through the admin', async () => {
    const admin = await signInToAdmin(server, 'owner')
    const answered = async (path: string, body?: unknown) => {
      const response = await admin.call(path, body)
      const json: unknown = await response.json()
      return { status: response.status, body: json }
    }
    const agents: { status: number; body: unknown }[] = []
    for (let i = 0; i < 51; i += 1) {
      agents.push(await answered('/v1/admin/agents', { name: `limit-agent-${i}` }))
    }
    const holder = field(agents[0]?.body, 'id')
    const tokens: { status: number; body: unknown }[] = []
    for (let i = 0; i < 51; i += 1) {
      tokens.push(
        await answered('/v1/admin/tokens', {
          label: `Token ${i}`,
          scopes: ['content:read'],
          member: holder,
        }),
      )
    }

    expect(agents.slice(0, 50).map((answer) => answer.status)).toEqual(Array(50).fill(201))
    expect(agents[50]).toMatchObject({
      status: 409,
      body: { code: 'limit_reached', message: 'A site has at most 50 agents.' },
    })
    expect(tokens.slice(0, 50).map((answer) => answer.status)).toEqual(Array(50).fill(201))
    expect(tokens[50]).toMatchObject({ status: 409, body: { code: 'limit_reached' } })
  })

  it('keeps 100 grants active in a site, through the admin', async () => {
    const admin = await signInToAdmin(server, 'owner')
    const agents = field(await (await admin.call('/v1/admin/agents')).json(), 'agents')
    const agent = field(Array.isArray(agents) ? agents[0] : null, 'id')
    await inSiteStore(server, SITE_KEY, [
      {
        query: `${COUNT(99)} INSERT INTO grants (id, site_id, kind, agent_user_id, agent, scopes, expires_at, created_at, updated_at)
          SELECT 'agt_LIMIT' || i, ?1, 'delegation', ?2, 'limit-agent', '[]', '2099-01-01T00:00:00.000Z', ?3, ?3 FROM n`,
        params: [SITE_KEY, agent, new Date().toISOString()],
      },
    ])
    const issue = async () => {
      const response = await admin.call('/v1/admin/grants', { agent, intent: 'One more page' })
      return { status: response.status, body: await response.json() }
    }

    const last = await issue()
    const more = await issue()

    expect(last.status).toBe(201)
    expect(more).toMatchObject({
      status: 409,
      body: { code: 'limit_reached', message: 'A site holds at most 100 active grants.' },
    })
  })
})
