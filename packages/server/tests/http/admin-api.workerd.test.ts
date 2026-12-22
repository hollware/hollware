import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { createInvitation, redeemInvitation } from '../../src/identity/store.ts'
import { seedToken } from '../auth/support.ts'
import { insertEntries } from '../db/support.ts'
import { routed } from '../support/store.ts'
import { adminPerson, adminToken, call } from './admin-session.ts'
import { boot, CONFIG, NOW, OTHER_SITE_KEY, SITE_KEY } from './support.ts'
import manifest from '../../package.json' with { type: 'json' }

vi.setConfig({ testTimeout: 60_000 })

describe("the admin's own routes", () => {
  it("refuse a personal token, even an owner's, and an admin token without schema:admin", async () => {
    const worker = boot()
    const owner = await seedToken(env.DB, SITE_KEY)
    const editor = await adminToken(worker, 'editor')

    const personal = await call(worker, owner.token, '/v1/admin/tokens')
    const scoped = await call(worker, editor, '/v1/admin/tokens')

    expect(personal.status).toBe(403)
    expect(await personal.json()).toMatchObject({ message: 'Only the admin may do this.' })
    expect(scoped.status).toBe(403)
    expect(scoped.headers.get('www-authenticate')).toContain('scope="schema:admin"')
  })

  it('say who is signed in to any role, with the sites of this deployment they may switch to', async () => {
    const worker = boot()
    const author = await adminToken(worker, 'author', [OTHER_SITE_KEY])

    const me = await call(worker, author, '/v1/admin/me')
    const tokens = await call(worker, author, '/v1/admin/tokens')

    expect(me.status).toBe(200)
    expect(await me.json()).toMatchObject({
      site: SITE_KEY,
      scopes: [
        'content:read',
        'content:write',
        'review:read',
        'review:comment',
        'entries:write',
        'changesets:write',
        'menus:manage',
        'layouts:manage',
        'media:write',
      ],
      sites: [{ site: SITE_KEY, role: 'author' }],
      signIn: 'passkey',
      decideWith: null,
    })
    expect(tokens.status).toBe(403)
  })

  it('say how the person signed in, and how the installation asks a person who decides to', async () => {
    const worker = boot({ config: { ...CONFIG, auth: { decideWith: ['passkey'] } } })
    const federated = await adminPerson(worker, 'owner', [], 'google')

    const me = await call(worker, federated.access, '/v1/admin/me')

    expect(await me.json()).toMatchObject({ signIn: 'google', decideWith: ['passkey'] })
  })

  it('tell anyone signed in the version installed, and a newer one npm has', async () => {
    const asked: string[] = []
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      asked.push(new Request(input).url)
      return Response.json({ name: 'hollware', version: '99.0.0' })
    })
    try {
      const worker = boot()
      const author = await adminToken(worker, 'author')
      const owner = await seedToken(env.DB, SITE_KEY)

      const answer = await call(worker, author, '/v1/admin/version')
      const again = await call(worker, author, '/v1/admin/version')
      const personal = await call(worker, owner.token, '/v1/admin/version')

      expect(answer.status).toBe(200)
      expect(await answer.json()).toEqual({
        installed: manifest.version,
        latest: '99.0.0',
        newer: true,
      })
      expect(await again.json()).toMatchObject({ latest: '99.0.0' })
      expect(asked.filter((url) => url.startsWith('https://registry.npmjs.org/'))).toEqual([
        'https://registry.npmjs.org/hollware/latest',
      ])
      expect(personal.status).toBe(403)
    } finally {
      fetch.mockRestore()
    }
  })

  it('list the sites in the trash that the person owns, and no other', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const [mine, theirs] = [
      `trashed-${crypto.randomUUID().slice(0, 6)}`,
      `kept-${crypto.randomUUID().slice(0, 6)}`,
    ]
    for (const [site, role] of [
      [mine, 'owner'],
      [theirs, 'editor'],
    ] as const) {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO sites (id, definition, version, deleted_at, created_at, updated_at) VALUES (?1, '{}', 2, ?2, ?2, ?2)",
        ).bind(site, NOW),
        env.DB.prepare(
          'INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)',
        ).bind(`mbr_${crypto.randomUUID()}`, site, owner.userId, role, NOW),
      ])
    }

    const me = await (await call(worker, owner.access, '/v1/admin/me')).json<{ trash: unknown[] }>()

    expect(me.trash).toEqual([{ site: mine, deletedAt: NOW }])
  })

  it('make a token with the scopes its maker has, once in clear, and revoke it', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')

    const made = await call(worker, owner, '/v1/admin/tokens', {
      label: 'Agent',
      scopes: ['content:read', 'content:publish', 'everything'],
    })
    const created = await made.json<{ id: string; secret: string; scopes: string[] }>()
    const listed = await (
      await call(worker, owner, '/v1/admin/tokens')
    ).json<{
      tokens: Record<string, unknown>[]
    }>()
    const before = await worker.send('/v1/site', { token: created.secret })
    await call(worker, owner, `/v1/admin/tokens/${created.id}/revoke`, {})
    const after = await worker.send('/v1/site', { token: created.secret })

    expect(made.status).toBe(201)
    expect(created.scopes).toEqual(['content:read', 'content:publish'])
    expect(created.secret).toMatch(/^hw_pat_/)
    const row = listed.tokens.find((token) => token['id'] === created.id)
    expect(row).toMatchObject({
      label: 'Agent',
      scopes: ['content:read', 'content:publish', 'review:read'],
    })
    expect(row).not.toHaveProperty('hash')
    expect(JSON.stringify(listed)).not.toContain(created.secret)
    expect([before.status, after.status]).toEqual([200, 401])
  })

  it('list the scopes of a bounded token from its bounds, as its column holds none', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const bounded = await seedToken(env.DB, SITE_KEY, {
      userId: owner.userId,
      scopes: ['content:read', 'entries:write'],
      bounds: '{"collections":["blog"],"paths":null,"changeset":null}',
    })

    const listed = await (
      await call(worker, owner.access, '/v1/admin/tokens')
    ).json<{ tokens: Record<string, unknown>[] }>()

    expect(listed.tokens.find((token) => token['id'] === bounded.tokenId)).toMatchObject({
      scopes: ['content:read', 'entries:write'],
    })
    expect(listed.tokens.find((token) => token['id'] === bounded.tokenId)).not.toHaveProperty(
      'bounds',
    )
  })

  it.each([
    ['bounds that are not JSON', 'blog'],
    ['bounds that bound nothing', '{"collections":null,"scopes":["content:read"]}'],
    ['an empty list of collections', '{"collections":[],"scopes":["content:read"]}'],
    ['an empty list of paths', '{"paths":[],"scopes":["content:read"]}'],
    ['a collection that is not text', '{"collections":["blog",1],"scopes":["content:read"]}'],
    ['paths that are not a list', '{"paths":"guides","scopes":["content:read"]}'],
    ['a ChangeSet that is not text', '{"changeset":1,"scopes":["content:read"]}'],
    ['no scopes, as 2.5.0 stored them', '{"collections":["blog"],"paths":null,"changeset":null}'],
    ['scopes that are not a list', '{"collections":["blog"],"scopes":"content:read"}'],
  ])('list as refused, with no scopes, a token with %s', async (_, bounds) => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const refused = await seedToken(env.DB, SITE_KEY, { userId: owner.userId })
    await env.DB.prepare(
      `UPDATE tokens SET scopes = '["content:read","content:write"]', bounds = ?2 WHERE id = ?1`,
    )
      .bind(refused.tokenId, bounds)
      .run()

    const listed = await (
      await call(worker, owner.access, '/v1/admin/tokens')
    ).json<{ tokens: Record<string, unknown>[] }>()

    expect(listed.tokens.find((token) => token['id'] === refused.tokenId)).toMatchObject({
      scopes: [],
      refused: true,
    })
  })

  it('list a bounded token by what the Worker grants it: the bounded scopes of its bounds that its role allows, and as refused when that is none', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const reviewer = await adminPerson(worker, 'reviewer')
    const seed = async (userId: string, scopes: string) => {
      const seeded = await seedToken(env.DB, SITE_KEY, {
        userId,
        bounds: '{"collections":["blog"]}',
      })
      await env.DB.prepare(
        `UPDATE tokens SET bounds = '{"collections":["blog"],"scopes":' || ?2 || '}' WHERE id = ?1`,
      )
        .bind(seeded.tokenId, scopes)
        .run()
      return seeded.tokenId
    }
    const handEdited = await seed(owner.userId, '["content:publish","schema:admin"]')
    const noScope = await seed(owner.userId, '["publish everything","entries:write"]')
    const byRole = await seed(reviewer.userId, '["content:read","content:write"]')

    const listed = await (
      await call(worker, owner.access, '/v1/admin/tokens')
    ).json<{ tokens: Record<string, unknown>[] }>()
    const of = (id: string) => listed.tokens.find((token) => token['id'] === id)

    expect([of(handEdited), of(noScope), of(byRole)]).toMatchObject([
      { scopes: [], refused: true, refusal: 'bounds' },
      { scopes: ['entries:write'], refused: false, refusal: null },
      { scopes: ['content:read'], refused: false, refusal: null },
    ])
  })

  it("list a bounded token as refused for its role once its member's role allows none of its scopes, and any token for its member once they leave the site", async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const lowered = await adminPerson(worker, 'author')
    const leaving = await adminPerson(worker, 'author')
    const seed = async (userId: string) =>
      (
        await seedToken(env.DB, SITE_KEY, {
          userId,
          scopes: ['content:write'],
          bounds: '{"collections":["blog"]}',
        })
      ).tokenId
    const byRole = await seed(lowered.userId)
    const byMember = await seed(leaving.userId)
    const unbounded = (
      await seedToken(env.DB, SITE_KEY, { userId: leaving.userId, scopes: ['content:write'] })
    ).tokenId
    const list = async () => {
      const listed = await (
        await call(worker, owner.access, '/v1/admin/tokens')
      ).json<{ tokens: Record<string, unknown>[] }>()
      return [byRole, byMember, unbounded].map((id) => {
        const token = listed.tokens.find((one) => one['id'] === id)
        return [token?.['scopes'], token?.['refused'], token?.['refusal']]
      })
    }
    const before = await list()
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE members SET role = 'reviewer' WHERE user_id = ?1 AND site_id = ?2",
      ).bind(lowered.userId, SITE_KEY),
      env.DB.prepare('DELETE FROM members WHERE user_id = ?1 AND site_id = ?2').bind(
        leaving.userId,
        SITE_KEY,
      ),
    ])

    expect(before).toEqual([
      [['content:write', 'entries:write', 'changesets:write'], false, null],
      [['content:write', 'entries:write', 'changesets:write'], false, null],
      [
        [
          'content:write',
          'review:comment',
          'entries:write',
          'changesets:write',
          'menus:manage',
          'layouts:manage',
          'media:write',
        ],
        false,
        null,
      ],
    ])
    expect(await list()).toEqual([
      [[], true, 'role'],
      [[], true, 'member'],
      [[], true, 'member'],
    ])
  })

  it('list a token without bounds by what the Worker grants it: its scopes with those they imply that its role allows, and only content:read for a read token', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const reviewer = await adminPerson(worker, 'reviewer')
    const personal = await seedToken(env.DB, SITE_KEY, {
      userId: reviewer.userId,
      scopes: ['content:read', 'content:write', 'content:publish'],
    })
    const read = await seedToken(env.DB, SITE_KEY, { userId: owner.userId, read: true })

    const listed = await (
      await call(worker, owner.access, '/v1/admin/tokens')
    ).json<{ tokens: Record<string, unknown>[] }>()
    const of = (id: string) => listed.tokens.find((token) => token['id'] === id)

    expect([of(personal.tokenId), of(read.tokenId)]).toMatchObject([
      { scopes: ['content:read', 'review:read', 'review:comment'], refused: false },
      { scopes: ['content:read'], refused: false },
    ])
  })

  it('list as refused a read token with bounds, and a bounded token by the scopes of its bounds', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const read = await seedToken(env.DB, SITE_KEY, {
      userId: owner.userId,
      read: true,
      bounds: '{"paths":["guides"]}',
    })
    const bounded = await seedToken(env.DB, SITE_KEY, {
      userId: owner.userId,
      scopes: ['content:read', 'content:write'],
      bounds: '{"collections":["blog"]}',
    })
    const plain = await seedToken(env.DB, SITE_KEY, { userId: owner.userId })

    const listed = await (
      await call(worker, owner.access, '/v1/admin/tokens')
    ).json<{ tokens: Record<string, unknown>[] }>()
    const of = (id: string) => listed.tokens.find((token) => token['id'] === id)

    expect(of(read.tokenId)).toMatchObject({ scopes: [], refused: true })
    expect(of(bounded.tokenId)).toMatchObject({
      scopes: ['content:read', 'content:write', 'entries:write', 'changesets:write'],
      refused: false,
    })
    expect(of(plain.tokenId)).toMatchObject({ refused: false })
  })

  it('make a personal token that expires after 90 days when no days are given, one that never does when asked, a read token that never expires, and one with its days', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')

    const standard = await (
      await call(worker, owner, '/v1/admin/tokens', { label: 'CI', scopes: ['content:read'] })
    ).json<{ expiresAt: string | null }>()
    const forever = await (
      await call(worker, owner, '/v1/admin/tokens', {
        label: 'Pipeline',
        scopes: ['content:read'],
        expiresInDays: null,
      })
    ).json<{ expiresAt: string | null }>()
    const site = await (
      await call(worker, owner, '/v1/admin/tokens', { label: 'Site', kind: 'read' })
    ).json<{ expiresAt: string | null }>()
    const month = await (
      await call(worker, owner, '/v1/admin/tokens', {
        label: 'Laptop',
        scopes: ['content:read'],
        expiresInDays: 30,
      })
    ).json<{ expiresAt: string | null }>()
    const wrong = await call(worker, owner, '/v1/admin/tokens', {
      label: 'Bad',
      scopes: ['content:read'],
      expiresInDays: 0,
    })

    expect(standard.expiresAt).toBe('2027-01-11T12:00:00.000Z')
    expect(forever.expiresAt).toBe(null)
    expect(site.expiresAt).toBe(null)
    expect(month.expiresAt).toBe(new Date(Date.parse(NOW) + 30 * 86_400_000).toISOString())
    expect(wrong.status).toBe(400)
  })

  it('make a read token that reads and nothing else, whatever scopes it asks for', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')

    const made = await call(worker, owner, '/v1/admin/tokens', {
      label: 'Site',
      kind: 'read',
      scopes: ['content:write'],
    })
    const created = await made.json<{ secret: string; kind: string; scopes: string[] }>()
    const read = await worker.send('/v1/site', { token: created.secret })
    const listed = await (
      await call(worker, owner, '/v1/admin/tokens')
    ).json<{ tokens: { kind: string; label: string }[] }>()
    const wrong = await call(worker, owner, '/v1/admin/tokens', { label: 'x', kind: 'admin' })

    expect(made.status).toBe(201)
    expect(created).toMatchObject({ kind: 'read', scopes: ['content:read'] })
    expect(created.secret).toMatch(/^hw_read_/)
    expect(read.status).toBe(200)
    expect(listed.tokens.find((token) => token.label === 'Site')?.kind).toBe('read')
    expect(wrong.status).toBe(400)
  })

  it('invite an editor or an author with a link to /setup, and never an owner', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')

    const invited = await call(worker, owner, '/v1/admin/invitations', {
      role: 'author',
      email: `ana-${crypto.randomUUID().slice(0, 8)}@example.org`,
    })
    const asOwner = await call(worker, owner, '/v1/admin/invitations', {
      role: 'owner',
      email: 'olga@example.org',
    })
    const people = await (
      await call(worker, owner, '/v1/admin/people')
    ).json<{
      people: { role: string }[]
      invitations: { role: string }[]
    }>()

    expect(invited.status).toBe(201)
    expect(await invited.json()).toMatchObject({
      role: 'author',
      link: expect.stringMatching(/^https:\/\/hollware\.test\/setup#invitation=hw_inv_/),
    })
    expect(asOwner.status).toBe(400)
    expect(people.invitations.map((invitation) => invitation.role)).toContain('author')
    expect(people.people.some((person) => person.role === 'owner')).toBe(true)
  })

  it('invite an address, kept in lowercase and listed with the invitation, and refuse one that is no address', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')
    const address = `Ada-${crypto.randomUUID().slice(0, 8)}@Example.org`

    const invited = await call(worker, owner, '/v1/admin/invitations', {
      role: 'editor',
      email: address,
    })
    const wrong = await call(worker, owner, '/v1/admin/invitations', {
      role: 'editor',
      email: 'ada',
    })
    const people = await (
      await call(worker, owner, '/v1/admin/people')
    ).json<{ invitations: { email: string | null }[]; people: { email: string | null }[] }>()

    expect(invited.status).toBe(201)
    expect(await invited.json()).toMatchObject({ role: 'editor', email: address.toLowerCase() })
    expect(wrong.status).toBe(400)
    expect(people.invitations.map((invitation) => invitation.email)).toContain(
      address.toLowerCase(),
    )
    expect(people.people.every((person) => person.email === null)).toBe(true)
  })

  it('revoke an invitation that waits, whose link stops working at once, and only of the site', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')
    const made = await (
      await call(worker, owner, '/v1/admin/invitations', {
        role: 'author',
        email: `ana-${crypto.randomUUID().slice(0, 8)}@example.org`,
      })
    ).json<{ id: string; link: string }>()
    const elsewhere = await createInvitation(connect(env.DB), {
      site: OTHER_SITE_KEY,
      role: 'author',
      userId: null,
      now: new Date(NOW),
      days: 7,
      email: `new-${crypto.randomUUID().slice(0, 8)}@example.org`,
    })
    const used = await createInvitation(connect(env.DB), {
      site: SITE_KEY,
      role: 'author',
      userId: null,
      now: new Date(NOW),
      days: 7,
      email: `new-${crypto.randomUUID().slice(0, 8)}@example.org`,
    })
    await redeemInvitation(connect(env.DB), used.id, new Date(NOW))
    const options = (invitation: string) =>
      worker.send('/auth/register/options', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://hollware.test' },
        body: JSON.stringify({ invitation }),
      })
    const secret = made.link.split('#invitation=')[1] ?? ''

    const before = await options(secret)
    const revoked = await call(worker, owner, `/v1/admin/invitations/${made.id}/revoke`, {})
    const again = await call(worker, owner, `/v1/admin/invitations/${made.id}/revoke`, {})
    const foreign = await call(worker, owner, `/v1/admin/invitations/${elsewhere.id}/revoke`, {})
    const spent = await call(worker, owner, `/v1/admin/invitations/${used.id}/revoke`, {})
    const after = await options(secret)
    const theirs = await options(elsewhere.secret)
    const people = await (
      await call(worker, owner, '/v1/admin/people')
    ).json<{ invitations: { id: string }[] }>()

    expect([before.status, revoked.status, again.status, foreign.status, spent.status]).toEqual([
      200, 200, 404, 404, 404,
    ])
    expect(await revoked.json()).toEqual({ outcome: 'revoked' })
    expect([after.ok, theirs.ok]).toEqual([false, true])
    expect(people.invitations.map((invitation) => invitation.id)).not.toContain(made.id)
  })

  it('say how big the database of the deployment is, to an owner only', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')
    const editor = await adminToken(worker, 'editor')
    const size = async () =>
      (await (await call(worker, owner, '/v1/admin/database')).json<{ bytes: number }>()).bytes

    const before = await size()
    await env.DB.prepare('CREATE TABLE size_probe (x TEXT)').run()
    await env.DB.prepare('INSERT INTO size_probe (x) VALUES (?1)').bind('x'.repeat(1_000_000)).run()
    const after = await size()
    await env.DB.prepare('DROP TABLE size_probe').run()
    const refused = await call(worker, editor, '/v1/admin/database')

    expect(after - before).toBeGreaterThanOrEqual(1_000_000)
    expect(refused.status).toBe(403)
  })

  it('delete an entry of the trash for ever, for an owner, and refuse one out of the trash', async () => {
    const worker = boot()
    await worker.ready()
    const owner = await adminPerson(worker, 'owner')
    const editor = await adminToken(worker, 'editor')
    const unique = crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()
    const [trashed, live] = [`ent_${unique}TRASH1`, `ent_${unique}LIVE01`]
    const content = routed(env.DB, SITE_KEY)
    await insertEntries(
      content,
      { site: SITE_KEY, actor: { kind: 'user', userId: owner.userId, tokenId: null, meta: null } },
      [
        { id: trashed, slug: `trashed-${unique.toLowerCase()}`, updatedAt: NOW },
        { id: live, slug: `live-${unique.toLowerCase()}`, updatedAt: NOW },
      ],
    )
    await content
      .prepare('UPDATE entries SET deleted_at = ?1 WHERE id = ?2')
      .bind(NOW, trashed)
      .run()

    const created = await env.DB.prepare('SELECT created_at FROM sites WHERE id=?1')
      .bind(SITE_KEY)
      .first<string>('created_at')
    await env.DB.prepare("UPDATE sites SET created_at='2030-01-01' WHERE id=?1")
      .bind(SITE_KEY)
      .run()
    const account = await call(worker, owner.access, '/v1/admin/me')
    const blocked = await call(worker, owner.access, `/v1/admin/entries/${trashed}/purge`, {})
    await env.DB.prepare('UPDATE sites SET created_at=?2 WHERE id=?1').bind(SITE_KEY, created).run()
    expect([blocked.status, account.status]).toEqual([503, 200])

    const answers = [
      await call(worker, editor, `/v1/admin/entries/${trashed}/purge`, {}),
      await call(worker, owner.access, `/v1/admin/entries/${live}/purge`, {}),
      await call(worker, owner.access, `/v1/admin/entries/${trashed}/purge`, {}),
      await call(worker, owner.access, `/v1/admin/entries/${trashed}/purge`, {}),
    ]
    const rows = await content
      .prepare('SELECT id FROM entries WHERE id IN (?1, ?2) ORDER BY id')
      .bind(trashed, live)
      .all<{ id: string }>()
    const audit = await env.DB.prepare(
      "SELECT outcome FROM audit_log WHERE action = 'entry.purge' AND target_id IN (?1, ?2) ORDER BY rowid",
    )
      .bind(trashed, live)
      .all<{ outcome: string }>()

    expect(answers.map((answer) => answer.status)).toEqual([403, 409, 200, 404])
    expect(await answers[2]?.json()).toEqual({ outcome: 'purged' })
    expect(rows.results.map((row) => row.id)).toEqual([live])
    expect(audit.results.map((line) => line.outcome)).toEqual(['failed', 'ok', 'failed'])
  })

  it('list the deliveries of the site that failed, and send one of their events again', async () => {
    const sent: unknown[] = []
    const worker = boot({
      bindings: {
        EVENTS: {
          sendBatch: async (messages: Iterable<{ readonly body: unknown }>) => {
            for (const message of messages) sent.push(message.body)
          },
        },
      },
    })
    const owner = await adminToken(worker, 'owner')
    const unique = crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()
    const failed = `evt_${unique}FAIL01`
    const delivered = `evt_${unique}DONE01`
    const foreign = `evt_${unique}ELSE01`
    const succeeded = `evt_${unique}SENT01`
    const obsolete = `evt_${unique}GONE01`
    const active = `evt_${unique}OPEN01`
    const entry = JSON.stringify({
      id: failed,
      site: SITE_KEY,
      at: NOW,
      cacheTags: [],
      kind: 'entry.published',
      entry: {
        id: 'ent_1',
        collection: 'blog',
        locale: 'en',
        slug: 'hello',
        translationGroup: null,
      },
      path: '/en/blog/hello/',
      url: null,
    })
    const event = (
      id: string,
      site: string,
      kind: string,
      payload: string,
      abandoned: string | null,
      state: string | null = null,
    ) =>
      routed(env.DB, site)
        .prepare(
          "INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, abandoned_at, state, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, coalesce(?8, iif(?7 IS NULL, 'delivered', 'abandoned')), ?6, ?6)",
        )
        .bind(
          id,
          site,
          kind,
          kind === 'site.changed' ? null : 'ent_1',
          payload,
          NOW,
          abandoned,
          state,
        )
    const delivery = (
      id: string,
      site: string,
      deliveredAt: string | null,
      subscriber = 'webhook:site',
    ) =>
      routed(env.DB, site)
        .prepare(
          'INSERT INTO deliveries (id, site_id, event_id, subscriber, attempts, delivered_at, last_error, created_at, updated_at) VALUES (?1, ?2, ?3, ?7, 6, ?4, ?5, ?6, ?6)',
        )
        .bind(
          `dlv_${id.slice(4)}${subscriber.length}`,
          site,
          id,
          deliveredAt,
          deliveredAt === null ? 'the webhook site answered 500' : null,
          NOW,
          subscriber,
        )
    await worker.ready()
    await routed(env.DB, SITE_KEY).batch([
      event(failed, SITE_KEY, 'entry.published', entry, NOW),
      event(delivered, SITE_KEY, 'site.changed', '{}', null),
      delivery(failed, SITE_KEY, null),
      delivery(delivered, SITE_KEY, NOW),
      event(succeeded, SITE_KEY, 'site.changed', '{}', null, 'queued'),
      delivery(succeeded, SITE_KEY, NOW),
      event(obsolete, SITE_KEY, 'site.changed', '{}', null, 'delivered'),
      delivery(obsolete, SITE_KEY, null),
      delivery(obsolete, SITE_KEY, null, 'agent:reviewer'),
      delivery(delivered, SITE_KEY, NOW, 'agent:reviewer'),
      delivery(failed, SITE_KEY, null, 'agent:reviewer'),
      event(active, SITE_KEY, 'site.changed', '{}', null, 'queued'),
      delivery(active, SITE_KEY, null, 'agent:reviewer'),
      delivery(active, SITE_KEY, NOW, 'agent:writer'),
    ])
    await routed(env.DB, OTHER_SITE_KEY).batch([
      event(foreign, OTHER_SITE_KEY, 'site.changed', '{}', NOW),
      delivery(foreign, OTHER_SITE_KEY, null),
    ])

    const listed = await (
      await call(worker, owner, '/v1/admin/deliveries')
    ).json<{ deliveries: { event: string }[] }>()
    const agents = await (
      await call(worker, owner, '/v1/admin/agents/deliveries')
    ).json<{ deliveries: { event: string; agent: string; deliveredAt: string | null }[] }>()
    const answers = [
      await call(worker, owner, `/v1/admin/events/${failed}/retry`, {}),
      await call(worker, owner, `/v1/admin/events/${delivered}/retry`, {}),
      await call(worker, owner, `/v1/admin/events/${foreign}/retry`, {}),
      await call(worker, owner, `/v1/admin/events/${succeeded}/retry`, {}),
      await call(worker, owner, `/v1/admin/events/${obsolete}/retry`, {}),
    ]
    const row = await routed(env.DB, SITE_KEY)
      .prepare('SELECT sent_at, abandoned_at FROM outbox WHERE id = ?1')
      .bind(failed)
      .first()

    const ours = [failed, delivered, foreign, succeeded, obsolete, active]
    expect(
      agents.deliveries
        .filter((one) => ours.includes(one.event))
        .map(({ event, agent, deliveredAt }) => [event, agent, deliveredAt]),
    ).toEqual([
      [active, 'reviewer', null],
      [active, 'writer', NOW],
      [failed, 'reviewer', null],
      [delivered, 'reviewer', NOW],
    ])
    expect(listed.deliveries.filter((one) => ours.includes(one.event))).toEqual([
      {
        event: active,
        kind: 'site.changed',
        entry: null,
        subscriber: 'agent:reviewer',
        attempts: 6,
        lastError: 'the webhook site answered 500',
        triedAt: NOW,
        abandonedAt: null,
      },
      {
        event: failed,
        kind: 'entry.published',
        entry: { collection: 'blog', locale: 'en', slug: 'hello' },
        subscriber: 'agent:reviewer',
        attempts: 6,
        lastError: 'the webhook site answered 500',
        triedAt: NOW,
        abandonedAt: NOW,
      },
      {
        event: failed,
        kind: 'entry.published',
        entry: { collection: 'blog', locale: 'en', slug: 'hello' },
        subscriber: 'webhook:site',
        attempts: 6,
        lastError: 'the webhook site answered 500',
        triedAt: NOW,
        abandonedAt: NOW,
      },
    ])
    expect(answers.map((answer) => answer.status)).toEqual([200, 404, 404, 404, 404])
    expect(await answers[0]?.json()).toEqual({ outcome: 'queued' })
    expect(sent).toEqual([{ site: SITE_KEY, id: failed, generation: 1 }])
    expect(row).toEqual({ sent_at: NOW, abandoned_at: null })
    const audit = await env.DB.prepare(
      "SELECT target_id, outcome FROM audit_log WHERE action = 'event.retry' AND target_id IN (?1, ?2, ?3, ?4, ?5) ORDER BY rowid",
    )
      .bind(...ours.slice(0, 5))
      .all()
    expect(audit.results).toEqual([
      { target_id: failed, outcome: 'ok' },
      { target_id: delivered, outcome: 'failed' },
      { target_id: foreign, outcome: 'failed' },
      { target_id: succeeded, outcome: 'failed' },
      { target_id: obsolete, outcome: 'failed' },
    ])
  })

  it('give a member another role, and remove one, whose token stops working at once', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')
    const editor = await seedToken(env.DB, SITE_KEY, { role: 'editor' })

    const demoted = await call(worker, owner, '/v1/admin/people/role', {
      userId: editor.userId,
      role: 'author',
    })
    const same = await call(worker, owner, '/v1/admin/people/role', {
      userId: editor.userId,
      role: 'author',
    })
    const before = await worker.send('/v1/site', { token: editor.token })
    const removed = await call(worker, owner, '/v1/admin/people/remove', { userId: editor.userId })
    const after = await worker.send('/v1/site', { token: editor.token })
    const stranger = await call(worker, owner, '/v1/admin/people/remove', { userId: editor.userId })

    expect([await demoted.json(), await same.json()]).toEqual([
      { outcome: 'changed' },
      { outcome: 'unchanged' },
    ])
    expect([before.status, removed.status, after.status, stranger.status]).toEqual([
      200, 200, 401, 404,
    ])
  })

  it('keep an agent member an author, whatever role an owner gives it', async () => {
    const worker = boot()
    const owner = await adminToken(worker, 'owner')
    const made = await call(worker, owner, '/v1/admin/agents', {
      name: `reviewer-${crypto.randomUUID().slice(0, 8)}`,
    })
    const agent = await made.json<{ id: string }>()

    const promoted = await call(worker, owner, '/v1/admin/people/role', {
      userId: agent.id,
      role: 'owner',
    })
    const role = await env.DB.prepare(
      'SELECT role FROM members WHERE site_id = ?1 AND user_id = ?2',
    )
      .bind(SITE_KEY, agent.id)
      .first<string>('role')

    expect(promoted.status).toBe(409)
    expect(await promoted.json()).toMatchObject({ code: 'conflict' })
    expect(role).toBe('author')
  })

  it('keep the last owner of the site: neither demoted nor removed until another owner exists', async () => {
    const worker = boot()
    const owner = await adminPerson(worker, 'owner')
    const editor = await seedToken(env.DB, SITE_KEY, { role: 'editor' })
    await env.DB.prepare(
      "UPDATE members SET role = 'editor' WHERE site_id = ?1 AND role = 'owner' AND user_id <> ?2",
    )
      .bind(SITE_KEY, owner.userId)
      .run()

    const demote = await call(worker, owner.access, '/v1/admin/people/role', {
      userId: owner.userId,
      role: 'editor',
    })
    const remove = await call(worker, owner.access, '/v1/admin/people/remove', {
      userId: owner.userId,
    })
    const promoted = await call(worker, owner.access, '/v1/admin/people/role', {
      userId: editor.userId,
      role: 'owner',
    })
    const stepDown = await call(worker, owner.access, '/v1/admin/people/role', {
      userId: owner.userId,
      role: 'editor',
    })

    expect([demote.status, remove.status]).toEqual([409, 409])
    expect(await demote.json()).toMatchObject({ code: 'conflict' })
    expect([promoted.status, stepDown.status]).toEqual([200, 200])
  })
})
