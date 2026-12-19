import { defineConfig, FORMER_PERSON } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { addPasskey, createSession } from '../../src/identity/store.ts'
import { stepGrantCleanups } from '../../src/oauth/grants.ts'
import { createOAuth } from '../../src/oauth/server.ts'
import { siteDb } from '../../src/site/content.ts'
import { seedToken } from '../auth/support.ts'
import { callRaw, INPUTS } from '../mcp/support.ts'
import { adminToken } from './admin-session.ts'
import { boot, CONFIG, NOW, PUBLIC_URL, SITE_KEY, type Booted } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })

const REDIRECT = 'https://agent.example.com/callback'
const MCP = `${PUBLIC_URL}/mcp`

const WITH_REGISTRATION = defineConfig({ ...CONFIG, auth: { dynamicClientRegistration: true } })

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

async function pkce() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: base64url(new Uint8Array(digest)) }
}

const SIGNED_IN = new Date(Date.parse(NOW) - 60_000)

async function sessionOf(userId: string): Promise<string> {
  const session = await createSession(connect(env.DB), {
    userId,
    now: SIGNED_IN,
    hours: 12,
    method: 'passkey',
  })
  return `hollware_session=${session.secret}`
}

async function person(worker: Booted) {
  const { userId } = await seedToken(env.DB, SITE_KEY, { role: 'owner' })
  const cookie = await sessionOf(userId)
  const admin = await (
    await worker.send('/admin/config.json')
  ).json<{ clientId: string; redirectUri: string; resource: string; scope: string }>()
  const { verifier, challenge } = await pkce()
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: admin.clientId,
    redirect_uri: admin.redirectUri,
    scope: admin.scope,
    state: 's',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: admin.resource,
  })
  const redirect = await worker.send(`/authorize?${query.toString()}`, { headers: { cookie } })
  const code = new URL(redirect.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const tokens = await worker.send('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: admin.redirectUri,
      client_id: admin.clientId,
      code_verifier: verifier,
      resource: admin.resource,
    }).toString(),
  })
  const access = (await tokens.json<{ access_token: string }>()).access_token
  return { userId, cookie, access, adminClient: admin.clientId }
}

async function connectApp(worker: Booted, cookie: string, name: string) {
  const registered = await worker.send('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
    }),
  })
  const { client_id: clientId } = await registered.json<{ client_id: string }>()
  const { verifier, challenge } = await pkce()
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: 'content:read content:write',
    state: 'state-1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: MCP,
  })
  const page = await worker.send(`/authorize?${query.toString()}`, { headers: { cookie } })
  const html = await page.text()
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? ''
  const cookies = [cookie, ...page.headers.getSetCookie().map((c) => c.split(';')[0] ?? '')]
  const form = new URLSearchParams({ handle, decision: 'approve', site: SITE_KEY })
  form.append('scope', 'content:read')
  form.append('scope', 'content:write')
  const allowed = await worker.send('/authorize', {
    method: 'POST',
    headers: {
      cookie: cookies.join('; '),
      'content-type': 'application/x-www-form-urlencoded',
      origin: PUBLIC_URL,
    },
    body: form.toString(),
  })
  const code = new URL(allowed.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const exchanged = await worker.send('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP,
    }).toString(),
  })
  const tokens = await exchanged.json<{ access_token: string; refresh_token: string }>()
  return { clientId, access: tokens.access_token, refresh: tokens.refresh_token }
}

async function mcpStatus(worker: Booted, token: string): Promise<number> {
  return (await callRaw(worker.endpoint(token), 'modern', 'list_entries', INPUTS.list_entries))
    .status
}

async function refreshStatus(worker: Booted, clientId: string, refresh: string): Promise<number> {
  const response = await worker.send('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refresh,
      client_id: clientId,
      resource: MCP,
    }).toString(),
  })
  return response.status
}

async function passkey(userId: string, label: string, createdAt: string): Promise<string> {
  await addPasskey(connect(env.DB), {
    userId,
    credentialId: `cred-${crypto.randomUUID()}`,
    publicKey: 'cHVibGljLWtleQ',
    counter: 0,
    transports: ['internal'],
    label,
    now: new Date(createdAt),
  })
  const row = await env.DB.prepare('SELECT id FROM passkeys WHERE user_id = ?1 AND label = ?2')
    .bind(userId, label)
    .first<{ id: string }>()
  return row?.id ?? ''
}

