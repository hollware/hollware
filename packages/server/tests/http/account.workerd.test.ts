import { defineConfig, FORMER_PERSON, HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import {
  addPasskey,
  createSession,
  findSession,
  signOutEverywhere,
} from '../../src/identity/store.ts'
import { adminClientIds, isPending, rememberClients } from '../../src/oauth/admin.ts'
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

async function sessionOf(userId: string, at = SIGNED_IN): Promise<string> {
  const session = await createSession(connect(env.DB), {
    userId,
    now: at,
    hours: 12,
    method: 'passkey',
  })
  return `hollware_session=${session.secret}`
}

async function signInAdmin(worker: Booted, cookie: string) {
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
  const { access_token: access, refresh_token: refresh } = await tokens.json<{
    access_token: string
    refresh_token: string
  }>()
  return { access, refresh, adminClient: admin.clientId, resource: admin.resource }
}

async function person(worker: Booted) {
  const { userId } = await seedToken(env.DB, SITE_KEY, { role: 'owner' })
  const cookie = await sessionOf(userId)
  return { userId, cookie, ...(await signInAdmin(worker, cookie)) }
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

async function refreshStatus(
  worker: Booted,
  clientId: string,
  refresh: string,
  resource = MCP,
): Promise<number> {
  return (await refreshWith(worker, clientId, refresh, resource)).status
}

async function refreshWith(
  worker: Booted,
  clientId: string,
  refresh: string,
  resource = MCP,
): Promise<Response> {
  return await worker.send('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refresh,
      client_id: clientId,
      resource,
    }).toString(),
  })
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

const pending = async () =>
  (await env.DB.prepare(
    `SELECT (SELECT count(*) FROM grant_cleanups) + (SELECT count(*) FROM admin_sign_outs)
      + (SELECT count(*) FROM grant_drains WHERE pass <> 2 OR cursor IS NOT NULL) AS n`,
  ).first<number>('n')) ?? -1

const drain = async (most = 40) => {
  for (let step = 0; step < most && (await pending()) > 0; step++) {
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
  }
}

const minutes = (after: number) => new Date(Date.parse(NOW) + after * 60_000).toISOString()

const LATER = minutes(5)

const fresh = async () => {
  await drain()
  await env.DB.prepare('DELETE FROM grant_drains').run()
}

