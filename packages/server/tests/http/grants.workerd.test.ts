import { defineCollection, defineConfig, newId } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { D1Like } from '../../src/db/d1.ts'
import { handlers } from '../../src/ops/index.ts'
import { siteDb } from '../../src/site/content.ts'
import { seedToken } from '../auth/support.ts'
import { adminPerson, call } from './admin-session.ts'
import { boot, NOW, SITE_KEY, type Booted } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })

const CONFIG = defineConfig({
  sites: {
    [SITE_KEY]: {
      locales: ['en', 'es'],
      defaultLocale: 'en',
      collections: {
        blog: defineCollection({
          schema: z.object({ title: z.string().min(1) }),
          routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
        }),
        guides: defineCollection({
          schema: z.object({ title: z.string().min(1) }),
          routes: { en: '/guides/:slug/', es: '/es/guides/:slug/' },
          nesting: { maxDepth: 3 },
        }),
      },
    },
  },
})

const markdown = (title: string, body = 'Body.') => `---\ntitle: ${title}\n---\n\n${body}\n`

interface Answer {
  readonly status: number
  readonly body: Record<string, unknown>
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json<Record<string, unknown>>() }
}

function op(worker: Booted, token: string, name: string, input: unknown): Promise<Answer> {
  return worker
    .send(`/v1/ops/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      token,
    })
    .then(answer)
}

function idOf(saved: Answer): { id: string; version: number } {
  const entry = saved.body['entry']
  const id = typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'id') : null
  const version = typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'version') : null
  if (typeof id !== 'string' || typeof version !== 'number') throw new Error(JSON.stringify(saved))
  return { id, version }
}

async function world() {
  const worker = boot({ handlers, config: CONFIG })
  const owner = await adminPerson(worker, 'owner')
  const agentNamed = async () =>
    (
      await (
        await call(worker, owner.access, '/v1/admin/agents', {
          name: `agent-${crypto.randomUUID().slice(0, 8)}`,
        })
      ).json<{ id: string; name: string }>()
    ).id
  const issue = async (access: string, body: Record<string, unknown>) =>
    answer(
      await call(worker, access, '/v1/admin/grants', {
        intent: 'Translate the docs of the guides',
        ...body,
      }),
    )
  const tokenOf = (issued: Answer) => {
    const token = issued.body['token']
    if (typeof token !== 'string') throw new Error(JSON.stringify(issued))
    return token
  }
  const grantOf = (issued: Answer) => {
    const grant = issued.body['grant']
    const id = typeof grant === 'object' && grant !== null ? Reflect.get(grant, 'id') : null
    if (typeof id !== 'string') throw new Error(JSON.stringify(issued))
    return id
  }
  const tag = crypto.randomUUID().slice(0, 8)
  const slug = (name: string) => `${name}-${tag}`
  const root = slug('docs')
  const docs = idOf(
    await op(worker, owner.token, 'create_draft', {
      collection: 'guides',
      locale: 'en',
      slug: root,
      markdown: markdown('Docs'),
    }),
  )
  return { worker, owner, agentNamed, issue, tokenOf, grantOf, docs, root, slug }
}

async function usageOf(worker: Booted, token: string) {
  const listed = await op(worker, token, 'list_grants', {})
  const grants = listed.body['grants']
  return Array.isArray(grants) ? Reflect.get(grants[0], 'usage') : listed
}

describe('a grant a person issues to an agent from the admin', () => {
  it('holds the entry scopes the person, the role of the agent and the ceiling all allow, for 24 hours unless asked, and refuses what it cannot hold', async () => {
    const { worker, owner, agentNamed, issue } = await world()
    const agent = await agentNamed()
    const editor = await adminPerson(worker, 'editor')
    const reviewer = await adminPerson(worker, 'reviewer')
    const reviewing = await agentNamed()
    await env.DB.prepare("UPDATE members SET role = 'reviewer' WHERE user_id = ?1")
      .bind(reviewing)
      .run()

    const issued = await issue(editor.access, {
      agent,
      scopes: ['content:read', 'entries:write'],
      budget: { revisions: 20 },
    })
    const refusals = await Promise.all([
      issue(reviewer.access, { agent }),
      issue(owner.access, { agent: reviewing }),
      issue(owner.access, { agent, scopes: ['content:publish'] }),
      issue(owner.access, { agent, scopes: ['media:write'] }),
      issue(owner.access, { agent: owner.userId }),
      issue(owner.access, { agent, intent: 'x'.repeat(501) }),
      issue(owner.access, { agent, intent: '   ' }),
      issue(owner.access, { agent, expiresAt: '2026-11-12T12:00:00.001Z' }),
      issue(owner.access, { agent, expiresAt: NOW }),
      issue(owner.access, { agent, budget: { bytes: 0 } }),
    ])
    const longest = await issue(owner.access, { agent, expiresAt: '2026-11-12T12:00:00.000Z' })

    expect(issued.status).toBe(201)
    expect(issued.body['token']).toMatch(/^hw_agt_/)
    expect(issued.body['grant']).toMatchObject({
      kind: 'delegation',
      agentId: agent,
      issuedBy: editor.userId,
      intent: 'Translate the docs of the guides',
      scopes: ['content:read', 'review:read', 'entries:write'],
      expiresAt: '2026-10-14T12:00:00.000Z',
      state: 'active',
      usage: {
        operations: { used: 0, limit: null },
        revisions: { used: 0, limit: 20 },
        bytes: { used: 0, limit: null },
      },
    })
    expect(refusals.map(({ status, body }) => [status, body['code']])).toEqual([
      [403, 'insufficient_scope'],
      [403, 'insufficient_scope'],
      [400, 'invalid_input'],
      [400, 'invalid_input'],
      [404, 'not_found'],
      [400, 'invalid_input'],
      [400, 'invalid_input'],
      [400, 'invalid_input'],
      [400, 'invalid_input'],
      [400, 'invalid_input'],
    ])
    expect([longest.status, Reflect.get(Object(longest.body['grant']), 'expiresAt')]).toEqual([
      201,
      '2026-11-12T12:00:00.000Z',
    ])
  })

  it('refuses a grant bounded by collections, paths or locales, as it reaches the whole site, and issues nothing', async () => {
    const { worker, owner, agentNamed, issue } = await world()
    const agent = await agentNamed()

    const refused = await Promise.all([
      issue(owner.access, { agent, collections: ['guides'] }),
      issue(owner.access, { agent, paths: ['docs'] }),
      issue(owner.access, { agent, collections: ['blog'], locales: ['es'] }),
    ])
    const listed = await op(worker, owner.token, 'list_grants', { state: 'all' })
    const theirs = (Array.isArray(listed.body['grants']) ? listed.body['grants'] : []).filter(
      (grant) => Reflect.get(grant, 'agentId') === agent,
    )

    expect([
      refused.map(({ status, body }) => [status, body['code'], body['message']]),
      theirs,
    ]).toEqual([
      [
        [
          400,
          'invalid_input',
          'A grant reaches the whole site within its scopes: it takes no collections.',
        ],
        [
          400,
          'invalid_input',
          'A grant reaches the whole site within its scopes: it takes no paths.',
        ],
        [
          400,
          'invalid_input',
          'A grant reaches the whole site within its scopes: it takes no collections, locales.',
        ],
      ],
      [],
    ])
  })

  it('refuses a grant a prerelease of 2.2 stored with collections or paths, and takes one whose bounds are null', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, grantOf } = await world()
    const issued = await Promise.all([
      issue(owner.access, { agent: await agentNamed() }),
      issue(owner.access, { agent: await agentNamed() }),
      issue(owner.access, { agent: await agentNamed() }),
    ])
    const stored = [
      { collections: ['guides'], paths: null },
      { collections: null, paths: ['docs'] },
      { collections: null, paths: null },
    ]
    await Promise.all(
      issued.map((one, at) =>
        env.DB.prepare('UPDATE agent_grants SET limits = ?1 WHERE id = ?2')
          .bind(
            JSON.stringify({
              ...stored[at],
              budget: { operations: null, revisions: null, bytes: null },
            }),
            grantOf(one),
          )
          .run(),
      ),
    )

    const answers = await Promise.all(
      issued.map((one) => op(worker, tokenOf(one), 'list_grants', {})),
    )

    expect(answers.map(({ status, body }) => [status, body['code'] ?? 'ok'])).toEqual([
      [401, 'unauthorized'],
      [401, 'unauthorized'],
      [200, 'ok'],
    ])
  })

  it('writes any entry of the site in ChangeSets of its own agent, and no ChangeSet of another', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, docs, root, slug } = await world()
    const agent = tokenOf(await issue(owner.access, { agent: await agentNamed() }))
    const theirs = await op(worker, owner.token, 'create_changeset', { title: 'Theirs' })

    const written = await Promise.all([
      op(worker, agent, 'create_draft', {
        collection: 'blog',
        locale: 'en',
        slug: slug('elsewhere'),
        markdown: markdown('Blog'),
      }),
      op(worker, agent, 'create_draft', {
        collection: 'guides',
        locale: 'en',
        slug: slug('a'),
        parent: root,
        markdown: markdown('A'),
      }),
      op(worker, agent, 'update_draft', { ...docs, markdown: markdown('Docs', 'Mine.') }),
    ])
    const abandoned = await op(worker, agent, 'abandon_changeset', {
      id: Reflect.get(Object(theirs.body['changeset']), 'id'),
    })

    expect([
      written.map(({ status }) => status),
      [abandoned.status, abandoned.body['code']],
    ]).toEqual([
      [200, 200, 200],
      [403, 'insufficient_scope'],
    ])
  })

  it('holds on each use what the roles of its agent and of the person who issued it allow now, and ends with the membership of either', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, slug } = await world()
    const editor = await adminPerson(worker, 'editor')
    const agent = await agentNamed()
    const token = tokenOf(await issue(editor.access, { agent }))
    const write = (name: string) =>
      op(worker, token, 'create_draft', {
        collection: 'blog',
        locale: 'en',
        slug: slug(name),
        markdown: markdown(name),
      }).then(({ status }) => status)
    const role = (user: string, to: string) =>
      env.DB.prepare('UPDATE members SET role = ?2 WHERE site_id = ?1 AND user_id = ?3')
        .bind(SITE_KEY, to, user)
        .run()

    const statuses = [await write('first')]
    await role(editor.userId, 'reviewer')
    statuses.push(await write('demoted'))
    await role(editor.userId, 'editor')
    statuses.push(await write('again'))
    await role(agent, 'reviewer')
    statuses.push(await write('agent-demoted'))
    await role(agent, 'author')
    await env.DB.prepare('DELETE FROM members WHERE site_id = ?1 AND user_id = ?2')
      .bind(SITE_KEY, editor.userId)
      .run()
    statuses.push(await write('issuer-gone'))

    const other = await agentNamed()
    const second = tokenOf(await issue(owner.access, { agent: other }))
    await env.DB.batch([
      env.DB.prepare('DELETE FROM members WHERE site_id = ?1 AND user_id = ?2').bind(
        SITE_KEY,
        other,
      ),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'author', ?4, ?4)",
      ).bind(newId('mbr'), SITE_KEY, other, NOW),
    ])
    const readded = await op(worker, second, 'create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: slug('readded'),
      markdown: markdown('Readded'),
    })

    expect(statuses).toEqual([200, 403, 200, 403, 401])
    expect(readded.status).toBe(401)
  })

  it('names the grant on each receipt, on behalf of the person who issued it, and refuses another person declared', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, grantOf, slug } = await world()
    const issued = await issue(owner.access, { agent: await agentNamed() })
    const token = tokenOf(issued)
    const person = await seedToken(env.DB, SITE_KEY, { role: 'editor' })

    const saved = await op(worker, token, 'create_draft', {
      collection: 'blog',
      locale: 'en',
      slug: slug('receipt'),
      markdown: markdown('Receipt'),
      idempotencyKey: 'receipt',
    })
    const read = await op(worker, owner.token, 'get_operation', { key: 'receipt' })
    const declared = await worker
      .send('/v1/ops/create_draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'hollware-on-behalf-of': person.userId },
        body: JSON.stringify({
          collection: 'blog',
          locale: 'en',
          slug: slug('declared'),
          markdown: markdown('Declared'),
        }),
        token,
      })
      .then(answer)

    expect(saved.status).toBe(200)
    expect(read.body['operation']).toMatchObject({
      grant: grantOf(issued),
      onBehalfOf: owner.userId,
      actor: Reflect.get(Object(issued.body['grant']), 'agentId'),
    })
    expect([declared.status, declared.body['code']]).toEqual([400, 'invalid_input'])
  })

  it('lists to an owner every grant, to a person the grants they issued and to a grant itself, and is revoked by its issuer or an owner only', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, grantOf } = await world()
    const editor = await adminPerson(worker, 'editor')
    const stranger = await adminPerson(worker, 'editor')
    const mine = await issue(editor.access, { agent: await agentNamed() })
    const owners = await issue(owner.access, { agent: await agentNamed() })
    const ids = (listed: Answer) =>
      (Array.isArray(listed.body['grants']) ? listed.body['grants'] : []).map((grant) =>
        Reflect.get(grant, 'id'),
      )

    const seen = {
      owner: ids(await op(worker, owner.token, 'list_grants', {})),
      editor: ids(await op(worker, editor.token, 'list_grants', {})),
      stranger: ids(await op(worker, stranger.token, 'list_grants', {})),
      grant: ids(await op(worker, tokenOf(owners), 'list_grants', {})),
    }
    const notTheirs = await op(worker, stranger.token, 'revoke_grant', { id: grantOf(mine) })
    const revoked = await op(worker, editor.token, 'revoke_grant', { id: grantOf(mine) })
    const again = await op(worker, owner.token, 'revoke_grant', { id: grantOf(mine) })
    const after = await op(worker, tokenOf(mine), 'list_grants', {})
    const active = ids(await op(worker, owner.token, 'list_grants', {}))
    const all = ids(await op(worker, owner.token, 'list_grants', { state: 'all' }))

    const ours = [grantOf(owners), grantOf(mine)]
    expect({ ...seen, owner: seen.owner.filter((id) => ours.includes(id)) }).toEqual({
      owner: [grantOf(owners), grantOf(mine)],
      editor: [grantOf(mine)],
      stranger: [],
      grant: [grantOf(owners)],
    })
    expect([notTheirs.body['outcome'], revoked.body['outcome'], again.body['outcome']]).toEqual([
      'not_found',
      'revoked',
      'ended',
    ])
    expect(Reflect.get(Object(revoked.body['grant']), 'state')).toBe('revoked')
    expect(after.status).toBe(401)
    expect([active, all].map((ids) => ids.filter((id) => ours.includes(id)))).toEqual([
      [grantOf(owners)],
      [grantOf(owners), grantOf(mine)],
    ])
  })

  it('is out everywhere after a revocation that failed once is asked again, whichever database failed', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, grantOf } = await world()
    const failing = async (
      db: D1Like,
      table: string,
      id: string,
      during: () => Promise<Answer>,
    ) => {
      const trigger = `fails_${id}`
      await db
        .prepare(
          `CREATE TRIGGER ${trigger} BEFORE UPDATE OF revoked_at ON ${table} WHEN OLD.id = '${id}' BEGIN SELECT RAISE(ABORT, 'down'); END`,
        )
        .run()
      try {
        return (await during()).status
      } finally {
        await db.prepare(`DROP TRIGGER ${trigger}`).run()
      }
    }
    const revokedWith = async (db: D1Like, table: string) => {
      const issued = await issue(owner.access, { agent: await agentNamed() })
      const revoke = () => op(worker, owner.token, 'revoke_grant', { id: grantOf(issued) })
      const failed = await failing(db, table, grantOf(issued), revoke)
      const again = (await revoke()).body['outcome']
      const { grants } = (await op(worker, owner.token, 'list_grants', { state: 'all' })).body
      const held = (Array.isArray(grants) ? grants : []).find(({ id }) => id === grantOf(issued))
      const { status } = await op(worker, tokenOf(issued), 'list_grants', {})
      return [failed, again, held?.state, status]
    }

    expect(await revokedWith(env.DB, 'agent_grants')).toEqual([500, 'ended', 'revoked', 401])
    expect(await revokedWith(siteDb(env, SITE_KEY), 'grants')).toEqual([
      500,
      'revoked',
      'revoked',
      401,
    ])
  })

  it('refuses the token of a grant that only its site held as revoked, once it is revoked again', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, grantOf } = await world()
    const issued = await issue(owner.access, { agent: await agentNamed() })
    await siteDb(env, SITE_KEY)
      .prepare('UPDATE grants SET revoked_at = ?1 WHERE id = ?2')
      .bind('2026-10-13T11:00:00.000Z', grantOf(issued))
      .run()

    const before = await op(worker, tokenOf(issued), 'list_grants', {})
    const again = await op(worker, owner.token, 'revoke_grant', { id: grantOf(issued) })
    const after = await op(worker, tokenOf(issued), 'list_grants', {})

    const at = await env.DB.prepare('SELECT revoked_at FROM agent_grants WHERE id = ?1')
      .bind(grantOf(issued))
      .first<string>('revoked_at')
    expect([before.status, again.body['outcome'], after.status]).toEqual([200, 'ended', 401])
    expect(at).toBe('2026-10-13T11:00:00.000Z')
  })

  it('charges what each admitted change wrote: a create, edits, a move, a retry, a conflict and Unicode', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, slug } = await world()
    const token = tokenOf(
      await issue(owner.access, { agent: await agentNamed(), budget: { operations: 6 } }),
    )
    const usage: unknown[] = []
    const step = async (name: string, input: Record<string, unknown>) => {
      const done = await op(worker, token, name, input)
      usage.push([
        done.status,
        done.body['outcome'] ?? done.body['code'],
        await usageOf(worker, token),
      ])
      return done
    }

    const created = idOf(
      await step('create_draft', {
        collection: 'guides',
        locale: 'en',
        slug: slug('a'),
        markdown: markdown('A'),
      }),
    )
    const edited = idOf(
      await step('update_draft', {
        ...created,
        markdown: markdown('A', 'Twice.'),
        idempotencyKey: 'edit',
      }),
    )
    await step('update_draft', {
      ...created,
      markdown: markdown('A', 'Twice.'),
      idempotencyKey: 'edit',
    })
    await step('update_draft', { ...created, markdown: markdown('A', 'Stale.') })
    const moved = idOf(await step('move_entry', { ...edited, slug: slug('b') }))
    await step('update_draft', { ...moved, markdown: markdown('Ñandú', 'Señal: 😀') })
    await step('update_draft', { ...moved, version: moved.version + 1, markdown: markdown('Más') })
    await step('create_draft', {
      collection: 'guides',
      locale: 'en',
      slug: slug('c'),
      markdown: markdown('C'),
    })
    await step('create_draft', {
      collection: 'guides',
      locale: 'en',
      slug: slug('d'),
      markdown: markdown('D'),
    })

    const counts = (operations: number, revisions: number, bytes: number) => ({
      operations: { used: operations, limit: 6 },
      revisions: { used: revisions, limit: null },
      bytes: { used: bytes, limit: null },
    })
    expect(usage).toEqual([
      [200, 'saved', counts(1, 1, 24)],
      [200, 'saved', counts(2, 2, 49)],
      [200, 'saved', counts(2, 2, 49)],
      [200, 'conflict', counts(2, 2, 49)],
      [200, 'moved', counts(3, 2, 49)],
      [200, 'saved', counts(4, 3, 86)],
      [200, 'saved', counts(5, 4, 113)],
      [200, 'saved', counts(6, 5, 137)],
      [403, 'over_budget', counts(6, 5, 137)],
    ])
  })

  it('lets exactly 10 of 20 writes at once land on a budget of 10 revisions, and answers the others over_budget with what is left', async () => {
    const { worker, owner, agentNamed, issue, tokenOf, slug } = await world()
    const token = tokenOf(
      await issue(owner.access, { agent: await agentNamed(), budget: { revisions: 10 } }),
    )

    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        op(worker, token, 'create_draft', {
          collection: 'blog',
          locale: 'en',
          slug: slug(`post-${index}`),
          markdown: markdown(`Post ${index}`),
        }),
      ),
    )
    const refused = answers.filter(({ status }) => status === 403)

    expect(answers.filter(({ status }) => status === 200)).toHaveLength(10)
    expect(refused.map(({ body }) => body['code'])).toEqual(
      Array.from({ length: 10 }, () => 'over_budget'),
    )
    expect(refused[0]?.body['message']).toMatch(/used 10 of its 10 revisions: 0 left/)
    expect(await usageOf(worker, token)).toMatchObject({ revisions: { used: 10, limit: 10 } })
  })
})