function call(worker: Booted, token: string, path: string, body?: unknown) {
  return worker.send(path, {
    method: body === undefined ? 'GET' : 'POST',
    token,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
}

async function passkeyIds(userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    'SELECT id FROM passkeys WHERE user_id = ?1 ORDER BY created_at',
  )
    .bind(userId)
    .all<{ id: string }>()
  return results.map((row) => row.id)
}

async function sessionCount(userId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?1')
    .bind(userId)
    .first<{ n: number }>()
  return row?.n ?? -1
}

async function authorizeWith(worker: Booted, adminClient: string, cookie: string) {
  const { challenge } = await pkce()
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: adminClient,
    redirect_uri: `${PUBLIC_URL}/admin/callback`,
    scope: 'content:read',
    state: 's',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${PUBLIC_URL}/v1`,
  })
  const response = await worker.send(`/authorize?${query.toString()}`, { headers: { cookie } })
  return new URL(response.headers.get('location') ?? '', PUBLIC_URL).pathname
}

async function auditOf(userId: string, action: string) {
  const { results } = await env.DB.prepare(
    'SELECT outcome, error_code, target_id FROM audit_log WHERE actor_user_id = ?1 AND action = ?2 ORDER BY created_at, id',
  )
    .bind(userId, action)
    .all<{ outcome: string; error_code: string | null; target_id: string }>()
  return results.map((row) => [row.outcome, row.error_code, row.target_id])
}

describe("a person's passkeys", () => {
  it('lists them by label and dates, never their key or credential id', async () => {
    const worker = boot()
    const me = await person(worker)
    const laptop = await passkey(me.userId, 'Laptop', '2026-10-01T09:00:00.000Z')
    const phone = await passkey(me.userId, 'Phone', '2026-10-02T09:00:00.000Z')

    const answer = await call(worker, me.access, '/v1/admin/account')
    const body = await answer.json<{ passkeys: unknown }>()

    expect(answer.status).toBe(200)
    expect(body.passkeys).toEqual([
      { id: laptop, label: 'Laptop', createdAt: '2026-10-01T09:00:00.000Z', lastUsedAt: null },
      { id: phone, label: 'Phone', createdAt: '2026-10-02T09:00:00.000Z', lastUsedAt: null },
    ])
    expect(JSON.stringify(body)).not.toContain('cred-')
    expect(JSON.stringify(body)).not.toContain('cHVibGljLWtleQ')
  })

  it('removes one, and refuses the last one, which stays', async () => {
    const worker = boot()
    const me = await person(worker)
    const laptop = await passkey(me.userId, 'Laptop', '2026-10-01T09:00:00.000Z')
    const phone = await passkey(me.userId, 'Phone', '2026-10-02T09:00:00.000Z')

    const first = await call(worker, me.access, '/v1/admin/account/passkeys/remove', { id: laptop })
    const last = await call(worker, me.access, '/v1/admin/account/passkeys/remove', { id: phone })

    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ outcome: 'removed', id: laptop })
    expect(last.status).toBe(409)
    expect(await last.json()).toMatchObject({ code: 'conflict' })
    expect(await passkeyIds(me.userId)).toEqual([phone])
    expect(await auditOf(me.userId, 'passkey.remove')).toEqual([
      ['ok', null, laptop],
      ['failed', 'conflict', phone],
    ])
  })

  it("refuses another person's passkey, though the person has two of their own", async () => {
    const worker = boot()
    const me = await person(worker)
    await passkey(me.userId, 'Laptop', '2026-10-01T09:00:00.000Z')
    await passkey(me.userId, 'Phone', '2026-10-02T09:00:00.000Z')
    const other = await seedToken(env.DB, SITE_KEY, { role: 'editor' })
    const theirs = await passkey(other.userId, 'Theirs', '2026-10-01T09:00:00.000Z')
    await passkey(other.userId, 'Theirs too', '2026-10-02T09:00:00.000Z')

    const answer = await call(worker, me.access, '/v1/admin/account/passkeys/remove', {
      id: theirs,
    })

    expect(answer.status).toBe(404)
    expect(await passkeyIds(other.userId)).toHaveLength(2)
    expect(await passkeyIds(me.userId)).toHaveLength(2)
  })
})

describe('passkeys and accounts of providers, from the account page', () => {
  const GOOGLE_ONLY = defineConfig({
    ...CONFIG,
    auth: {
      providers: [{ kind: 'google', clientId: 'google-client', clientSecret: 'GOOGLE_SECRET' }],
    },
  })

  it('adds a passkey to the person signed in, which then signs them in', async () => {
    const worker = boot()
    const me = await person(worker)
    const { softAuthenticator } = await import('../support/authenticator.ts')
    const authenticator = await softAuthenticator(PUBLIC_URL)

    const asked = await call(worker, me.access, '/v1/admin/account/passkeys/options', {})
    const { challengeId, options } = await asked.json<{
      challengeId: string
      options: { challenge: string; user: { id: string } }
    }>()
    const added = await call(worker, me.access, '/v1/admin/account/passkeys/verify', {
      challengeId,
      response: await authenticator.register(options),
      label: 'Phone',
    })
    const body = await added.json<{ outcome: string; id: string }>()
    const signIn = await worker.send('/auth/signin/options', { method: 'POST', body: '{}' })
    const challenge = await signIn.json<{ challengeId: string; options: { challenge: string } }>()
    const verified = await worker.send('/auth/signin/verify', {
      method: 'POST',
      body: JSON.stringify({
        challengeId: challenge.challengeId,
        response: await authenticator.authenticate(challenge.options),
      }),
    })

    expect([added.status, body.outcome]).toEqual([201, 'added'])
    expect(await passkeyIds(me.userId)).toEqual([body.id])
    expect(verified.status).toBe(200)
    expect(await auditOf(me.userId, 'passkey.add')).toEqual([['ok', null, body.id]])
  })

  it('refuses a challenge of another person, and adding passkeys when they are off', async () => {
    const worker = boot()
    const me = await person(worker)
    const other = await person(worker)
    const { softAuthenticator } = await import('../support/authenticator.ts')
    const authenticator = await softAuthenticator(PUBLIC_URL)
    const asked = await call(worker, other.access, '/v1/admin/account/passkeys/options', {})
    const { challengeId, options } = await asked.json<{
      challengeId: string
      options: { challenge: string; user: { id: string } }
    }>()
    const off = boot({
      config: defineConfig({ ...GOOGLE_ONLY, auth: { ...GOOGLE_ONLY.auth, passkeys: false } }),
    })
    const offPerson = await person(off)

    const stolen = await call(worker, me.access, '/v1/admin/account/passkeys/verify', {
      challengeId,
      response: await authenticator.register(options),
    })
    const refused = await call(off, offPerson.access, '/v1/admin/account/passkeys/options', {})

    expect(stolen.status).toBe(400)
    expect(await passkeyIds(me.userId)).toEqual([])
    expect(await passkeyIds(other.userId)).toEqual([])
    expect(refused.status).toBe(403)
  })

  it('lists the accounts of providers by the name of their provider, and removes the last passkey of a person who has one', async () => {
    const worker = boot({ config: GOOGLE_ONLY })
    const me = await person(worker)
    const only = await passkey(me.userId, 'Laptop', '2026-10-01T09:00:00.000Z')
    await env.DB.prepare(
      "INSERT INTO identities (id, user_id, provider, subject, email, created_at, updated_at) VALUES ('idn_01JAB3XQ8ZK4M6N2P5R7S9T0VW', ?1, 'google', 'sub-1', 'ada@example.org', ?2, ?2)",
    )
      .bind(me.userId, NOW)
      .run()

    const account = await call(worker, me.access, '/v1/admin/account')
    const removed = await call(worker, me.access, '/v1/admin/account/passkeys/remove', { id: only })

    expect(await account.json()).toMatchObject({
      passkeysEnabled: true,
      identities: [
        {
          id: 'idn_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
          provider: 'google',
          name: 'Google',
          email: 'ada@example.org',
          createdAt: NOW,
        },
      ],
    })
    expect(removed.status).toBe(200)
    expect(await passkeyIds(me.userId)).toEqual([])
  })
})

describe('the apps a person connected', () => {
  it('lists each grant with its client, scopes and site, and marks the admin', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const app = await connectApp(worker, me.cookie, 'Writing agent')

    const body = await (
      await call(worker, me.access, '/v1/admin/account')
    ).json<{ apps: Record<string, unknown>[] }>()

    expect(body.apps).toHaveLength(2)
    expect(body.apps).toContainEqual(
      expect.objectContaining({
        clientId: app.clientId,
        name: 'Writing agent',
        scopes: ['content:read', 'content:write'],
        site: SITE_KEY,
        admin: false,
      }),
    )
    expect(body.apps).toContainEqual(
      expect.objectContaining({ clientId: me.adminClient, name: 'Hollware admin', admin: true }),
    )
  })

  it('refuses and leaves out the apps whose sign-in came before the ways in were closed', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const app = await connectApp(worker, me.cookie, 'Writing agent')
    const closedAt = (at: string) =>
      env.DB.prepare('UPDATE users SET sign_ins_since = ?2 WHERE id = ?1').bind(me.userId, at).run()
    const statuses = async () => [
      (await call(worker, me.access, '/v1/admin/account')).status,
      await mcpStatus(worker, app.access),
    ]
    await env.OAUTH_KV.put(
      `grant:${me.userId}:old`,
      JSON.stringify({
        id: 'old',
        userId: me.userId,
        clientId: app.clientId,
        scope: [],
        metadata: { site: SITE_KEY },
        createdAt: 1,
      }),
    )
    const listed = async () => {
      const body = await (
        await call(worker, me.access, '/v1/admin/account')
      ).json<{ apps: unknown[] }>()
      return body.apps.length
    }

    const before = await listed()
    await closedAt(SIGNED_IN.toISOString())
    const after = [await listed(), ...(await statuses())]
    const kept = await refreshStatus(worker, app.clientId, app.refresh)
    const { status } = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
      grantId: 'old',
    })
    await closedAt(new Date(SIGNED_IN.getTime() + 1).toISOString())

    expect([before, after, kept, status]).toEqual([3, [2, 200, 200], 200, 404])
    expect(await statuses()).toEqual([401, 401])
    const refused = await worker.send('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: app.refresh,
        client_id: app.clientId,
      }).toString(),
    })
    expect([refused.status, await refused.json()]).toEqual([
      400,
      {
        error: 'invalid_grant',
        error_description:
          'The sign-in that connected this app was closed when the person proved their address. Connect the app again.',
      },
    ])
  })

  it("revokes one, whose tokens stop at once, and refuses the admin's", async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const app = await connectApp(worker, me.cookie, 'Writing agent')
    const { apps } = await (
      await call(worker, me.access, '/v1/admin/account')
    ).json<{ apps: { grantId: string; admin: boolean }[] }>()
    const grant = apps.find((a) => !a.admin)?.grantId ?? ''
    const ours = apps.find((a) => a.admin)?.grantId ?? ''
    const before = await mcpStatus(worker, app.access)

    const revoked = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
      grantId: grant,
    })
    const admin = await call(worker, me.access, '/v1/admin/account/apps/revoke', { grantId: ours })

    expect(before).toBe(200)
    expect(revoked.status).toBe(200)
    expect(await revoked.json()).toEqual({ outcome: 'revoked', grantId: grant })
    expect(await mcpStatus(worker, app.access)).toBe(401)
    expect(await refreshStatus(worker, app.clientId, app.refresh)).toBe(400)
    expect(admin.status).toBe(409)
    expect((await call(worker, me.access, '/v1/admin/account')).status).toBe(200)
    expect(await auditOf(me.userId, 'app.revoke')).toEqual([
      ['ok', null, grant],
      ['failed', 'conflict', ours],
    ])
  })

  it("refuses another person's grant, which keeps working", async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const other = await person(worker)
    const theirs = await connectApp(worker, other.cookie, 'Their agent')
    const { apps } = await (
      await call(worker, other.access, '/v1/admin/account')
    ).json<{ apps: { grantId: string; admin: boolean }[] }>()
    const grant = apps.find((a) => !a.admin)?.grantId ?? ''

    const answer = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
      grantId: grant,
    })

    expect(answer.status).toBe(404)
    expect(await mcpStatus(worker, theirs.access)).toBe(200)
  })
})

describe("a person's sessions", () => {
  it("ends every session of the person, and the admin's grants, and no one else's", async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const elsewhere = await sessionOf(me.userId)
    const app = await connectApp(worker, me.cookie, 'Writing agent')
    const other = await person(worker)

    const answer = await call(worker, me.access, '/v1/admin/account/sessions/end', {})

    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ outcome: 'ended', sessions: 2, adminGrants: 1 })
    expect(await sessionCount(me.userId)).toBe(0)
    expect(await authorizeWith(worker, me.adminClient, elsewhere)).toBe('/signin')
    expect(await authorizeWith(worker, me.adminClient, me.cookie)).toBe('/signin')
    expect((await call(worker, me.access, '/v1/admin/account')).status).toBe(401)
    expect(await mcpStatus(worker, app.access)).toBe(200)
    expect(await sessionCount(other.userId)).toBe(1)
    expect(await authorizeWith(worker, other.adminClient, other.cookie)).toBe('/admin/callback')
  })

  it.each([
    ['closed ones', undefined, 'admin'],
    ['of other apps', SIGNED_IN.toISOString(), 'another'],
  ])(
    'finds the open grant of the admin behind a thousand %s, to end and to refuse',
    async (_, signedInAt, client) => {
      const worker = boot()
      const me = await person(worker)
      await env.DB.prepare('UPDATE users SET sign_ins_since = ?2 WHERE id = ?1')
        .bind(me.userId, SIGNED_IN.toISOString())
        .run()
      const listed = await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })
      const mine = listed.keys[0]?.name.split(':')[2]
      const clientId = client === 'admin' ? me.adminClient : client
      await Promise.all(
        Array.from({ length: 1000 }, (_unused, at) => {
          const id = `!${String(at).padStart(4, '0')}`
          return env.OAUTH_KV.put(
            `grant:${me.userId}:${id}`,
            JSON.stringify({
              id,
              userId: me.userId,
              clientId,
              scope: [],
              createdAt: 1,
              metadata: { site: SITE_KEY, signedInAt },
            }),
          )
        }),
      )

      const revoked = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
        grantId: mine,
      })
      const answer = await call(worker, me.access, '/v1/admin/account/sessions/end', {})

      expect(revoked.status).toBe(409)
      expect(await answer.json()).toEqual({ outcome: 'ended', sessions: 1, adminGrants: 1 })
    },
  )

  it('signs one browser out: its session and cookie end, the other browser stays in', async () => {
    const worker = boot()
    const me = await person(worker)
    const elsewhere = await sessionOf(me.userId)

    const answer = await worker.send('/authorize/signout', {
      method: 'POST',
      headers: { cookie: me.cookie, origin: PUBLIC_URL },
    })
    const forged = await worker.send('/authorize/signout', {
      method: 'POST',
      headers: { cookie: elsewhere, origin: 'https://evil.example' },
    })

    expect(answer.status).toBe(200)
    expect(answer.headers.get('set-cookie')).toBe(
      'hollware_session=; HttpOnly; Secure; SameSite=Lax; Path=/authorize; Max-Age=0',
    )
    expect(await sessionCount(me.userId)).toBe(1)
    expect(await authorizeWith(worker, me.adminClient, me.cookie)).toBe('/signin')
    expect(forged.status).toBe(403)
    expect(await authorizeWith(worker, me.adminClient, elsewhere)).toBe('/admin/callback')
  })
})

describe("a person's name and the labels of their passkeys", () => {
  it('renames one of their passkeys, never another person’s, and refuses an empty label, each in the activity log', async () => {
    const worker = boot()
    const me = await person(worker)
    const other = await person(worker)
    const laptop = await passkey(me.userId, 'Laptop', '2026-10-01T09:00:00.000Z')
    const theirs = await passkey(other.userId, 'Theirs', '2026-10-01T09:00:00.000Z')

    const renamed = await call(worker, me.access, '/v1/admin/account/passkeys/rename', {
      id: laptop,
      label: '  Work   laptop ',
    })
    const stolen = await call(worker, me.access, '/v1/admin/account/passkeys/rename', {
      id: theirs,
      label: 'Mine now',
    })
    const empty = await call(worker, me.access, '/v1/admin/account/passkeys/rename', {
      id: laptop,
      label: '   ',
    })

    expect([renamed.status, stolen.status, empty.status]).toEqual([200, 404, 400])
    const labels = await env.DB.prepare('SELECT id, label FROM passkeys WHERE id IN (?1, ?2)')
      .bind(laptop, theirs)
      .all<{ id: string; label: string }>()
    expect(Object.fromEntries(labels.results.map((row) => [row.id, row.label]))).toEqual({
      [laptop]: 'Work laptop',
      [theirs]: 'Theirs',
    })
    expect(await auditOf(me.userId, 'passkey.rename')).toEqual([
      ['ok', null, laptop],
      ['failed', 'not_found', theirs],
      ['failed', 'invalid_input', null],
    ])
  })

  it('changes the name of the person signed in, and only theirs, and logs a name it refuses', async () => {
    const worker = boot()
    const me = await person(worker)
    const other = await person(worker)
    const nameOf = async (userId: string) =>
      (
        await env.DB.prepare('SELECT name FROM users WHERE id = ?1')
          .bind(userId)
          .first<{ name: string | null }>()
      )?.name

    const before = await nameOf(other.userId)
    const renamed = await call(worker, me.access, '/v1/admin/account/name', {
      name: 'Ada Lovelace',
    })
    const tooLong = await call(worker, me.access, '/v1/admin/account/name', {
      name: 'a'.repeat(101),
    })
    const me2 = await (
      await call(worker, me.access, '/v1/admin/me')
    ).json<{
      user: { name: string }
    }>()

    expect([renamed.status, tooLong.status]).toEqual([200, 400])
    expect(me2.user.name).toBe('Ada Lovelace')
    expect(await nameOf(other.userId)).toBe(before)
    expect(await auditOf(me.userId, 'account.rename')).toEqual([
      ['ok', null, me.userId],
      ['failed', 'invalid_input', null],
    ])
  })
})

describe('a former member', () => {
  const pending = async () =>
    (await env.DB.prepare('SELECT count(*) AS n FROM grant_cleanups').first<number>('n')) ?? -1
  const drain = async () => {
    for (let step = 0; step < 20 && (await pending()) > 0; step++) {
      await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    }
  }

  it('is anonymized by an owner once removed, listed until then, and the apps they had end', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const owner = await person(worker)
    const leaving = await person(worker)
    const app = await connectApp(worker, leaving.cookie, 'Their agent')
    const editor = await adminToken(worker, 'editor')
    const former = async () =>
      (
        await (
          await call(worker, owner.access, '/v1/admin/people')
        ).json<{ former: { id: string; name: string | null }[] }>()
      ).former
    const anonymize = (token: string) =>
      call(worker, token, '/v1/admin/people/anonymize', { userId: leaving.userId })

    const early = await anonymize(owner.access)
    const listedEarly = await former()
    await call(worker, owner.access, '/v1/admin/people/remove', { userId: leaving.userId })
    const listed = await former()
    const refused = await anonymize(editor)
    const done = await anonymize(owner.access)
    const again = await anonymize(owner.access)

    await drain()

    expect([early.status, refused.status, done.status, again.status]).toEqual([409, 403, 200, 404])
    expect(await done.json()).toEqual({ outcome: 'gone' })
    expect(listedEarly.map((one) => one.id)).not.toContain(leaving.userId)
    expect(listed).toContainEqual({ id: leaving.userId, name: 'Test user' })
    expect((await former()).map((one) => one.id)).not.toContain(leaving.userId)
    const held = async (kind: string) =>
      (await env.OAUTH_KV.list({ prefix: `${kind}:${leaving.userId}:` })).keys.length
    expect([await held('grant'), await held('token')]).toEqual([0, 0])
    expect(await refreshStatus(worker, app.clientId, app.refresh)).toBe(400)
    expect(await auditOf(owner.userId, 'member.anonymize')).toEqual([
      ['failed', 'conflict', null],
      ['ok', null, null],
      ['failed', 'not_found', null],
    ])
  })

  const leaver = async (worker: Booted, owner: { readonly access: string }) => {
    const leaving = await person(worker)
    const apps = `grant:${leaving.userId}:`
    const connect = async (id: string, site: string, tokens = 0) => {
      await env.OAUTH_KV.put(
        `${apps}${id}`,
        JSON.stringify({
          id,
          userId: leaving.userId,
          clientId: 'app',
          scope: [],
          createdAt: 1,
          metadata: { site },
        }),
      )
      await Promise.all(
        Array.from({ length: tokens }, (_, at) =>
          env.OAUTH_KV.put(`token:${leaving.userId}:${id}:${String(at).padStart(4, '0')}`, '{}'),
        ),
      )
    }
    const stays = () =>
      env.DB.batch([
        env.DB.prepare(
          "INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES ('elsewhere', ?1, ?1)",
        ).bind(NOW),
        env.DB.prepare(
          "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, 'elsewhere', ?2, 'editor', ?3, ?3)",
        ).bind(`mbr_${leaving.userId}`, leaving.userId, NOW),
      ])
    const leaves = async () => {
      await call(worker, owner.access, '/v1/admin/people/remove', { userId: leaving.userId })
      return (
        await call(worker, owner.access, '/v1/admin/people/anonymize', { userId: leaving.userId })
      ).json()
    }
    const left = async (prefix = '') =>
      (await env.OAUTH_KV.list({ prefix: `${apps}${prefix}` })).keys.map(({ name }) =>
        name.slice(apps.length),
      )
    const tokens = async () =>
      (await env.OAUTH_KV.list({ prefix: `token:${leaving.userId}:` })).keys.length
    for (const prefix of [apps, `token:${leaving.userId}:`]) {
      for (const { name } of (await env.OAUTH_KV.list({ prefix })).keys) {
        await env.OAUTH_KV.delete(name)
      }
    }
    return { ...leaving, connect, stays, leaves, left, tokens }
  }

  const counting = () => {
    const spent = { kv: 0, db: 0 }
    const statement = (prepared: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(prepared, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          return (...args: unknown[]) => {
            if (name === 'bind') return statement(Reflect.apply(value, target, args))
            if (['first', 'run', 'all', 'raw'].includes(String(name))) spent.db += 1
            return Reflect.apply(value, target, args)
          }
        },
      })
    const db = new Proxy(env.DB, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'prepare') return value.bind(target)
        return (query: string) => statement(target.prepare(query))
      },
    })
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          if (['get', 'list', 'put', 'delete'].includes(String(name))) spent.kv += 1
          return Reflect.apply(value, target, args)
        }
      },
    })
    return { spent, db, kv }
  }

  it.each([
    ['anonymized', 1000, 0, 7, ['elsewhere']],
    ['gone', 0, 0, 1, []],
    ['gone', 0, 119, 4, []],
  ])(
    'answers %s, and the cron keeps of their apps those of the sites they are still in, after %i others and %i more of the site, in %i steps of 200 operations at most',
    async (outcome, others, more, steps, kept) => {
      const { spent, db, kv } = counting()
      await drain()
      const worker = boot()
      const owner = await person(worker)
      const leaving = await leaver(worker, owner)
      const pad = (at: number) => String(at).padStart(4, '0')
      await Promise.all([
        ...Array.from({ length: others }, (_, at) => leaving.connect(`0${pad(at)}`, 'elsewhere')),
        ...Array.from({ length: more }, (_, at) => leaving.connect(`1${pad(at)}`, SITE_KEY, 2)),
        leaving.connect(SITE_KEY, SITE_KEY, 2),
        leaving.connect('elsewhere', 'elsewhere', 2),
      ])
      if (outcome === 'anonymized') await leaving.stays()

      const answer = await leaving.leaves()
      const counted: number[][] = []
      while ((await pending()) > 0 && counted.length < 20) {
        spent.kv = 0
        spent.db = 0
        await stepGrantCleanups(db, kv, NOW)
        counted.push([spent.kv, spent.db])
      }

      expect(answer).toEqual({ outcome })
      expect(counted).toHaveLength(steps)
      expect(Math.max(...counted.map(([operations]) => operations ?? 0))).toBeLessThanOrEqual(200)
      expect(Math.max(...counted.map(([, queries]) => queries ?? 0))).toBeLessThanOrEqual(10)
      expect(await leaving.left('0')).toHaveLength(others)
      expect(await leaving.left('1')).toEqual([])
      expect(await leaving.tokens()).toBe(kept.length * 2)
      const held = await Promise.all(
        [SITE_KEY, 'elsewhere'].map(async (id) =>
          (await env.OAUTH_KV.get(`grant:${leaving.userId}:${id}`)) === null ? [] : [id],
        ),
      )
      expect(held.flat()).toEqual(kept)
    },
  )

  it('spends 9 D1 queries on three cleanups in one step, and leaves the rest to the next', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.stays()
    await leaving.connect('elsewhere', 'elsewhere')
    await leaving.leaves()
    await env.DB.batch(
      Array.from({ length: 59 }, (_, at) =>
        env.DB.prepare(
          "INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES (?1, 'elsewhere', ?2, 1, ?3, ?3)",
        ).bind(
          `anm_many_${at}`,
          `usr_many_${at}`,
          `2099-01-01T00:00:${String(at).padStart(2, '0')}.000Z`,
        ),
      ),
    )
    const { spent, db, kv } = counting()

    await stepGrantCleanups(db, kv, NOW)

    expect([spent.kv, spent.db, await pending()]).toEqual([4, 9, 57])
    await drain()
  })

  it('ends an app at once and deletes its tokens over the next steps, when they outnumber a step', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 300)
    await leaving.leaves()
    const { spent, db, kv } = counting()

    await stepGrantCleanups(db, kv, NOW)
    const first = [
      spent.kv,
      spent.db,
      await leaving.left(),
      await leaving.tokens(),
      await pending(),
    ]
    spent.kv = 0
    spent.db = 0
    await stepGrantCleanups(db, kv, NOW)

    expect(first).toEqual([199, 3, [], 105, 1])
    expect([
      spent.kv,
      spent.db,
      await leaving.left(),
      await leaving.tokens(),
      await pending(),
    ]).toEqual([108, 4, [], 0, 0])
  })

  it('starts no other cleanup once a step spent its 200 operations', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 195)
    await leaving.leaves()
    await env.DB.batch(
      [1, 2].map((at) =>
        env.DB.prepare(
          'INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?4)',
        ).bind(`anm_after_${at}`, SITE_KEY, `usr_after_${at}`, `2099-01-01T00:00:0${at}.000Z`),
      ),
    )
    const { spent, db, kv } = counting()

    await stepGrantCleanups(db, kv, NOW)

    expect([spent.kv, spent.db, await leaving.tokens(), await pending()]).toEqual([200, 6, 0, 1])
    await drain()
  })

  it('takes the tokens of an app up at the next minute on the page of apps it was on', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.stays()
    await Promise.all([
      ...Array.from({ length: 50 }, (_, at) =>
        leaving.connect(`0${String(at).padStart(4, '0')}`, 'elsewhere'),
      ),
      leaving.connect(SITE_KEY, SITE_KEY, 200),
    ])
    await leaving.leaves()
    const { spent, db, kv } = counting()

    await stepGrantCleanups(db, kv, NOW)
    const first = [spent.kv, spent.db, await leaving.tokens()]
    spent.kv = 0
    spent.db = 0
    await stepGrantCleanups(db, kv, NOW)

    expect([first, [spent.kv, spent.db, await leaving.tokens(), await pending()]]).toEqual([
      [199, 6, 56],
      [59, 4, 0, 0],
    ])
    expect(await leaving.left('0')).toHaveLength(50)
  })

  it('takes the tokens of an app up at the next minute where KV paged them, past empty pages', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    let apps = 0
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'list') return value.bind(target)
        return (options: KVNamespaceListOptions) => {
          if (!options.prefix?.startsWith('token:')) {
            apps += 1
            return target.list(options)
          }
          const page = Number((options.cursor ?? 'p0').slice(1))
          if (page === 500) return target.list({ prefix: options.prefix })
          return Promise.resolve({
            keys: [],
            list_complete: false,
            cursor: `p${String(page + 1)}`,
            cacheStatus: null,
          })
        }
      },
    })

    await stepGrantCleanups(env.DB, kv, NOW)
    await stepGrantCleanups(env.DB, kv, NOW)
    const second = [apps, await leaving.left(), await leaving.tokens()]
    await stepGrantCleanups(env.DB, kv, NOW)

    expect([second, [apps, await leaving.tokens(), await pending()]]).toEqual([
      [1, [], 1],
      [2, 0, 0],
    ])
  })

  it('follows the tokens of an app past a page KV answers empty but not complete', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'list') return value.bind(target)
        return (options: KVNamespaceListOptions) => {
          if (!options.prefix?.startsWith('token:')) return target.list(options)
          if (options.cursor === 'empty') return target.list({ prefix: options.prefix })
          return Promise.resolve({
            keys: [],
            list_complete: false,
            cursor: 'empty',
            cacheStatus: null,
          })
        }
      },
    })

    await stepGrantCleanups(env.DB, kv, NOW)

    expect([await leaving.left(), await leaving.tokens(), await pending()]).toEqual([[], 0, 0])
  })

  it('ends every app of a page before it lists their tokens, so a return then finds them ended', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(`${SITE_KEY}-1`, SITE_KEY, 1)
    await leaving.connect(`${SITE_KEY}-2`, SITE_KEY, 1)
    await leaving.leaves()
    const seen: string[][] = []
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'list') return value.bind(target)
        return async (options: KVNamespaceListOptions) => {
          if (options.prefix?.startsWith('token:')) seen.push(await leaving.left())
          return target.list(options)
        }
      },
    })

    await stepGrantCleanups(env.DB, kv, NOW)

    expect([seen, await leaving.tokens(), await pending()]).toEqual([[[], []], 0, 0])
  })

  it('takes the tokens of every app of a page up at the next minute, each from its own start', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(`${SITE_KEY}-1`, SITE_KEY, 300)
    await leaving.connect(`${SITE_KEY}-2`, SITE_KEY, 1)
    await leaving.leaves()
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'list') return value.bind(target)
        return async (options: KVNamespaceListOptions) => {
          const [prefix = '', cursor] = (options.cursor ?? '').split('|')
          if (cursor !== undefined && prefix !== options.prefix) throw new Error('foreign cursor')
          const page = await target.list({ ...options, cursor: cursor ?? null })
          return page.list_complete
            ? page
            : { ...page, cursor: `${options.prefix ?? ''}|${page.cursor}` }
        }
      },
    })

    await stepGrantCleanups(env.DB, kv, NOW)
    const first = await leaving.tokens()
    await stepGrantCleanups(env.DB, kv, NOW)

    expect([first, await leaving.left(), await leaving.tokens(), await pending()]).toEqual([
      108,
      [],
      0,
      0,
    ])
  })

  it('stops its step at an app KV lists but cannot read yet, and takes it at the next minute', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.stays()
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    let unread = true
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'get') return value.bind(target)
        return (...args: Parameters<KVNamespace['get']>) => {
          if (!unread) return Reflect.apply(value, target, args)
          unread = false
          return Promise.resolve(null)
        }
      },
    })

    await stepGrantCleanups(env.DB, kv, NOW)
    const first = [await leaving.left(), await pending()]
    await stepGrantCleanups(env.DB, kv, NOW)

    expect(first).toEqual([[SITE_KEY], 1])
    expect([await leaving.left(), await leaving.tokens(), await pending()]).toEqual([[], 0, 0])
  })

  it('keeps the app of someone who came back and left again without being anonymized', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.stays()
    await leaving.leaves()
    await env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
    )
      .bind(`mbr_back_${leaving.userId}`, SITE_KEY, leaving.userId, NOW)
      .run()
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await call(worker, owner.access, '/v1/admin/people/remove', { userId: leaving.userId })

    await drain()

    expect([await leaving.left(), await leaving.tokens(), await pending()]).toEqual([
      [SITE_KEY],
      1,
      0,
    ])
  })

  it.each([
    ['comes back', 0],
    ['is anonymized again after coming back', 1],
  ])(
    'leaves the apps alone when the person %s while the cron reads their page',
    async (_, again) => {
      await drain()
      const worker = boot()
      const owner = await person(worker)
      const leaving = await leaver(worker, owner)
      await leaving.connect(SITE_KEY, SITE_KEY)
      await leaving.stays()
      await leaving.leaves()
      const kv = new Proxy(env.OAUTH_KV, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          if (name !== 'list') return value.bind(target)
          return async (...args: Parameters<KVNamespace['list']>) => {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
            )
              .bind(`mbr_back_${leaving.userId}`, SITE_KEY, leaving.userId, NOW)
              .run()
            if (again === 1) await leaving.leaves()
            return target.list(...args)
          }
        },
      })

      await stepGrantCleanups(env.DB, kv, NOW)

      expect(await leaving.left()).toEqual([SITE_KEY])
      expect(await pending()).toBe(again)
    },
  )

  it('ends its step when another finished the cleanup it was on', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const first = await leaver(worker, owner)
    const second = await leaver(worker, owner)
    await first.connect(SITE_KEY, SITE_KEY)
    await second.connect(SITE_KEY, SITE_KEY)
    await first.leaves()
    await second.leaves()
    await env.DB.prepare(
      "UPDATE grant_cleanups SET created_at = '2026-01-01T00:00:00.000Z' WHERE user_id = ?1",
    )
      .bind(first.userId)
      .run()
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'delete') return value.bind(target)
        return async (key: string) => {
          await target.delete(key)
          if (key === `grant:${first.userId}:${SITE_KEY}`) {
            await env.DB.prepare('DELETE FROM grant_cleanups WHERE user_id = ?1')
              .bind(first.userId)
              .run()
          }
        }
      },
    })

    await stepGrantCleanups(env.DB, kv, NOW)

    expect([await first.left(), await second.left(), await pending()]).toEqual([[], [SITE_KEY], 1])
  })

  it.each(['grant:', 'token:'])(
    'takes a step that failed to delete a %s key again at the next minute',
    async (key) => {
      await drain()
      let failing = true
      const kv = new Proxy(env.OAUTH_KV, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          return (...args: unknown[]) => {
            if (failing && name === 'delete' && String(args[0]).startsWith(key)) {
              failing = false
              return Promise.reject(new Error('KV is down'))
            }
            return value.apply(target, args)
          }
        },
      })
      const worker = boot()
      const owner = await person(worker)
      const leaving = await leaver(worker, owner)
      await leaving.connect(SITE_KEY, SITE_KEY, 1)
      await leaving.leaves()

      const failed = await stepGrantCleanups(env.DB, kv, NOW).then(
        () => 'ended',
        () => 'failed',
      )
      const held = await pending()
      await stepGrantCleanups(env.DB, kv, NOW)

      expect([failed, held, await pending()]).toEqual(['failed', 1, 0])
      expect([await leaving.left(), await leaving.tokens()]).toEqual([[], 0])
    },
  )

  it('has the cron end the app they connected, as the OAuth provider itself sees it', async () => {
    await drain()
    const worker = boot({ config: WITH_REGISTRATION })
    const owner = await person(worker)
    const leaving = await person(worker)
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES ('elsewhere', ?1, ?1)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, 'elsewhere', ?2, 'editor', ?3, ?3)",
      ).bind(`mbr_${leaving.userId}`, leaving.userId, NOW),
    ])
    const app = await connectApp(worker, leaving.cookie, 'Their agent')
    const provider = createOAuth({
      sites: new Set([SITE_KEY]),
      clock: { now: () => new Date(NOW) },
      dynamicClientRegistration: true,
      decideWith: null,
      adminPath: '/admin',
      log: () => {},
    })(PUBLIC_URL).authorizationServer.getOAuthApi(worker.env)
    const seen = async () => [
      (await provider.listUserGrants(leaving.userId)).items.map(({ clientId }) => clientId).sort(),
      (await provider.unwrapToken(app.access)) === null,
    ]
    const before = await seen()
    await call(worker, owner.access, '/v1/admin/people/remove', { userId: leaving.userId })
    const done = await call(worker, owner.access, '/v1/admin/people/anonymize', {
      userId: leaving.userId,
    })

    await drain()

    expect(await done.json()).toEqual({ outcome: 'anonymized' })
    expect([before, await seen()]).toEqual([
      [[leaving.adminClient, app.clientId].sort(), false],
      [[], true],
    ])
    expect(await refreshStatus(worker, app.clientId, app.refresh)).toBe(400)
  })

  it('is anonymized in the SiteStore of the site, in the assets they uploaded', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const owner = await person(worker)
    const leaving = await person(worker)
    const object = siteDb(env, SITE_KEY)
    await object
      .prepare(
        `INSERT INTO assets (id, site_id, sha256, format, width, height, bytes, widths, original_format, original_bytes, alt, filename, created_by, created_at, updated_at)
          VALUES ('ast_theirs', ?1, ?2, 'image/webp', 640, 480, 1234, '[640]', 'image/png', 2345, 'A diagram', 'diagram.png', ?3, ?4, ?4)`,
      )
      .bind(SITE_KEY, 'e'.repeat(64), leaving.userId, NOW)
      .run()

    await call(worker, owner.access, '/v1/admin/people/remove', { userId: leaving.userId })
    const done = await call(worker, owner.access, '/v1/admin/people/anonymize', {
      userId: leaving.userId,
    })

    expect(await done.json()).toEqual({ outcome: 'gone' })
    expect(
      await object
        .prepare("SELECT created_by FROM assets WHERE id = 'ast_theirs'")
        .first<string>('created_by'),
    ).toBe(FORMER_PERSON)
  })
})