const unreadable = (kv: KVNamespace): KVNamespace =>
  new Proxy(kv, {
    get(target, name) {
      if (name === 'get')
        return (key: string, ...args: unknown[]) =>
          key.startsWith('hollware:admin-client:')
            ? Promise.reject(new Error('KV unavailable'))
            : Reflect.apply(target.get.bind(target), target, [key, ...args])
      const value: unknown = Reflect.get(target, name)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

const listed = () =>
  env.DB.prepare('INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)')
    .bind(SITE_KEY, NOW)
    .run()

const counting = () => {
  const spent = { kv: 0, db: 0 }
  const unwrapped = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  const statement = (prepared: D1PreparedStatement): D1PreparedStatement => {
    const counted = new Proxy(prepared, {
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
    unwrapped.set(counted, prepared)
    return counted
  }
  const db = new Proxy(env.DB, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name)
      if (typeof value !== 'function') return value
      if (name === 'batch') {
        return (statements: D1PreparedStatement[]) => {
          spent.db += statements.length
          return target.batch(statements.map((one) => unwrapped.get(one) ?? one))
        }
      }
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
  const steps = async (most: number) => {
    const counted: number[][] = []
    while ((await pending()) > 0 && counted.length < most) {
      spent.kv = 0
      spent.db = 0
      await stepGrantCleanups(db, kv, NOW)
      counted.push([spent.kv, spent.db])
    }
    return counted
  }
  return { spent, db, kv, steps }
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
          'The sign-in that connected this app was closed when the person proved their address or signed out everywhere. Connect the app again.',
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
    const grants = async () =>
      (await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })).keys.length

    const answer = await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const refused = [
      (await call(worker, me.access, '/v1/admin/account')).status,
      await refreshStatus(worker, me.adminClient, me.refresh, me.resource),
    ]
    const again = await signInAdmin(worker, await sessionOf(me.userId, new Date(NOW)))
    await env.OAUTH_KV.put(
      `grant:${me.userId}:!old`,
      JSON.stringify({
        id: '!old',
        userId: me.userId,
        clientId: 'a-client-no-admin-registered',
        scope: [],
        createdAt: 1,
        metadata: { site: SITE_KEY, signedInAt: SIGNED_IN.toISOString(), admin: true },
      }),
    )
    const held = await grants()
    const listed = await (
      await call(worker, again.access, '/v1/admin/account')
    ).json<{ apps: { admin: boolean }[] }>()
    const old = await call(worker, again.access, '/v1/admin/account/apps/revoke', {
      grantId: '!old',
    })
    const reached = (await call(worker, again.access, '/v1/admin/account')).status
    await drain()
    const survived = [
      await grants(),
      (await call(worker, again.access, '/v1/admin/account')).status,
    ]
    worker.clock.set(LATER)
    const twice = await call(worker, again.access, '/v1/admin/account/sessions/end', {})
    await drain()

    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ outcome: 'ended', sessions: 2 })
    expect(await sessionCount(me.userId)).toBe(0)
    expect(await authorizeWith(worker, me.adminClient, elsewhere)).toBe('/signin')
    expect(await authorizeWith(worker, me.adminClient, me.cookie)).toBe('/signin')
    expect(refused).toEqual([401, 400])
    expect(listed.apps.filter((one) => one.admin)).toHaveLength(1)
    expect(listed.apps).toHaveLength(2)
    expect([old.status, reached, twice.status]).toEqual([404, 200, 200])
    expect([held, survived, await grants()]).toEqual([3, [2, 200], 1])
    expect((await call(worker, again.access, '/v1/admin/account')).status).toBe(401)
    expect(await mcpStatus(worker, app.access)).toBe(200)
    expect(await refreshStatus(worker, app.clientId, app.refresh)).toBe(200)
    expect(await sessionCount(other.userId)).toBe(1)
    expect((await call(worker, other.access, '/v1/admin/account')).status).toBe(200)
    expect(await authorizeWith(worker, other.adminClient, other.cookie)).toBe('/admin/callback')
  })

  it('refuses a registered client issued without a sign-in method before cleanup runs', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const prior = await connectApp(worker, me.cookie, 'Previous registration')
    await env.DB.prepare(
      "INSERT INTO _hollware_meta (key,value) VALUES ('hollware:admin-client:https://prior.example/callback',?1)",
    )
      .bind(prior.clientId)
      .run()
    expect(await mcpStatus(worker, prior.access)).toBe(200)
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    expect(await mcpStatus(worker, prior.access)).toBe(401)
  })

  it('refuses a client D1 already registers as the admin while KV cannot import pending origins', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const prior = await connectApp(worker, me.cookie, 'Recorded registration')
    await env.DB.prepare(
      "INSERT INTO _hollware_meta (key,value) VALUES ('hollware:admin-client:https://recorded.example/callback',?1)",
    )
      .bind(prior.clientId)
      .run()
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://old.example')
    Reflect.set(worker.env, 'OAUTH_KV', unreadable(env.OAUTH_KV))
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})

    expect([
      await mcpStatus(worker, prior.access),
      await refreshStatus(worker, prior.clientId, prior.refresh),
    ]).toEqual([401, 400])
    Reflect.set(worker.env, 'OAUTH_KV', env.OAUTH_KV)
    await drain()
  })

  it("treats as the admin's a grant of the admin written before grants were marked: listed, refused at renewal and ended when the person signs out everywhere", async () => {
    await fresh()
    const worker = boot()
    const me = await person(worker)
    const marks: unknown[] = []
    for (const { name } of (await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })).keys) {
      const held = await env.OAUTH_KV.get<{ metadata: Record<string, unknown> }>(name, 'json')
      if (held === null) continue
      const { admin: marked, ...metadata } = held.metadata
      marks.push(marked)
      await env.OAUTH_KV.put(name, JSON.stringify({ ...held, metadata }))
    }

    const { apps } = await (
      await call(worker, me.access, '/v1/admin/account')
    ).json<{ apps: { admin: boolean }[] }>()
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const renewed = await refreshStatus(worker, me.adminClient, me.refresh, me.resource)
    await drain()

    expect([marks, apps.map((app) => app.admin), renewed]).toEqual([[true], [true], 400])
    expect((await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })).keys).toEqual([])
  })

  it.each([
    [147, 200],
    [148, 150],
  ])(
    'runs the sign-out page only if it fits after draining %i tokens',
    async (tokens, operations) => {
      await fresh()
      const worker = boot()
      const me = await person(worker)
      await Promise.all(
        Array.from({ length: 60 }, (_, at) => {
          const id = `!${String(at).padStart(4, '0')}`
          return env.OAUTH_KV.put(
            `grant:${me.userId}:${id}`,
            JSON.stringify({
              id,
              userId: me.userId,
              clientId: me.adminClient,
              scope: [],
              createdAt: 1,
              metadata: { site: SITE_KEY, signedInAt: SIGNED_IN.toISOString(), admin: true },
            }),
          )
        }),
      )
      await call(worker, me.access, '/v1/admin/account/sessions/end', {})
      await env.DB.prepare(
        "INSERT INTO grant_drains (id, site_id, name, pass, created_at, updated_at) VALUES ('anm_full', ?1, 'grant:usr_full:app', 0, ?2, ?2)",
      )
        .bind(SITE_KEY, NOW)
        .run()
      await Promise.all(
        Array.from({ length: tokens }, (_, at) =>
          env.OAUTH_KV.put(`token:usr_full:app:${String(at).padStart(4, '0')}`, '{}'),
        ),
      )
      const counter = counting()

      await stepGrantCleanups(counter.db, counter.kv, NOW)

      expect(counter.spent.kv).toBe(operations)
    },
  )

  it('keeps each origin a sign-out everywhere has left to import once, when another sign-out arrives during the import', async () => {
    const worker = boot()
    const me = await person(worker)
    const both = 'https://a.example https://b.example'
    const out = () =>
      signOutEverywhere(connect(env.DB), {
        origins: both,
        userId: me.userId,
        site: SITE_KEY,
        at: NOW,
      })
    await out()
    await env.DB.prepare("UPDATE admin_sign_outs SET origins='https://b.example' WHERE user_id=?1")
      .bind(me.userId)
      .run()
    await out()

    expect(
      await env.DB.prepare('SELECT origins FROM admin_sign_outs WHERE user_id=?1')
        .bind(me.userId)
        .first('origins'),
    ).toBe(both)
    await drain()
  })

  it('keeps the later of two sign-outs everywhere that finish in the other order, and the sessions opened since the later', async () => {
    const worker = boot()
    const me = await person(worker)
    const out = (at: string) =>
      signOutEverywhere(connect(env.DB), { userId: me.userId, site: SITE_KEY, at })

    await env.DB.prepare('UPDATE users SET updated_at = ?1 WHERE id = ?2')
      .bind(NOW, me.userId)
      .run()
    await out(NOW)
    await out(LATER)
    await sessionOf(me.userId, new Date(LATER))
    await sessionOf(me.userId, new Date(minutes(6)))
    const ended = await out(NOW)

    expect([
      ended,
      await env.DB.prepare(
        `SELECT u.admin_sign_ins_since AS since, s.closed_before AS closed, u.updated_at AS person, s.updated_at AS job,s.created_at AS queued,
            (SELECT count(*) FROM sessions WHERE user_id = u.id) AS sessions
          FROM users AS u JOIN admin_sign_outs AS s ON s.user_id = u.id WHERE u.id = ?1`,
      )
        .bind(me.userId)
        .first(),
    ]).toEqual([
      0,
      { since: LATER, closed: LATER, person: LATER, job: LATER, queued: LATER, sessions: 2 },
    ])
  })

  it('counts only the sessions a sign-out everywhere ended, not one an earlier sign-out closed or one that expired', async () => {
    const worker = boot()
    const me = await person(worker)
    const out = (at: string) =>
      signOutEverywhere(connect(env.DB), { userId: me.userId, site: SITE_KEY, at })
    await out(LATER)
    await createSession(connect(env.DB), {
      userId: me.userId,
      now: new Date(NOW),
      hours: 24,
      method: 'passkey',
    })
    await sessionOf(me.userId, new Date('2026-10-13T12:06:00.000Z'))
    await sessionOf(me.userId, new Date('2026-10-14T00:30:00.000Z'))

    const ended = await out('2026-10-14T01:00:00.000Z')

    expect(ended).toBe(1)
  })

  it('returns the same D1 registration to concurrent first callers', async () => {
    const worker = boot()
    const key = 'hollware:admin-client:' + PUBLIC_URL + '/admin/callback'
    await env.DB.prepare('DELETE FROM _hollware_meta WHERE key = ?1').bind(key).run()
    const reads = await Promise.all(
      Array.from(
        { length: 4 },
        async () =>
          (await (await worker.send('/admin/config.json')).json<{ clientId: string }>()).clientId,
      ),
    )
    const held = await env.DB.prepare('SELECT value FROM _hollware_meta WHERE key = ?1')
      .bind(key)
      .first<string>('value')
    expect(held).toEqual(expect.any(String))
    expect(new Set(reads)).toEqual(new Set([held]))
  })

  it('imports the previous callback once and keeps its registration in D1 when KV no longer returns it', async () => {
    const worker = boot()
    const key = 'hollware:admin-client:' + PUBLIC_URL + '/admin/callback'
    const registered = async () =>
      (await (await worker.send('/admin/config.json')).json<{ clientId: string }>()).clientId
    const original = await registered()
    const other = 'hollware:admin-client:' + PUBLIC_URL + '/callback'
    await env.OAUTH_KV.put(other, 'root-client')
    await env.OAUTH_KV.put(key, original)
    await env.DB.prepare('DELETE FROM _hollware_meta WHERE key = ?1').bind(key).run()
    const adopted = await registered()
    await env.OAUTH_KV.delete(key)
    await env.OAUTH_KV.delete(other)
    const ids = await adminClientIds(env.DB)
    expect(ids.has('root-client')).toBe(true)
    const kept = ids.has(original)
    expect([adopted, kept, await registered()]).toEqual([original, true, original])
  })

  it('adopts both former callbacks and a late registration without replacing the active client', async () => {
    const worker = boot()
    const me = await person(worker)
    const older = 'hollware:admin-client:https://former.example'
    const first = older + '/admin/callback'
    const second = older + '/callback'
    const current = 'hollware:admin-client:' + PUBLIC_URL + '/admin/callback'
    Reflect.set(
      worker.env,
      'HOLLWARE_PREVIOUS_ADMIN_ORIGINS',
      'former.example https://former.example/',
    )
    await env.OAUTH_KV.put(first, 'previous-admin')
    const config = async () =>
      (await (await worker.send('/admin/config.json')).json<{ clientId: string }>()).clientId
    expect(await config()).toBe(me.adminClient)
    await env.OAUTH_KV.delete(first)
    await env.OAUTH_KV.put(second, 'previous-root')
    expect(await config()).toBe(me.adminClient)
    expect((await adminClientIds(env.DB)).has('previous-root')).toBe(false)
    await env.OAUTH_KV.put(current, 'previous-current')
    const ended = await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    await env.OAUTH_KV.delete(current)
    await env.OAUTH_KV.delete(second)
    const clients = await adminClientIds(env.DB)
    expect([
      ended.status,
      await config(),
      ...['previous-admin', 'previous-root', 'previous-current'].map((id) => clients.has(id)),
    ]).toEqual([200, me.adminClient, true, true, true])
  })

  it('keeps sign-in and the sign-out cutoff available while legacy KV registrations are unavailable', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const app = await connectApp(worker, me.cookie, 'Earlier app')
    await fresh()
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://old.example')
    Reflect.set(worker.env, 'OAUTH_KV', unreadable(env.OAUTH_KV))
    const config = await worker.send('/admin/config.json')
    const ended = await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const cutoff = await env.DB.prepare(
      'SELECT admin_sign_ins_since AS cutoff FROM users WHERE id=?1',
    )
      .bind(me.userId)
      .first<string>('cutoff')
    expect([
      config.status,
      config.headers.get('X-Hollware-Admin-Migration'),
      ended.status,
      cutoff,
    ]).toEqual([200, 'retry', 200, NOW])
    const current = await connectApp(
      worker,
      await sessionOf(me.userId, new Date(NOW)),
      'Current app',
    )
    expect(await mcpStatus(worker, current.access)).toBe(200)
    expect(await refreshStatus(worker, current.clientId, current.refresh)).toBe(200)
    const denied = await callRaw(
      worker.endpoint(app.access),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )
    expect([denied.status, denied.headers.get('retry-after')]).toEqual([503, '60'])
    const held = await refreshWith(worker, app.clientId, app.refresh)
    expect([held.status, held.headers.get('retry-after'), await held.json()]).toEqual([
      503,
      '60',
      {
        error: 'temporarily_unavailable',
        error_description: 'Admin registration pending. Retry in a minute.',
      },
    ])
    const pending = () =>
      env.DB.prepare('SELECT origins,pass FROM admin_sign_outs WHERE user_id=?1')
        .bind(me.userId)
        .first()
    await expect(stepGrantCleanups(env.DB, worker.env.OAUTH_KV, NOW)).rejects.toThrow(
      'Admin registration pending.',
    )
    expect(await pending()).toEqual({ origins: PUBLIC_URL + ' https://old.example', pass: 0 })
    const key = 'hollware:admin-client:https://old.example/callback'
    await env.OAUTH_KV.put(key, 'returned-client')
    const counter = counting()
    await stepGrantCleanups(counter.db, counter.kv, NOW)
    expect([counter.spent.kv, await pending()]).toEqual([
      2,
      { origins: 'https://old.example', pass: 0 },
    ])
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    expect(await pending()).toEqual({ origins: null, pass: 0 })
    await env.OAUTH_KV.delete(key)
    expect(await mcpStatus(worker, app.access)).toBe(200)
    expect(await refreshStatus(worker, app.clientId, app.refresh)).toBe(200)
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    expect([await pending(), (await adminClientIds(env.DB)).has('returned-client')]).toEqual([
      { origins: null, pass: 1 },
      true,
    ])
  })

  it('lets a cleanup queued behind an admin sign-out run while KV cannot import its origins', async () => {
    await drain()
    const { userId } = await seedToken(env.DB, SITE_KEY, { role: 'owner' })
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO admin_sign_outs (id,user_id,site_id,closed_before,origins,created_at,updated_at) VALUES ('anm_kv_out',?1,?2,?3,'https://old.example',?3,?3)",
      ).bind(userId, SITE_KEY, '2000-01-01T00:00:00.000Z'),
      env.DB.prepare(
        "INSERT INTO grant_cleanups (id,site_id,user_id,everywhere,created_at,updated_at) VALUES ('anm_behind',?1,'usr_behind',1,?2,?2)",
      ).bind(SITE_KEY, '2000-01-02T00:00:00.000Z'),
    ])
    const kv = unreadable(env.OAUTH_KV)
    const step = () =>
      stepGrantCleanups(env.DB, kv, NOW).then(
        () => 'ran',
        (error: unknown) => String(error),
      )

    expect([await step(), await step()]).toEqual([
      'HollwareError: Admin registration pending.',
      'ran',
    ])
    expect(
      await env.DB.prepare(
        "SELECT (SELECT created_at FROM admin_sign_outs WHERE id='anm_kv_out') AS queued, (SELECT pass FROM grant_cleanups WHERE id='anm_behind') AS pass",
      ).first(),
    ).toEqual({ queued: NOW, pass: 1 })
    await drain()
  })

  it('imports former origins again until each one has a registration', async () => {
    const worker = boot()
    await person(worker)
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://late.example')
    const key = 'hollware:admin-client:https://late.example/admin/callback'
    const migration = async () =>
      (await worker.send('/admin/config.json')).headers.get('X-Hollware-Admin-Migration')
    const empty = await migration()
    await env.OAUTH_KV.put(key, 'late-admin')
    const found = await migration()
    await env.OAUTH_KV.delete(key)

    expect([empty, found, (await adminClientIds(env.DB)).has('late-admin')]).toEqual([
      'retry',
      null,
      true,
    ])
  })

  it('counts a former origin whose admin registration only D1 holds as imported', async () => {
    const worker = boot()
    await person(worker)
    await env.DB.prepare(
      "INSERT INTO _hollware_meta (key,value) VALUES ('hollware:admin-client:https://d1-only.example/admin/callback','d1-only-admin')",
    ).run()
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://d1-only.example')

    expect(
      (await worker.send('/admin/config.json')).headers.get('X-Hollware-Admin-Migration'),
    ).toBe(null)
  })

  it('lists an unmarked admin grant signed in again after a sign-out everywhere while KV cannot import pending origins', async () => {
    const worker = boot()
    const me = await person(worker)
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://old.example')
    Reflect.set(worker.env, 'OAUTH_KV', unreadable(env.OAUTH_KV))
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const again = await signInAdmin(worker, await sessionOf(me.userId, new Date(LATER)))
    for (const { name } of (await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })).keys) {
      const held = await env.OAUTH_KV.get<{ metadata: Record<string, unknown> }>(name, 'json')
      if (held === null) continue
      const { admin: _, ...metadata } = held.metadata
      await env.OAUTH_KV.put(name, JSON.stringify({ ...held, metadata }))
    }
    const page = await call(worker, again.access, '/v1/admin/account')
    const status = page.status
    const { apps } = await page.json<{ apps?: { admin: boolean }[] }>()
    Reflect.set(worker.env, 'OAUTH_KV', env.OAUTH_KV)
    await drain()

    expect([status, apps?.map((app) => app.admin)]).toEqual([200, [true]])
  })

  it('lists the apps connected before and after a sign-out everywhere while KV cannot import pending origins, marks the earlier one unclassified and revokes only the later one', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    const before = await connectApp(worker, me.cookie, 'Before the cutoff')
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://old.example')
    Reflect.set(worker.env, 'OAUTH_KV', unreadable(env.OAUTH_KV))
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const cookie = await sessionOf(me.userId, new Date(LATER))
    const again = await signInAdmin(worker, cookie)
    const after = await connectApp(worker, cookie, 'After the cutoff')
    const page = await call(worker, again.access, '/v1/admin/account')
    const status = page.status
    const { apps } = await page.json<{
      apps?: { grantId: string; clientId: string; admin: boolean | null }[]
    }>()
    const listed = (clientId: string) => apps?.find((app) => app.clientId === clientId)
    const revoke = (clientId: string) =>
      call(worker, again.access, '/v1/admin/account/apps/revoke', {
        grantId: listed(clientId)?.grantId,
      })
    const held = await revoke(before.clientId)
    const revoked = await revoke(after.clientId)
    const answer = await revoked.json()
    const left = await mcpStatus(worker, after.access)
    Reflect.set(worker.env, 'OAUTH_KV', env.OAUTH_KV)
    await drain()

    expect([
      status,
      apps?.length,
      listed(before.clientId)?.admin,
      listed(after.clientId)?.admin,
      held.status,
      revoked.status,
      answer,
      left,
    ]).toEqual([
      200,
      3,
      null,
      false,
      503,
      200,
      { outcome: 'revoked', grantId: listed(after.clientId)?.grantId },
      401,
    ])
  })

  it('marks unclassified, not as an app, a closed grant of an admin client only KV registers while KV cannot import its origin, and leaves it out once KV can', async () => {
    await fresh()
    const worker = boot()
    const me = await person(worker)
    await env.OAUTH_KV.put('hollware:admin-client:https://old.example/callback', 'kv-only-admin')
    const name = 'grant:' + me.userId + ':kv-only'
    await env.OAUTH_KV.put(
      name,
      JSON.stringify({
        id: 'kv-only',
        clientId: 'kv-only-admin',
        userId: me.userId,
        scope: [],
        createdAt: 1,
        metadata: { site: SITE_KEY, signedInAt: SIGNED_IN.toISOString() },
      }),
    )
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://old.example')
    Reflect.set(worker.env, 'OAUTH_KV', unreadable(env.OAUTH_KV))
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const again = await signInAdmin(worker, await sessionOf(me.userId, new Date(LATER)))
    const listed = async () =>
      (
        await (
          await call(worker, again.access, '/v1/admin/account')
        ).json<{ apps: { grantId: string; admin: boolean | null }[] }>()
      ).apps.find(({ grantId }) => grantId === 'kv-only')?.admin
    const unknown = await listed()
    Reflect.set(worker.env, 'OAUTH_KV', env.OAUTH_KV)
    const known = await listed()
    await env.OAUTH_KV.delete('hollware:admin-client:https://old.example/callback')
    await drain()

    expect([unknown, known]).toEqual([null, undefined])
  })

  it('imports pending origins once a request and reads the admin registrations of D1 once before and once after', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const me = await person(worker)
    for (const name of ['One', 'Two', 'Three']) await connectApp(worker, me.cookie, name)
    Reflect.set(worker.env, 'HOLLWARE_PREVIOUS_ADMIN_ORIGINS', 'https://old.example')
    Reflect.set(worker.env, 'OAUTH_KV', unreadable(env.OAUTH_KV))
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const again = await signInAdmin(worker, await sessionOf(me.userId, new Date(LATER)))
    const asked: string[] = []
    Reflect.set(
      worker.env,
      'OAUTH_KV',
      new Proxy(env.OAUTH_KV, {
        get(target, name) {
          if (name === 'get')
            return (key: string, ...args: unknown[]) => {
              if (key.startsWith('hollware:admin-client:')) asked.push(key)
              return Reflect.apply(target.get.bind(target), target, [key, ...args])
            }
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
    )
    let read = 0
    Reflect.set(
      worker.env,
      'DB',
      new Proxy(env.DB, {
        get(target, name) {
          if (name === 'prepare')
            return (sql: string) => {
              if (sql.startsWith('SELECT value FROM _hollware_meta WHERE key GLOB')) read++
              return target.prepare(sql)
            }
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
    )
    const page = await call(worker, again.access, '/v1/admin/account')
    const { apps } = await page.json<{ apps: { admin: boolean }[] }>()
    Reflect.set(worker.env, 'OAUTH_KV', env.OAUTH_KV)
    Reflect.set(worker.env, 'DB', env.DB)
    await drain()

    expect([
      page.status,
      apps.length,
      apps.filter(({ admin }) => admin).length,
      asked.length,
      read,
    ]).toEqual([200, 4, 1, 4, 2])
  })

  it('throws a new pending error each time KV cannot import an origin', async () => {
    const kv = unreadable(env.OAUTH_KV)
    const [first, second] = await Promise.all(
      [1, 2].map((n) =>
        rememberClients(env.DB, kv, `https://pending-${n}.example`).then(
          () => null,
          (error: unknown) => error,
        ),
      ),
    )

    expect([
      first === second,
      first instanceof HollwareError && first.code,
      second instanceof HollwareError && second.code,
      isPending(first),
      isPending(new Error('D1 unavailable')),
    ]).toEqual([false, 'unavailable', 'unavailable', true, false])
  })

  it('keeps the place of an admin sign-out whose import outlived the run', async () => {
    await drain()
    const { userId } = await seedToken(env.DB, SITE_KEY, { role: 'owner' })
    await env.DB.prepare(
      "INSERT INTO admin_sign_outs (id,user_id,site_id,closed_before,origins,created_at,updated_at) VALUES ('anm_outlived',?1,?2,?3,'https://outlived.example',?3,?3)",
    )
      .bind(userId, SITE_KEY, '2000-01-01T00:00:00.000Z')
      .run()
    const key = 'hollware:admin-client:https://outlived.example/callback'
    await env.OAUTH_KV.put(key, 'outlived-admin')
    let late = false
    const kv = new Proxy(env.OAUTH_KV, {
      get(target, name) {
        if (name === 'get')
          return (asked: string, ...args: unknown[]) => {
            late ||= asked === key
            return Reflect.apply(target.get.bind(target), target, [asked, ...args])
          }
        const value: unknown = Reflect.get(target, name)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await stepGrantCleanups(env.DB, kv, NOW, () => (late ? LATER : NOW))
    await env.OAUTH_KV.delete(key)

    expect(
      await env.DB.prepare("SELECT created_at FROM admin_sign_outs WHERE id='anm_outlived'").first(
        'created_at',
      ),
    ).toBe('2000-01-01T00:00:00.000Z')
    await drain()
  })

  it('finds an unmarked grant of an older D1 registration even when KV lists no callbacks, and refuses to revoke it alone', async () => {
    await fresh()
    const worker = boot()
    const me = await person(worker)
    await env.DB.prepare(
      "INSERT INTO _hollware_meta (key,value) VALUES ('hollware:admin-client:https://old.example/callback','old-client')",
    ).run()
    const name = 'grant:' + me.userId + ':older'
    await env.OAUTH_KV.put(
      name,
      JSON.stringify({
        id: 'older',
        clientId: 'old-client',
        userId: me.userId,
        scope: [],
        createdAt: 1,
        metadata: { site: SITE_KEY, signedInAt: SIGNED_IN.toISOString() },
      }),
    )
    const { apps } = await (
      await call(worker, me.access, '/v1/admin/account')
    ).json<{ apps: { grantId: string; admin: boolean }[] }>()
    expect(apps.find(({ grantId }) => grantId === 'older')?.admin).toBe(true)
    const revoked = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
      grantId: 'older',
    })
    expect(revoked.status).toBe(409)
    expect(await env.OAUTH_KV.get(name)).not.toBeNull()
    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    await drain()
    expect(await env.OAUTH_KV.get(name)).toBeNull()
  })

  it('lists and refuses to revoke the apps of the admin without reading its registrations, when every one is marked as the admin', async () => {
    const db = new Proxy(env.DB, {
      get(target, name) {
        if (name === 'prepare')
          return (sql: string) => {
            if (sql.includes('_hollware_meta WHERE key GLOB'))
              throw new Error('Unexpected registration lookup')
            return target.prepare(sql)
          }
        const value: unknown = Reflect.get(target, name)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const worker = boot({ bindings: { DB: db } })
    const me = await person(worker)

    const listed = await call(worker, me.access, '/v1/admin/account')
    const { apps } = await listed.json<{ apps: { grantId: string; admin: boolean }[] }>()
    const revoked = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
      grantId: apps[0]?.grantId,
    })

    expect([listed.status, apps.map(({ admin }) => admin), revoked.status]).toEqual([
      200,
      [true],
      409,
    ])
  })

  it('lists an app behind a thousand apps of the admin a sign-out everywhere closed', async () => {
    await drain()
    const worker = boot()
    const me = await person(worker)
    await env.DB.prepare('UPDATE users SET admin_sign_ins_since = ?2 WHERE id = ?1')
      .bind(me.userId, '2026-06-01T00:00:00.000Z')
      .run()
    const write = (id: string, clientId: string, metadata: Record<string, unknown>) =>
      env.OAUTH_KV.put(
        `grant:${me.userId}:${id}`,
        JSON.stringify({ id, userId: me.userId, clientId, scope: [], createdAt: 1, metadata }),
      )
    const before = { site: SITE_KEY, signedInAt: '2026-01-01T00:00:00.000Z' }
    await Promise.all([
      ...Array.from({ length: 1000 }, (_, at) =>
        write(`!${String(at).padStart(4, '0')}`, me.adminClient, { ...before, admin: true }),
      ),
      write('~third', 'third-party', before),
    ])

    const listed = await call(worker, me.access, '/v1/admin/account')
    const { apps } = await listed.json<{ apps: { clientId: string }[] }>()
    await drain()

    expect(apps.map(({ clientId }) => clientId)).toEqual([me.adminClient, 'third-party'])
  })

  it('takes no browser session opened before a sign-out everywhere, though it was written after it', async () => {
    const worker = boot()
    const me = await person(worker)
    await signOutEverywhere(connect(env.DB), { userId: me.userId, site: SITE_KEY, at: LATER })
    const open = (at: string) =>
      createSession(connect(env.DB), {
        userId: me.userId,
        now: new Date(at),
        hours: 12,
        method: 'passkey',
      })
    const before = await open(NOW)
    const since = await open(LATER)
    const found = async (secret: string) =>
      (await findSession(connect(env.DB), secret, new Date(minutes(10))))?.userId ?? null

    expect([await found(before.secret), await found(since.secret)]).toEqual([null, me.userId])
  })

  it('ends the admin sign-ins opened between two sign-outs everywhere the cron had not reached', async () => {
    await fresh()
    const worker = boot()
    const me = await person(worker)

    await call(worker, me.access, '/v1/admin/account/sessions/end', {})
    const between = await signInAdmin(worker, await sessionOf(me.userId, new Date(NOW)))
    worker.clock.set(LATER)
    await call(worker, between.access, '/v1/admin/account/sessions/end', {})
    await drain()

    expect((await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })).keys).toEqual([])
  })

  it.each([
    ['closed ones of the admin', undefined, 'admin', 0],
    ['open ones of the admin', SIGNED_IN.toISOString(), 'admin', 0],
    ['of other apps', SIGNED_IN.toISOString(), 'another', 1000],
  ])(
    'ends the grant of the admin behind a thousand %s in a few KV operations, then the cron ends those of the admin',
    async (_, signedInAt, client, kept) => {
      await drain()
      let operations = 0
      const kv = new Proxy(env.OAUTH_KV, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          return (...args: unknown[]) => {
            operations += 1
            return Reflect.apply(value, target, args)
          }
        },
      })
      const worker = boot({ bindings: { OAUTH_KV: kv } })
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
              metadata: {
                site: SITE_KEY,
                signedInAt,
                ...(client === 'admin' ? { admin: true } : {}),
              },
            }),
          )
        }),
      )
      const counter = counting()

      const revoked = await call(worker, me.access, '/v1/admin/account/apps/revoke', {
        grantId: mine,
      })
      operations = 0
      const answer = await call(worker, me.access, '/v1/admin/account/sessions/end', {})
      const spent = operations
      const refused = (await call(worker, me.access, '/v1/admin/account')).status
      const steps = await counter.steps(400)

      expect(revoked.status).toBe(409)
      expect(await answer.json()).toEqual({ outcome: 'ended', sessions: 1 })
      expect([spent <= 4, refused]).toEqual([true, 401])
      expect(Math.max(...steps.map(([used]) => used ?? 0))).toBeLessThanOrEqual(200)
      expect(Math.max(...steps.map(([, queries]) => queries ?? 0))).toBeLessThanOrEqual(9)
      const rest = await env.OAUTH_KV.list({ prefix: `grant:${me.userId}:` })
      expect([
        rest.keys.length,
        rest.list_complete,
        rest.keys.some(({ name }) => name.endsWith(`:${mine ?? ''}`)),
        await pending(),
      ]).toEqual([kept, true, false, 0])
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

  const listing = (list: (options: KVNamespaceListOptions) => Promise<unknown>) =>
    new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        return name === 'list' ? list : value.bind(target)
      },
    })
  const emptyPages = (last: number) =>
    listing((options) => {
      if (!options.prefix?.startsWith('token:')) return env.OAUTH_KV.list(options)
      const page = Number((options.cursor ?? 'p0').slice(1))
      if (page === last) return env.OAUTH_KV.list({ prefix: options.prefix })
      return Promise.resolve({
        keys: [],
        list_complete: false,
        cursor: `p${String(page + 1)}`,
        cacheStatus: null,
      })
    })

  it.each([
    ['anonymized', 1000, 0, 42, ['elsewhere']],
    ['gone', 0, 0, 2, []],
    ['gone', 0, 119, 43, []],
  ])(
    'answers %s, and the cron keeps of their apps those of the sites they are still in, after %i others and %i more of the site, in %i steps of 200 KV operations and 9 D1 queries at most',
    async (outcome, others, more, steps, kept) => {
      await drain()
      const counter = counting()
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
      const counted = await counter.steps(60)

      expect(answer).toEqual({ outcome })
      expect(counted).toHaveLength(steps)
      expect(Math.max(...counted.map(([operations]) => operations ?? 0))).toBeLessThanOrEqual(200)
      expect(Math.max(...counted.map(([, queries]) => queries ?? 0))).toBeLessThanOrEqual(9)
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

  it('goes past two full pages of apps when the first has most of a step in tokens', async () => {
    await drain()
    const counter = counting()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await Promise.all(
      Array.from({ length: 100 }, (_, at) =>
        leaving.connect(String(at).padStart(4, '0'), SITE_KEY, at === 0 ? 98 : 0),
      ),
    )
    await leaving.leaves()

    const counted = await counter.steps(40)

    expect([counted.length, counted[1], await leaving.left(), await leaving.tokens()]).toEqual([
      35,
      [104, 6],
      [],
      0,
    ])
  })

  it('reads one cleanup a step in 6 D1 queries when its person has no apps left', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.leaves()
    await env.DB.batch(
      Array.from({ length: 2 }, (_, at) =>
        env.DB.prepare(
          'INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES (?1, ?2, ?3, 1, ?4, ?4)',
        ).bind(`anm_many_${at}`, SITE_KEY, `usr_many_${at}`, `2099-01-01T00:00:0${at}.000Z`),
      ),
    )
    const counter = counting()

    await stepGrantCleanups(counter.db, counter.kv, NOW)

    expect([counter.spent.kv, counter.spent.db, await pending()]).toEqual([1, 6, 3])
    await drain()
  })

  it('ends an app at once and deletes its tokens over the next steps, when they outnumber a step', async () => {
    await drain()
    const counter = counting()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 300)
    await leaving.leaves()
    const seen: unknown[][] = []

    for (let step = 0; step < 3; step++) {
      counter.spent.kv = 0
      counter.spent.db = 0
      await stepGrantCleanups(counter.db, counter.kv, NOW)
      seen.push([
        counter.spent.kv,
        counter.spent.db,
        await leaving.left(),
        await leaving.tokens(),
        await pending(),
      ])
    }

    expect(seen).toEqual([
      [2, 6, [SITE_KEY], 300, 2],
      [200, 4, [], 102, 2],
      [104, 7, [], 0, 0],
    ])
  })

  it('reads the tokens of an app again once it settled, without ending the app twice, when its first read filled the step', async () => {
    await fresh()
    const counter = counting()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 197)
    await leaving.leaves()
    const seen: unknown[][] = []

    for (const at of [NOW, NOW, NOW, LATER]) {
      counter.spent.kv = 0
      await stepGrantCleanups(counter.db, counter.kv, at)
      seen.push([counter.spent.kv, await leaving.tokens(), await pending()])
    }
    const drains = await env.DB.prepare('SELECT count(*) AS n FROM grant_drains').first('n')

    expect([seen, drains]).toEqual([
      [
        [2, 197, 2],
        [199, 0, 1],
        [1, 0, 0],
        [2, 0, 0],
      ],
      0,
    ])
  })

  it('leaves the next app to the next step when this one spent the operations it needs', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(`${SITE_KEY}-1`, SITE_KEY, 196)
    await leaving.connect(`${SITE_KEY}-2`, SITE_KEY)
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    const counter = counting()

    await stepGrantCleanups(counter.db, counter.kv, NOW)

    expect([counter.spent.kv, counter.spent.db, await leaving.left(), await pending()]).toEqual([
      198,
      4,
      [`${SITE_KEY}-2`],
      2,
    ])
    await drain()
  })

  it('leaves the next page of apps to the next step when the step has no room left for it', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const first = await leaver(worker, owner)
    const second = await leaver(worker, owner)
    await first.connect(SITE_KEY, SITE_KEY, 148)
    await first.leaves()
    await Promise.all(
      Array.from({ length: 50 }, (_, at) => second.connect(String(at).padStart(4, '0'), SITE_KEY)),
    )
    await second.leaves()
    await env.DB.prepare(
      "UPDATE grant_cleanups SET created_at = '2026-01-01T00:00:00.000Z' WHERE user_id = ?1",
    )
      .bind(first.userId)
      .run()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    const counter = counting()

    await stepGrantCleanups(counter.db, counter.kv, NOW)

    expect([counter.spent.kv, await first.tokens(), await pending()]).toEqual([150, 0, 2])
    await drain()
  })

  it('takes the tokens of an app up at the next minute where KV paged them, past empty pages, and reads them all again once', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    const kv = emptyPages(500)
    const seen: number[] = []

    const settling: number[] = []

    for (let step = 0; step < 7; step++) {
      await stepGrantCleanups(env.DB, kv, NOW)
      seen.push(await leaving.tokens())
    }
    const swept = [seen, await leaving.left(), await pending()]
    for (let step = 0; step < 5; step++) {
      await stepGrantCleanups(env.DB, kv, LATER)
      settling.push(
        (await env.DB.prepare('SELECT count(*) AS n FROM grant_drains WHERE name = ?1')
          .bind(`grant:${leaving.userId}:${SITE_KEY}`)
          .first<number>('n')) ?? -1,
      )
    }

    expect(swept).toEqual([[1, 1, 1, 0, 0, 0, 0], [], 0])
    expect(settling).toEqual([1, 1, 0, 0, 0])
  })

  it('follows the tokens of an app past a page KV answers empty but not complete', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    const kv = emptyPages(1)

    await stepGrantCleanups(env.DB, kv, NOW)
    await stepGrantCleanups(env.DB, kv, NOW)

    expect([await leaving.left(), await leaving.tokens(), await pending()]).toEqual([[], 0, 0])
  })

  it('deletes a token that shows up behind the cursor before it lets the app go', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 300)
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    await env.OAUTH_KV.put(`token:${leaving.userId}:${SITE_KEY}:0000`, '{}')
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    const settling = [await leaving.tokens(), await pending()]

    await stepGrantCleanups(env.DB, env.OAUTH_KV, LATER)

    const drains = await env.DB.prepare('SELECT count(*) AS n FROM grant_drains').first('n')
    expect([settling, await leaving.tokens(), drains]).toEqual([[1, 0], 0, 0])
  })

  it('disconnects the apps it recorded before the person came back, and looks for no more', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await Promise.all(
      Array.from({ length: 60 }, (_, at) =>
        leaving.connect(String(at).padStart(4, '0'), SITE_KEY, 1),
      ),
    )
    await leaving.stays()
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    await env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
    )
      .bind(`mbr_back_${leaving.userId}`, SITE_KEY, leaving.userId, NOW)
      .run()

    await drain()

    expect([(await leaving.left()).length, await leaving.tokens(), await pending()]).toEqual([
      10, 10, 0,
    ])
  })

  it('ends an app that shows up behind where the search for apps got to', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.stays()
    await Promise.all(
      Array.from({ length: 60 }, (_, at) =>
        leaving.connect(String(at + 1).padStart(4, '0'), SITE_KEY),
      ),
    )
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    await leaving.connect('0000', SITE_KEY, 1)

    await drain()

    expect([await leaving.left(), await leaving.tokens(), await pending()]).toEqual([[], 0, 0])
  })

  const comesBack = (userId: string) =>
    env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
    )
      .bind(`mbr_back_${userId}`, SITE_KEY, userId, NOW)
      .run()
  const drains = async () =>
    (await env.DB.prepare('SELECT count(*) AS n FROM grant_drains').first<number>('n')) ?? -1
  const swept = async (leaving: Awaited<ReturnType<typeof leaver>>) => {
    await leaving.stays()
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    await comesBack(leaving.userId)
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
  }
  const reading = (
    method: 'get' | 'list',
    meanwhile: (args: unknown[]) => Promise<void>,
  ): KVNamespace => {
    let waiting = true
    return new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== method) return value.bind(target)
        return async (...args: unknown[]) => {
          const read: unknown = await Reflect.apply(value, target, args)
          if (waiting) {
            waiting = false
            await meanwhile(args)
          }
          return read
        }
      },
    })
  }

  it('ends again an app a renewal wrote back within five minutes of its sweep, though the person came back and nothing looks for apps', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await swept(leaving)
    await stepGrantCleanups(env.DB, env.OAUTH_KV, minutes(4.99))
    await leaving.connect(SITE_KEY, SITE_KEY, 2)
    const renewed = [await leaving.left(), await pending()]

    for (const at of [LATER, LATER, minutes(10)]) {
      await stepGrantCleanups(env.DB, env.OAUTH_KV, at)
    }

    expect(renewed).toEqual([[SITE_KEY], 0])
    expect([await leaving.left(), await leaving.tokens(), await drains()]).toEqual([[], 0, 0])
  })

  it('ends at its next step an app a renewal wrote back while a run let it go, when the search for apps finds it', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await swept(leaving)
    const kv = reading('get', async () => {
      await leaving.connect(SITE_KEY, SITE_KEY, 1)
      await env.DB.prepare(
        "INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, pass, created_at, updated_at) VALUES ('anm_again', ?1, ?2, 0, 1, ?3, ?3)",
      )
        .bind(SITE_KEY, leaving.userId, NOW)
        .run()
      await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    })

    await stepGrantCleanups(env.DB, kv, LATER)
    const after = [await leaving.left(), await pending()]
    await stepGrantCleanups(env.DB, env.OAUTH_KV, LATER)
    const next = [await leaving.left(), await leaving.tokens()]
    await stepGrantCleanups(env.DB, env.OAUTH_KV, minutes(10))

    expect([after, next]).toEqual([
      [[SITE_KEY], 1],
      [[], 0],
    ])
    expect(await drains()).toBe(0)
  })

  it('checks that an app is still gone before it lets go of a drain an earlier worker left swept once', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await env.DB.prepare(
      "INSERT INTO grant_drains (id, site_id, name, pass, created_at, updated_at) VALUES ('anm_earlier', ?1, ?2, 2, ?3, ?3)",
    )
      .bind(SITE_KEY, `grant:${leaving.userId}:${SITE_KEY}`, NOW)
      .run()

    for (const at of [LATER, LATER, minutes(10)]) {
      await stepGrantCleanups(env.DB, env.OAUTH_KV, at)
    }

    expect([await leaving.left(), await leaving.tokens(), await drains()]).toEqual([[], 0, 0])
  })

  it('lets the five minutes of an app swept by 2.3.1 begin again, wherever its run left the second sweep', async () => {
    await fresh()
    await env.DB.prepare(
      'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
    )
      .bind(SITE_KEY, NOW)
      .run()
    for (const { app, cursor } of [
      { app: 'usr_legacy:!swept', cursor: null },
      { app: 'usr_legacy:!sweeping', cursor: 'second-sweep' },
    ]) {
      await env.OAUTH_KV.put(`token:${app}:one`, '{}')
      await env.DB.prepare(
        `INSERT INTO grant_drains (id, site_id, name, cursor, pass, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)`,
      )
        .bind(`anm_${app.slice(-5)}`, SITE_KEY, `grant:${app}`, cursor, minutes(-60))
        .run()
    }
    const legacy = () =>
      env.DB.prepare(
        "SELECT name, cursor, pass, updated_at FROM grant_drains WHERE name LIKE 'grant:usr_legacy:%' ORDER BY name",
      ).all()
    const { kv, spent } = counting()

    await stepGrantCleanups(env.DB, kv, NOW)
    const restarted = (await legacy()).results
    await stepGrantCleanups(env.DB, env.OAUTH_KV, minutes(4))
    const settling = (await legacy()).results
    await stepGrantCleanups(env.DB, env.OAUTH_KV, LATER)

    expect([spent.kv, restarted, settling, (await legacy()).results]).toEqual([
      0,
      [
        { name: 'grant:usr_legacy:!sweeping', cursor: null, pass: 2, updated_at: NOW },
        { name: 'grant:usr_legacy:!swept', cursor: null, pass: 2, updated_at: NOW },
      ],
      restarted,
      [],
    ])
    expect((await env.OAUTH_KV.list({ prefix: 'token:usr_legacy:' })).keys).toEqual([])
  })

  const overlapped = (taken: boolean) =>
    new Proxy(env.DB, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'prepare') return value.bind(target)
        return (query: string) => {
          const prepared = target.prepare(query)
          if (!query.startsWith('SELECT * FROM grant_drains')) return prepared
          return new Proxy(prepared, {
            get: (statement, key) => {
              if (key !== 'bind') return Reflect.get(statement, key)
              return (...values: unknown[]) => {
                const bound = statement.bind(...values)
                return {
                  all: async () => {
                    const read = await bound.all()
                    await env.DB.prepare("DELETE FROM grant_drains WHERE id = 'anm_overlap'").run()
                    if (taken) {
                      await env.DB.prepare(
                        "UPDATE _hollware_meta SET value = '2026-10-13T12:11:00.000Z another' WHERE key = 'grant_cleanups'",
                      ).run()
                    }
                    return read
                  },
                }
              }
            },
          })
        }
      },
    })

  it('ends an app a renewal writes back after a run of 2.3.1 let it go while this one swept it first', async () => {
    await fresh()
    await env.DB.prepare(
      'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
    )
      .bind(SITE_KEY, NOW)
      .run()
    await env.DB.prepare(
      `INSERT INTO grant_drains (id, site_id, name, pass, created_at, updated_at)
        VALUES ('anm_overlap', ?1, 'grant:usr_overlap:!app', 0, ?2, ?2)`,
    )
      .bind(SITE_KEY, NOW)
      .run()
    await env.OAUTH_KV.put('grant:usr_overlap:!app', '{}')

    await stepGrantCleanups(overlapped(false), env.OAUTH_KV, NOW)
    await env.OAUTH_KV.put('grant:usr_overlap:!app', '{}')
    await env.OAUTH_KV.put('token:usr_overlap:!app:renewed', '{}')
    for (const at of [LATER, minutes(6)]) await stepGrantCleanups(env.DB, env.OAUTH_KV, at)
    const left = [
      ...(await env.OAUTH_KV.list({ prefix: 'grant:usr_overlap:' })).keys,
      ...(await env.OAUTH_KV.list({ prefix: 'token:usr_overlap:' })).keys,
    ].map(({ name }) => name)
    await env.DB.prepare("DELETE FROM grant_drains WHERE name = 'grant:usr_overlap:!app'").run()
    for (const name of left) await env.OAUTH_KV.delete(name)

    expect(left).toEqual([])
  })

  it.each([
    ['keeps', false, [{ cursor: null, pass: 2, created_at: minutes(-60), updated_at: NOW }]],
    ['leaves to the run that took its hold', true, []],
  ])(
    '%s an app swept by 2.3.1 that a run of 2.3.1 lets go while this one takes it over',
    async (_, taken, expected) => {
      await fresh()
      await env.DB.prepare(
        'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
      )
        .bind(SITE_KEY, NOW)
        .run()
      await env.DB.prepare(
        `INSERT INTO grant_drains (id, site_id, name, cursor, pass, created_at, updated_at)
        VALUES ('anm_overlap', ?1, 'grant:usr_overlap:!app', 'second-sweep', 1, ?2, ?2)`,
      )
        .bind(SITE_KEY, minutes(-60))
        .run()
      const db = overlapped(taken)

      await stepGrantCleanups(db, env.OAUTH_KV, NOW)
      const { results } = await env.DB.prepare(
        "SELECT cursor, pass, created_at, updated_at FROM grant_drains WHERE name = 'grant:usr_overlap:!app'",
      ).all()
      await env.DB.prepare("DELETE FROM grant_drains WHERE name = 'grant:usr_overlap:!app'").run()
      await env.DB.prepare("DELETE FROM _hollware_meta WHERE key = 'grant_cleanups'").run()

      expect(results).toEqual(expected)
    },
  )

  it('counts the five minutes an app settles from when its sweep ended, not from when the run began', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    let at = NOW
    const slow = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'delete') return value.bind(target)
        return async (key: string) => {
          await target.delete(key)
          at = minutes(0.75)
        }
      },
    })

    await stepGrantCleanups(env.DB, slow, NOW, () => at)

    expect(
      await env.DB.prepare('SELECT pass, updated_at FROM grant_drains WHERE name = ?1')
        .bind(`grant:${leaving.userId}:${SITE_KEY}`)
        .first(),
    ).toEqual({ pass: 2, updated_at: minutes(0.75) })
  })

  it('counts the five minutes from when the sweep ended in the run of the cron trigger too', async () => {
    await fresh()
    const owner = await person(boot())
    const leaving = await leaver(boot(), owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    let worker: ReturnType<typeof boot> | undefined
    const slow = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'delete') return value.bind(target)
        return async (key: string) => {
          await target.delete(key)
          worker?.clock.set(minutes(0.75))
        }
      },
    })
    worker = boot({ bindings: { OAUTH_KV: slow } })

    await worker.worker.scheduled(
      { scheduledTime: Date.parse(NOW), cron: '* * * * *', noRetry: () => undefined },
      worker.env,
      worker.ctx,
    )
    await worker.settle()

    expect(
      await env.DB.prepare('SELECT pass, updated_at FROM grant_drains WHERE name = ?1')
        .bind(`grant:${leaving.userId}:${SITE_KEY}`)
        .first(),
    ).toEqual({ pass: 2, updated_at: minutes(0.75) })
  })

  it('ends an app written back twice, when the run that found it back the first time failed to record it', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await swept(leaving)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    const unrecorded = new Proxy(env.DB, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'prepare') return value.bind(target)
        return (query: string) =>
          target.prepare(
            query.startsWith('INSERT INTO grant_drains (id, site_id, name, cursor')
              ? 'SELECT * FROM no_such_table'
              : query,
          )
      },
    })

    const failed = await stepGrantCleanups(unrecorded, env.OAUTH_KV, LATER).then(
      () => 'recorded',
      () => 'failed',
    )
    for (const at of [minutes(6), minutes(6)]) {
      await stepGrantCleanups(env.DB, env.OAUTH_KV, at)
    }
    const ended = await leaving.left()
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    for (const at of [minutes(11), minutes(11), minutes(16)]) {
      await stepGrantCleanups(env.DB, env.OAUTH_KV, at)
    }

    expect([failed, ended]).toEqual(['failed', []])
    expect([await leaving.left(), await leaving.tokens(), await drains()]).toEqual([[], 0, 0])
  })

  it('ends an app written back while its tokens were swept again over more than one run', async () => {
    await fresh()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await swept(leaving)
    await Promise.all(
      Array.from({ length: 300 }, (_, at) =>
        env.OAUTH_KV.put(
          `token:${leaving.userId}:${SITE_KEY}:${String(at).padStart(4, '0')}`,
          '{}',
        ),
      ),
    )
    await stepGrantCleanups(env.DB, env.OAUTH_KV, LATER)
    const midway = await leaving.tokens()
    await leaving.connect(SITE_KEY, SITE_KEY)

    for (const at of [LATER, LATER, minutes(10)]) {
      await stepGrantCleanups(env.DB, env.OAUTH_KV, at)
    }

    expect(midway).toBe(102)
    expect([await leaving.left(), await leaving.tokens(), await drains()]).toEqual([[], 0, 0])
  })

  it('keeps the search of an anonymization that replaced the one it read, and its place', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.leaves()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW)
    let replacing = true
    const kv = listing(async (options) => {
      if (replacing) {
        replacing = false
        await leaving.connect(SITE_KEY, SITE_KEY, 1)
        await env.DB.prepare(
          "UPDATE grant_cleanups SET id = 'anm_replaced', cursor = NULL, pass = 0 WHERE user_id = ?1",
        )
          .bind(leaving.userId)
          .run()
      }
      return env.OAUTH_KV.list(options)
    })

    await stepGrantCleanups(env.DB, kv, NOW)
    const kept = await env.DB.prepare('SELECT id, cursor, pass FROM grant_cleanups').all()
    await drain()

    expect(kept.results).toEqual([{ id: 'anm_replaced', cursor: null, pass: 0 }])
    expect([await leaving.left(), await leaving.tokens(), await pending()]).toEqual([[], 0, 0])
  })

  it('records the apps of a page past one KV lists but cannot read yet, and reads that page again', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.stays()
    await leaving.connect(`${SITE_KEY}-1`, SITE_KEY, 1)
    await leaving.connect(`${SITE_KEY}-2`, SITE_KEY, 1)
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
    await stepGrantCleanups(env.DB, kv, NOW)
    const first = await leaving.left()
    await drain()

    expect([first, await leaving.left(), await leaving.tokens()]).toEqual([
      [`${SITE_KEY}-1`],
      [],
      0,
    ])
  })

  it.each([
    ['the last page', '', 50],
    ['a page before others', '~next', 1],
  ])(
    'searches %s again when KV lists an app on it that it cannot read yet',
    async (_, other, page) => {
      await drain()
      await listed()
      const user = 'usr_unread_last'
      await env.DB.prepare(
        "INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, pass, created_at, updated_at) VALUES ('anm_unread_last', ?1, ?2, 1, 1, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')",
      )
        .bind(SITE_KEY, user)
        .run()
      const late = `grant:${user}:!late`
      for (const name of [late, ...(other === '' ? [] : [`grant:${user}:${other}`])]) {
        await env.OAUTH_KV.put(
          name,
          JSON.stringify({ clientId: 'app', metadata: { site: SITE_KEY } }),
        )
      }
      const unread = new Proxy(env.OAUTH_KV, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          if (name === 'list') {
            return (options: KVNamespaceListOptions) => target.list({ ...options, limit: page })
          }
          if (name !== 'get') return value.bind(target)
          return (key: unknown, type: unknown) =>
            key === late ? Promise.resolve(null) : Reflect.apply(value, target, [key, type])
        },
      })

      await stepGrantCleanups(env.DB, unread, NOW)
      await drain()

      expect((await env.OAUTH_KV.list({ prefix: `grant:${user}:` })).keys).toEqual([])
    },
  )

  it('takes no step while another run holds the cleanups', async () => {
    await drain()
    const worker = boot()
    const owner = await person(worker)
    const leaving = await leaver(worker, owner)
    await leaving.connect(SITE_KEY, SITE_KEY, 1)
    await leaving.leaves()
    const other = counting()
    let asked = false
    const holding = new Proxy(env.DB, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'batch') return value.bind(target)
        return async (statements: D1PreparedStatement[]) => {
          if (!asked) {
            asked = true
            await stepGrantCleanups(other.db, other.kv, NOW)
          }
          return target.batch(statements)
        }
      },
    })

    await stepGrantCleanups(holding, env.OAUTH_KV, NOW)

    expect([asked, other.spent]).toEqual([true, { kv: 0, db: 1 }])
    await drain()
  })

  it('takes a cleanup over at the instant its five minutes end', async () => {
    await fresh()
    await env.DB.prepare("INSERT INTO _hollware_meta (key,value) VALUES ('grant_cleanups',?1)")
      .bind(LATER + ' previous')
      .run()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, LATER)
    const held = await env.DB.prepare(
      "SELECT value FROM _hollware_meta WHERE key='grant_cleanups'",
    ).first()
    await env.DB.prepare("DELETE FROM _hollware_meta WHERE key='grant_cleanups'").run()
    expect(held).toBeNull()
  })

  it('leaves a legacy sweep alone once the cleanup deadline has passed', async () => {
    await fresh()
    await env.DB.prepare('INSERT OR IGNORE INTO sites (id,created_at,updated_at) VALUES (?1,?2,?2)')
      .bind(SITE_KEY, NOW)
      .run()
    await env.DB.prepare(
      "INSERT INTO grant_drains (id,site_id,name,pass,created_at,updated_at) VALUES ('anm_legacy',?1,'grant:usr_legacy:!app',1,?2,?2)",
    )
      .bind(SITE_KEY, NOW)
      .run()
    await stepGrantCleanups(env.DB, env.OAUTH_KV, NOW, () => LATER)
    const row = await env.DB.prepare("SELECT pass FROM grant_drains WHERE id='anm_legacy'").first()
    await env.DB.prepare("DELETE FROM grant_drains WHERE id='anm_legacy'").run()
    expect(row).toEqual({ pass: 1 })
  })

  it('changes nothing when it outlives its hold and another run took over', async () => {
    await drain()
    await listed()
    const user = 'usr_outlived'
    await env.DB.prepare(
      "INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES ('anm_outlived', ?1, ?2, 1, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')",
    )
      .bind(SITE_KEY, user)
      .run()
    await Promise.all(
      Array.from({ length: 61 }, (_, at) =>
        env.OAUTH_KV.put(
          `grant:${user}:!${String(at).padStart(4, '0')}`,
          JSON.stringify({ clientId: 'app', metadata: { site: SITE_KEY } }),
        ),
      ),
    )
    const job = () =>
      env.DB.prepare("SELECT cursor, pass FROM grant_cleanups WHERE id = 'anm_outlived'").first()
    const drains = async () =>
      (
        await env.DB.prepare(
          'SELECT id, name, cursor, pass, updated_at FROM grant_drains WHERE name LIKE ?1 ORDER BY name',
        )
          .bind(`grant:${user}:%`)
          .all()
      ).results
    let taken: unknown = undefined
    let replaced: unknown = undefined
    const outlived = new Proxy(env.DB, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'batch') return value.bind(target)
        return async (statements: D1PreparedStatement[]) => {
          if (taken === undefined) {
            for (let step = 0; step < 60 && (await job())?.['pass'] === 0; step++) {
              await stepGrantCleanups(env.DB, env.OAUTH_KV, minutes(6))
            }
            taken = await job()
            replaced = await drains()
            await env.DB.prepare(
              "INSERT INTO _hollware_meta (key, value) VALUES ('grant_cleanups', '2026-10-13T12:11:00.000Z another')",
            ).run()
          }
          return target.batch(statements)
        }
      },
    })

    await stepGrantCleanups(outlived, env.OAUTH_KV, NOW)
    const held = await env.DB.prepare(
      "SELECT value FROM _hollware_meta WHERE key = 'grant_cleanups'",
    ).first('value')
    await env.DB.prepare("DELETE FROM _hollware_meta WHERE key = 'grant_cleanups'").run()

    expect([taken, await job(), held]).toEqual([
      { cursor: null, pass: 1 },
      { cursor: null, pass: 1 },
      '2026-10-13T12:11:00.000Z another',
    ])
    expect(await drains()).toEqual(replaced)
    await drain()
  })

  it.each([0, 1, 2])(
    'stops reading and saves no cursor when grant %i reaches four minutes',
    async (last) => {
      await fresh()
      await env.DB.prepare(
        'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
      )
        .bind(SITE_KEY, NOW)
        .run()
      await env.DB.prepare(
        "INSERT INTO grant_cleanups (id, site_id, user_id, everywhere, created_at, updated_at) VALUES ('anm_deadline', ?1, 'usr_deadline', 1, ?2, ?2)",
      )
        .bind(SITE_KEY, NOW)
        .run()
      const keys = ['grant:usr_deadline:a', 'grant:usr_deadline:b']
      for (const key of keys) await env.OAUTH_KV.put(key, '{}')
      let reads = 0
      let listed = false
      const kv = new Proxy(env.OAUTH_KV, {
        get(target, name) {
          const value: unknown = Reflect.get(target, name)
          if (name === 'list') listed = true
          if (name === 'get')
            return async (key: string) => {
              reads++
              return target.get(key, 'json')
            }
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      await stepGrantCleanups(env.DB, kv, NOW, () => (reads >= last ? minutes(4) : NOW))
      const job = await env.DB.prepare(
        "SELECT pass,cursor FROM grant_cleanups WHERE id='anm_deadline'",
      ).first()
      for (const key of keys) await env.OAUTH_KV.delete(key)
      await env.DB.prepare("DELETE FROM grant_cleanups WHERE id='anm_deadline'").run()
      expect([listed, reads, job]).toEqual([last !== 0, last, { pass: 0, cursor: null }])
    },
  )

  it.each([
    [
      'outlives its hold while it lists the tokens of an app',
      'list',
      'late',
      ['token:usr_held:!first:one'],
      0,
    ],
    ['outlives its hold while it records an app', 'record', 'late', [], 2],
    ['loses its hold to another run', 'list', 'taken', [], 0],
  ] as const)(
    'touches no app past the one it was sweeping when it %s',
    async (_, at, what, swept, pass) => {
      await fresh()
      await env.DB.prepare(
        'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
      )
        .bind(SITE_KEY, NOW)
        .run()
      const apps = ['usr_held:!first', 'usr_held:!second']
      for (const app of apps) {
        await env.OAUTH_KV.put(`grant:${app}`, '{}')
        await env.OAUTH_KV.put(`token:${app}:one`, '{}')
        await env.DB.prepare(
          `INSERT INTO grant_drains (id, site_id, name, pass, created_at, updated_at)
            VALUES (?1, ?2, ?3, 0, ?4, ?4)`,
        )
          .bind(`anm_${app.slice(-5)}`, SITE_KEY, `grant:${app}`, NOW)
          .run()
      }
      const clock = { at: NOW }
      let done = false
      const meanwhile = async (event: string) => {
        if (done || event !== at) return
        done = true
        if (what === 'late') clock.at = minutes(4)
        else {
          await env.DB.prepare(
            "UPDATE _hollware_meta SET value = '2026-10-13T12:11:00.000Z another' WHERE key = 'grant_cleanups'",
          ).run()
        }
      }
      const kv = new Proxy(env.OAUTH_KV, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          if (name !== 'list') return value.bind(target)
          return async (options: KVNamespaceListOptions) => {
            const page = await target.list(options)
            await meanwhile('list')
            return page
          }
        },
      })
      const db = new Proxy(env.DB, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          if (name !== 'prepare') return value.bind(target)
          return (query: string) => {
            if (query.startsWith('INSERT INTO grant_drains (id, site_id, name, cursor'))
              void meanwhile('record')
            return target.prepare(query)
          }
        },
      })

      await stepGrantCleanups(db, kv, NOW, () => clock.at)
      const left = [
        ...(await env.OAUTH_KV.list({ prefix: 'grant:usr_held:' })).keys,
        ...(await env.OAUTH_KV.list({ prefix: 'token:usr_held:' })).keys,
      ].map(({ name }) => name)
      const drains = await env.DB.prepare(
        "SELECT name, cursor, pass FROM grant_drains WHERE name LIKE 'grant:usr_held:%' ORDER BY name",
      ).all()
      await env.DB.prepare("DELETE FROM _hollware_meta WHERE key = 'grant_cleanups'").run()
      await env.DB.prepare("DELETE FROM grant_drains WHERE name LIKE 'grant:usr_held:%'").run()
      for (const name of left) await env.OAUTH_KV.delete(name)

      expect([left.sort(), drains.results]).toEqual([
        ['grant:usr_held:!second', ...swept, 'token:usr_held:!second:one'],
        [
          { name: 'grant:usr_held:!first', cursor: null, pass },
          { name: 'grant:usr_held:!second', cursor: null, pass: 0 },
        ],
      ])
    },
  )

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
    ['comes back', 0, 0],
    ['is anonymized again after coming back', 1, 1],
    ['comes back and leaves again, not anonymized', 2, 0],
  ])(
    'leaves the apps alone when the person %s while the cron reads their page',
    async (_, again, jobs) => {
      await drain()
      const worker = boot()
      const owner = await person(worker)
      const leaving = await leaver(worker, owner)
      await leaving.connect(SITE_KEY, SITE_KEY)
      await leaving.stays()
      await leaving.leaves()
      const kv = listing(async (options) => {
        await env.DB.prepare(
          "INSERT OR IGNORE INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'editor', ?4, ?4)",
        )
          .bind(`mbr_back_${leaving.userId}`, SITE_KEY, leaving.userId, NOW)
          .run()
        if (again === 1) await leaving.leaves()
        if (again === 2) {
          await env.DB.prepare('DELETE FROM members WHERE site_id = ?1 AND user_id = ?2')
            .bind(SITE_KEY, leaving.userId)
            .run()
        }
        return env.OAUTH_KV.list(options)
      })

      await stepGrantCleanups(env.DB, kv, NOW)

      expect(await leaving.left()).toEqual([SITE_KEY])
      expect(await pending()).toBe(jobs)
    },
  )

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
      await stepGrantCleanups(env.DB, kv, NOW)

      const failed = await stepGrantCleanups(env.DB, kv, NOW).then(
        () => 'ended',
        () => 'failed',
      )
      const held = await pending()
      await stepGrantCleanups(env.DB, kv, NOW)

      expect([failed, held, await pending()]).toEqual(['failed', 2, 0])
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
