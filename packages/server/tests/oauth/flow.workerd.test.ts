import { defineConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { createSession } from '../../src/identity/store.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { seedToken } from '../auth/support.ts'
import { callRaw, INPUTS } from '../mcp/support.ts'
import {
  boot,
  captureLogs,
  CONFIG,
  NOW,
  onlyCall,
  OTHER_SITE_KEY,
  PUBLIC_URL,
  restoreLogs,
  SITE_KEY,
  type Booted,
} from '../http/support.ts'

const handlers = allHandlers()

afterEach(() => {
  restoreLogs()
  vi.useRealTimers()
})

const MCP = `${PUBLIC_URL}/mcp`
const EDITORIAL = `${PUBLIC_URL}/mcp/editorial`
const REDIRECT = 'https://agent.example.com/callback'
const ALL = 'content:read content:write content:publish'

const WITH_REGISTRATION = defineConfig({ ...CONFIG, auth: { dynamicClientRegistration: true } })

const TWO_SITES = defineConfig({
  ...WITH_REGISTRATION,
  sites: Object.fromEntries(
    Object.values(CONFIG.sites ?? {}).flatMap((site) => [
      [SITE_KEY, site],
      [OTHER_SITE_KEY, site],
    ]),
  ),
})

async function memberOf(userId: string, site: string, role: 'owner' | 'editor' | 'author') {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
  )
    .bind(site, NOW)
    .run()
  await env.DB.prepare(
    'INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)',
  )
    .bind(`mem_${crypto.randomUUID()}`, site, userId, role, NOW)
    .run()
}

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

function cookiesOf(response: Response): string[] {
  return response.headers.getSetCookie().map((cookie) => cookie.split(';')[0] ?? '')
}

async function register(worker: Booted): Promise<string> {
  const response = await worker.send('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test agent',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
    }),
  })
  expect(response.status).toBe(201)
  const { client_id } = await response.json<{ client_id: string }>()
  return client_id
}

async function signedIn(role: 'owner' | 'editor' | 'author', site = SITE_KEY) {
  const { userId } = await seedToken(env.DB, site, { role })
  const session = await createSession(connect(env.DB), {
    userId,
    now: new Date(NOW),
    hours: 12,
    method: 'passkey',
  })
  return { userId, cookie: `hollware_session=${session.secret}` }
}

function authorizeUrl(clientId: string, challenge: string, scope = ALL, resource = MCP): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope,
    state: 'state-1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource,
  })
  return `/authorize?${query.toString()}`
}

async function consent(
  worker: Booted,
  clientId: string,
  challenge: string,
  cookie: string,
  scope = ALL,
  resource = MCP,
) {
  const page = await worker.send(authorizeUrl(clientId, challenge, scope, resource), {
    headers: { cookie },
  })
  expect(page.status).toBe(200)
  const html = await page.text()
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? ''
  const offered = [...html.matchAll(/name="scope" value="([^"]+)"/g)].map((match) => match[1])
  return { page, html, handle, offered, cookies: [cookie, ...cookiesOf(page)].join('; ') }
}

async function allow(
  worker: Booted,
  handle: string,
  cookies: string,
  scopes: readonly string[],
  site = SITE_KEY,
) {
  const form = new URLSearchParams({ handle, decision: 'approve', site })
  for (const scope of scopes) form.append('scope', scope)
  return await worker.send('/authorize', {
    method: 'POST',
    headers: {
      cookie: cookies,
      'content-type': 'application/x-www-form-urlencoded',
      origin: PUBLIC_URL,
    },
    body: form.toString(),
  })
}

async function exchange(
  worker: Booted,
  clientId: string,
  code: string,
  verifier: string,
  resource = MCP,
) {
  const response = await worker.send('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    }).toString(),
  })
  expect(response.status).toBe(200)
  return await response.json<{
    access_token: string
    refresh_token: string
    scope: string
    expires_in: number
  }>()
}

async function tokenFor(
  worker: Booted,
  role: 'owner' | 'editor' | 'author',
  site = SITE_KEY,
  scope = ALL,
  resource = MCP,
) {
  const person = await signedIn(role, site)
  const clientId = await register(worker)
  const { verifier, challenge } = await pkce()
  const { handle, offered, cookies } = await consent(
    worker,
    clientId,
    challenge,
    person.cookie,
    scope,
    resource,
  )
  const redirect = await allow(
    worker,
    handle,
    cookies,
    offered.filter((scope) => scope !== undefined),
    site,
  )
  const code = new URL(redirect.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const tokens = await exchange(worker, clientId, code, verifier, resource)
  return { ...person, clientId, offered, tokens }
}

describe('the metadata of the OAuth server', () => {
  it('names its endpoints and takes metadata documents, and has no registration by default', async () => {
    const worker = boot()

    const metadata = await (await worker.send('/.well-known/oauth-authorization-server')).json()
    const registration = await worker.send('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'x', redirect_uris: [REDIRECT] }),
    })

    expect(metadata).toMatchObject({
      issuer: PUBLIC_URL,
      authorization_endpoint: `${PUBLIC_URL}/authorize`,
      token_endpoint: `${PUBLIC_URL}/oauth/token`,
      scopes_supported: [
        'content:read',
        'content:write',
        'content:publish',
        'schema:admin',
        'site:owner',
        'review:read',
        'review:comment',
        'entries:write',
        'changesets:write',
        'menus:manage',
        'layouts:manage',
        'media:write',
        'versions:manage',
        'analytics:manage',
        'webhooks:manage',
      ],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      protected_resources: [MCP, EDITORIAL, `${PUBLIC_URL}/v1`],
    })
    expect(metadata).not.toHaveProperty('registration_endpoint')
    expect(registration.status).toBe(404)
  })

  it('names the authorization server and the baseline scope for each resource', async () => {
    const worker = boot()

    const mcp = await (await worker.send('/.well-known/oauth-protected-resource/mcp')).json()
    const editorial = await (
      await worker.send('/.well-known/oauth-protected-resource/mcp/editorial')
    ).json()

    expect(mcp).toEqual({
      resource: MCP,
      authorization_servers: [PUBLIC_URL],
      scopes_supported: ['content:read'],
      bearer_methods_supported: ['header'],
      resource_name: 'Hollware MCP',
    })
    expect(editorial).toEqual({
      resource: EDITORIAL,
      authorization_servers: [PUBLIC_URL],
      scopes_supported: ['content:read'],
      bearer_methods_supported: ['header'],
      resource_name: 'Hollware MCP, editorial profile',
    })
  })
})

describe('the authorization endpoint', () => {
  it('sends a person without a session to sign in, and back here after', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const clientId = await register(worker)
    const { challenge } = await pkce()
    const path = authorizeUrl(clientId, challenge)

    const response = await worker.send(path)

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(`/signin?return_to=${encodeURIComponent(path)}`)
  })

  it('offers only the scopes the role allows of those asked, on a page nothing frames', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const author = await signedIn('author')
    const clientId = await register(worker)
    const { challenge } = await pkce()

    const { page, html, offered } = await consent(worker, clientId, challenge, author.cookie)

    expect(offered).toEqual(['content:read', 'content:write'])
    expect(html).toContain(
      'Write drafts, changesets, menus, layouts and media <code>content:write</code>, which holds <code>review:comment</code> <code>entries:write</code> <code>changesets:write</code> <code>menus:manage</code> <code>layouts:manage</code> <code>media:write</code></label>',
    )
    expect(html).toContain('This app registered itself: its name is not verified.')
    expect(html).toContain('Access goes to <strong>agent.example.com</strong>')
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('asks which site when the person is in two, and grants the one they choose, if theirs', async () => {
    const worker = boot({ config: TWO_SITES })
    const person = await signedIn('author')
    await memberOf(person.userId, OTHER_SITE_KEY, 'editor')
    const clientId = await register(worker)
    const { verifier, challenge } = await pkce()

    const { html, handle, offered, cookies } = await consent(
      worker,
      clientId,
      challenge,
      person.cookie,
    )
    const stranger = await allow(worker, handle, cookies, ['content:read'], 'no-such-site')
    const again = await consent(worker, clientId, challenge, person.cookie)
    const chosen = await allow(
      worker,
      again.handle,
      again.cookies,
      ['content:read', 'content:publish', 'schema:admin'],
      OTHER_SITE_KEY,
    )
    const code = new URL(chosen.headers.get('location') ?? '').searchParams.get('code') ?? ''
    const tokens = await exchange(worker, clientId, code, verifier)
    await callRaw(worker.endpoint(tokens.access_token), 'modern', 'describe_site', {})

    expect(html).toContain(`<input type="radio" name="site" value="${SITE_KEY}" checked>`)
    expect(html).toContain(`<input type="radio" name="site" value="${OTHER_SITE_KEY}">`)
    expect(offered).toEqual(['content:read', 'content:write', 'content:publish'])
    expect(stranger.status).toBe(403)
    expect(tokens.scope).toBe('content:read content:publish')
    expect(onlyCall(worker.seen).context).toMatchObject({
      site: { key: OTHER_SITE_KEY },
      principal: { scopes: ['content:read', 'content:publish', 'review:read'] },
    })
  })

  it('lets the admin, its own client, in without a consent page, within the role', async () => {
    const worker = boot()
    const author = await signedIn('author')
    const admin = await (
      await worker.send('/admin/config.json')
    ).json<{
      clientId: string
      redirectUri: string
      resource: string
      scope: string
    }>()
    const { challenge } = await pkce()
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: admin.clientId,
      redirect_uri: admin.redirectUri,
      scope: admin.scope,
      state: 'admin-state',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: admin.resource,
    })

    const response = await worker.send(`/authorize?${query.toString()}`, {
      headers: { cookie: author.cookie },
    })

    const location = new URL(response.headers.get('location') ?? '')
    expect(response.status).toBe(302)
    expect(`${location.origin}${location.pathname}`).toBe(admin.redirectUri)
    expect(location.searchParams.get('state')).toBe('admin-state')
    expect(location.searchParams.get('code')).toMatch(/\S+/)
  })

  it('redirects with access_denied and the state when the person declines', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const owner = await signedIn('owner')
    const clientId = await register(worker)
    const { challenge } = await pkce()
    const { handle, cookies } = await consent(worker, clientId, challenge, owner.cookie)

    const response = await worker.send('/authorize', {
      method: 'POST',
      headers: {
        cookie: cookies,
        'content-type': 'application/x-www-form-urlencoded',
        origin: PUBLIC_URL,
      },
      body: new URLSearchParams([
        ['handle', handle],
        ['scope', 'content:read'],
        ['decision', 'deny'],
      ]).toString(),
    })

    const location = new URL(response.headers.get('location') ?? '')
    expect(response.status).toBe(302)
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT)
    expect(location.searchParams.get('error')).toBe('access_denied')
    expect(location.searchParams.get('state')).toBe('state-1')
  })
})

describe('an access token', () => {
  it('reaches /mcp as the person, through the client, with the scopes they allowed', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { userId, clientId, tokens } = await tokenFor(worker, 'author')

    const answer = await callRaw(
      worker.endpoint(tokens.access_token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )

    expect(tokens.scope).toBe('content:read content:write')
    expect(answer.status).toBe(200)
    const { results } = await env.DB.prepare(
      "SELECT action, actor_kind, target_type, target_id, detail FROM audit_log WHERE actor_user_id = ?1 AND action = 'app.allow'",
    )
      .bind(userId)
      .all()
    expect(results).toEqual([
      {
        action: 'app.allow',
        actor_kind: 'user',
        target_type: 'client',
        target_id: clientId,
        detail: '{"scopes":["content:read","content:write"]}',
      },
    ])
    expect(onlyCall(worker.seen).context.principal).toEqual({
      kind: 'oauth',
      userId,
      clientId,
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
    })
  })

  it('does what the role allows at each request: a demoted owner loses publish at once', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { userId, tokens } = await tokenFor(worker, 'owner')
    await env.DB.prepare("UPDATE members SET role = 'author' WHERE user_id = ?1").bind(userId).run()

    await callRaw(
      worker.endpoint(tokens.access_token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )

    expect(tokens.scope).toBe(ALL)
    expect(onlyCall(worker.seen).context.principal).toMatchObject({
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
    })
  })

  const refreshWith = (
    worker: Booted,
    clientId: string,
    refresh: string,
    type = 'application/x-www-form-urlencoded',
    resource = MCP,
  ) =>
    worker.send('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': type },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: clientId,
        resource,
      }).toString(),
    })

  it('keeps a grant of content:write from before the fine scopes writing, refreshed, until the role shrinks', async () => {
    const worker = boot({ config: WITH_REGISTRATION, handlers })
    const { userId, clientId, tokens } = await tokenFor(
      worker,
      'owner',
      SITE_KEY,
      'content:read content:write',
    )
    const grants = await env.OAUTH_KV.list({ prefix: 'grant:' })
    const stored = await Promise.all(
      grants.keys.map(async ({ name }) =>
        Reflect.get(Object(await env.OAUTH_KV.get(name, 'json')), 'scope'),
      ),
    )
    const draft = (access: string, slug: string) =>
      callRaw(worker.endpoint(access), 'modern', 'create_draft', { ...INPUTS.create_draft, slug })

    const first = await draft(tokens.access_token, 'before-refresh')
    const refreshed = await (
      await refreshWith(worker, clientId, tokens.refresh_token)
    ).json<{ access_token: string; scope: string }>()
    const second = await draft(refreshed.access_token, 'after-refresh')
    await env.DB.prepare("UPDATE members SET role = 'reviewer' WHERE user_id = ?1")
      .bind(userId)
      .run()
    const demoted = await draft(refreshed.access_token, 'after-demotion')

    expect(stored).toContainEqual(['content:read', 'content:write'])
    expect(refreshed.scope).toBe('content:read content:write')
    expect([first.result.structuredContent, second.result.structuredContent]).toMatchObject([
      { outcome: 'saved', entry: { slug: 'before-refresh' } },
      { outcome: 'saved', entry: { slug: 'after-refresh' } },
    ])
    expect([demoted.status, demoted.message]).toEqual([
      403,
      { error: 'insufficient_scope', error_description: 'create_draft requires: entries:write' },
    ])
  })

  it('lives an hour', async () => {
    const worker = boot({ config: WITH_REGISTRATION })

    const { tokens } = await tokenFor(worker, 'author')

    expect(tokens.expires_in).toBe(3600)
  })

  it('comes with a refresh token that is refused thirty days after the code, refreshed or not', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2036-10-13T12:00:00.000Z') })
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const at = (iso: string) => {
      vi.setSystemTime(Date.parse(iso))
      worker.clock.set(iso)
    }

    at('2036-11-12T11:58:00.000Z')
    const early = await refreshWith(worker, clientId, tokens.refresh_token)
    const rotated = await early.clone().json<{ refresh_token: string }>()
    at('2036-11-12T12:00:00.000Z')
    const late = await refreshWith(worker, clientId, rotated.refresh_token)

    expect([early.status, late.status, (await late.json<{ error: string }>()).error]).toEqual([
      200,
      400,
      'invalid_grant',
    ])
  })

  it('takes a spent refresh token again within a minute, for an answer that was lost', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const first = await refreshWith(worker, clientId, tokens.refresh_token)
    worker.clock.set(new Date(Date.parse(NOW) + 60_000).toISOString())

    const retried = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([first.status, retried.status]).toEqual([200, 200])
  })

  const failingKv = (method: 'get' | 'put', key: string, passed: number, times: number) => {
    let seen = 0
    let failed = 0
    const state = { armed: false, tried: 0 }
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          if (!state.armed || name !== method || !String(args[0]).startsWith(key)) {
            return value.apply(target, args)
          }
          seen += 1
          state.tried = seen
          if (seen <= passed || failed >= times) return value.apply(target, args)
          failed += 1
          return method === 'put' ? Promise.reject(new Error('429')) : Promise.resolve(null)
        }
      },
    })
    return { kv, state }
  }

  it.each([0, 1])(
    'keeps the grant when the same refresh token comes twice at once, after %i failed writes of the mark',
    async (times) => {
      let reached = () => {}
      let release = () => {}
      const rotating = new Promise<void>((resolve) => (reached = resolve))
      const held = new Promise<void>((resolve) => (release = resolve))
      let holding = false
      const failing = failingKv('put', 'hollware:rotated:', 0, times)
      const kv = new Proxy(failing.kv, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (name !== 'put') return value
          return async (...args: Parameters<KVNamespace['put']>) => {
            await target.put(...args)
            if (!holding || !args[0].startsWith('grant:')) return
            holding = false
            reached()
            await held
          }
        },
      })
      const worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
      const { clientId, tokens } = await tokenFor(worker, 'editor')
      holding = true
      failing.state.armed = true

      const first = refreshWith(worker, clientId, tokens.refresh_token)
      await rotating
      failing.state.armed = false
      const second = await refreshWith(worker, clientId, tokens.refresh_token)
      release()
      const won = await first
      const { refresh_token } = await second.json<{ refresh_token: string }>()
      const next = await refreshWith(worker, clientId, refresh_token)

      expect([won.status, second.status, next.status]).toEqual([200, 200, 200])
    },
  )

  it.each([
    ['cannot be written before the renewal', 'put', 'hollware:rotated:', 0],
    ['is read before KV shows the token', 'get', 'grant:', 1],
  ] as const)(
    'renews, and takes the retry within its minute, when the mark %s',
    async (_, method, key, passed) => {
      const { kv, state } = failingKv(method, key, passed, 1)
      const worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
      const { clientId, tokens } = await tokenFor(worker, 'editor')
      state.armed = true

      const first = await refreshWith(worker, clientId, tokens.refresh_token)
      state.armed = false
      worker.clock.set(new Date(Date.parse(NOW) + 30_000).toISOString())
      const retried = await refreshWith(worker, clientId, tokens.refresh_token)
      const successor = await retried.clone().json<{ refresh_token: string }>()
      const later = await refreshWith(worker, clientId, successor.refresh_token)

      expect([first.status, retried.status, later.status]).toEqual([200, 200, 200])
    },
  )

  it('keeps the refresh token, renewing nothing, when the mark cannot be written twice, and renews at the retry', async () => {
    const { kv, state } = failingKv('put', 'hollware:rotated:', 0, 2)
    const worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const [, grantId] = tokens.refresh_token.split(':')
    state.armed = true
    const logs = captureLogs()

    const first = await refreshWith(worker, clientId, tokens.refresh_token)
    const tried = state.tried
    const retried = await refreshWith(worker, clientId, tokens.refresh_token)
    const successor = await retried.clone().json<{ refresh_token: string }>()
    const later = await refreshWith(worker, clientId, successor.refresh_token)

    expect([first.status, first.headers.get('retry-after'), tried]).toEqual([503, '5', 2])
    expect(await first.json()).toMatchObject({ error: 'temporarily_unavailable' })
    expect([retried.status, later.status]).toEqual([200, 200])
    expect(
      logs
        .entries()
        .filter((entry) => /"kind":"(renewal|rotation|refresh)_/.test(JSON.stringify(entry))),
    ).toEqual([{ kind: 'renewal_refused', requestId: expect.any(String), grantId }])
  })

  it('renews a token another renewal rotated while this one could not mark it', async () => {
    let marks = 0
    let token = ''
    let worker: ReturnType<typeof boot> | undefined
    let clientId = ''
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        if (name !== 'put') return value.bind(target)
        return async (...args: Parameters<KVNamespace['put']>) => {
          if (token === '' || !args[0].startsWith('hollware:rotated:')) return target.put(...args)
          marks += 1
          if (marks !== 1 && marks !== 3) return target.put(...args)
          if (marks === 1 && worker !== undefined) {
            await refreshWith(worker, clientId, token)
          }
          throw new Error('429')
        }
      },
    })
    worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
    const granted = await tokenFor(worker, 'editor')
    clientId = granted.clientId
    token = granted.tokens.refresh_token

    const late = await refreshWith(worker, clientId, token)
    const { refresh_token } = await late.clone().json<{ refresh_token: string }>()
    const next = await refreshWith(worker, clientId, refresh_token)

    expect([late.status, marks, next.status]).toEqual([200, 4, 200])
  })

  it('ends, keeping the grant, a renewal whose token another renewal spent unmarked while it could not mark it', async () => {
    let phase: 'idle' | 'ours' | 'other' = 'idle'
    let marks = 0
    let reads = 0
    let token = ''
    let worker: ReturnType<typeof boot> | undefined
    let clientId = ''
    let other: Response | undefined
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        return async (...args: unknown[]) => {
          const key = String(args[0])
          if (phase === 'other' && name === 'get' && key.startsWith('grant:') && ++reads === 2) {
            return null
          }
          if (phase !== 'idle' && name === 'put' && key.startsWith('hollware:rotated:')) {
            marks += 1
            if (phase === 'ours' && marks === 1 && worker !== undefined) {
              phase = 'other'
              other = await refreshWith(worker, clientId, token)
              phase = 'ours'
            }
            throw new Error('429')
          }
          return Reflect.apply(value, target, args)
        }
      },
    })
    worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
    const granted = await tokenFor(worker, 'editor')
    clientId = granted.clientId
    token = granted.tokens.refresh_token
    phase = 'ours'

    const ended = await refreshWith(worker, clientId, token)
    phase = 'idle'
    const { refresh_token } = await (other ?? new Response('{}')).clone().json<{
      refresh_token: string
    }>()
    const next = await refreshWith(worker, clientId, refresh_token)

    expect([other?.status, ended.status, marks, next.status]).toEqual([200, 400, 3, 200])
    expect(await ended.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('tells a renewal whose grant was revoked while it could not mark it that the grant is gone, not to use another token', async () => {
    let revoked = ''
    let marks = 0
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        return async (...args: unknown[]) => {
          const key = String(args[0])
          if (revoked !== '' && name === 'put' && key.startsWith('hollware:rotated:')) {
            marks += 1
            if (marks === 2) await env.OAUTH_KV.delete(revoked)
            throw new Error('429')
          }
          return Reflect.apply(value, target, args)
        }
      },
    })
    const worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const [userId, grantId] = tokens.refresh_token.split(':')
    revoked = `grant:${userId}:${grantId}`

    const ended = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([ended.status, marks]).toEqual([400, 2])
    expect(await ended.json()).toEqual({
      error: 'invalid_grant',
      error_description: 'Grant not found',
    })
  })

  it('keeps the refresh token when KV cannot read it again after it could not mark it, and renews at the retry', async () => {
    let armed = false
    let marks = 0
    let reads = 0
    const kv = new Proxy(env.OAUTH_KV, {
      get: (target, name) => {
        const value: unknown = Reflect.get(target, name)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const key = String(args[0])
          if (armed && name === 'put' && key.startsWith('hollware:rotated:') && ++marks <= 2) {
            return Promise.reject(new Error('429'))
          }
          if (armed && name === 'get' && key.startsWith('grant:') && ++reads === 3) {
            return Promise.reject(new Error('KV is unavailable'))
          }
          return Reflect.apply(value, target, args)
        }
      },
    })
    const worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: kv } })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    armed = true

    const first = await refreshWith(worker, clientId, tokens.refresh_token)
    const read = reads
    const retried = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([first.status, read, retried.status]).toEqual([503, 3, 200])
  })

  it('renews a token it read before KV showed it, and logs the rotation it could not mark after', async () => {
    const { kv, state } = failingKv('get', 'grant:', 1, 1)
    const writes = failingKv('put', 'hollware:rotated:', 0, 1)
    const both = new Proxy(kv, {
      get: (target, name) =>
        name === 'put' ? writes.kv.put.bind(writes.kv) : Reflect.get(target, name),
    })
    const worker = boot({ config: WITH_REGISTRATION, bindings: { OAUTH_KV: both } })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const [, grantId] = tokens.refresh_token.split(':')
    state.armed = true
    writes.state.armed = true
    const logs = captureLogs()

    const first = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([first.status, writes.state.tried]).toEqual([200, 1])
    expect(logs.entries()).toContainEqual({
      kind: 'rotation_unrecorded',
      requestId: expect.any(String),
      grantId,
    })
  })

  it('refuses a refresh token nobody was given, marks no rotation of it, and keeps the grant it names', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const [userId, grantId] = tokens.refresh_token.split(':')

    const forged = await refreshWith(worker, clientId, `${userId}:${grantId}:forged`)
    const marked = await env.OAUTH_KV.list({ prefix: `hollware:rotated:${grantId}:` })
    const own = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([forged.status, marked.keys, own.status]).toEqual([400, [], 200])
  })

  it('counts the grace of a token from its own rotation, whatever is asked with the next one', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const after = (seconds: number) =>
      worker.clock.set(new Date(Date.parse(NOW) + seconds * 1_000).toISOString())
    const rotated = await refreshWith(worker, clientId, tokens.refresh_token)
    const next = await rotated.json<{ refresh_token: string }>()
    after(50)
    const refused = await refreshWith(
      worker,
      clientId,
      next.refresh_token,
      'application/x-www-form-urlencoded',
      'https://elsewhere.example/mcp',
    )
    after(70)
    const spent = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([rotated.status, refused.status, spent.status]).toEqual([200, 400, 400])
  })

  it('counts the grace from the first use, however often the token comes back', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const statuses: number[] = []
    for (const seconds of [0, 50, 100]) {
      worker.clock.set(new Date(Date.parse(NOW) + seconds * 1_000).toISOString())
      statuses.push((await refreshWith(worker, clientId, tokens.refresh_token)).status)
    }

    expect(statuses).toEqual([200, 200, 400])
  })

  it('revokes the grant when a spent refresh token comes back after the grace', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { userId, clientId, tokens } = await tokenFor(worker, 'editor')
    const rotated = await (
      await refreshWith(worker, clientId, tokens.refresh_token)
    ).json<{
      access_token: string
      refresh_token: string
    }>()
    worker.clock.set(new Date(Date.parse(NOW) + 61_000).toISOString())

    const stolen = await refreshWith(worker, clientId, tokens.refresh_token)
    const own = await refreshWith(worker, clientId, rotated.refresh_token)
    const access = await callRaw(
      worker.endpoint(rotated.access_token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )

    expect([stolen.status, (await stolen.json<{ error: string }>()).error]).toEqual([
      400,
      'invalid_grant',
    ])
    expect([own.status, access.status]).toEqual([400, 401])
    const { results } = await env.DB.prepare(
      "SELECT action, outcome, actor_kind, target_type FROM audit_log WHERE actor_user_id = ?1 AND action = 'app.refresh_reused'",
    )
      .bind(userId)
      .all()
    expect(results).toEqual([
      {
        action: 'app.refresh_reused',
        outcome: 'denied',
        actor_kind: 'system',
        target_type: 'grant',
      },
    ])
  })

  it('revokes it too when the spent token comes with the media type in capitals', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')
    const rotated = await (
      await refreshWith(worker, clientId, tokens.refresh_token)
    ).json<{ refresh_token: string }>()
    worker.clock.set(new Date(Date.parse(NOW) + 61_000).toISOString())

    const stolen = await refreshWith(
      worker,
      clientId,
      tokens.refresh_token,
      ' Application/X-WWW-Form-Urlencoded; charset=UTF-8',
    )
    const own = await refreshWith(worker, clientId, rotated.refresh_token)

    expect([stolen.status, own.status]).toEqual([400, 400])
  })

  it('is refused at once when the person is no longer a member of the site', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { userId, tokens } = await tokenFor(worker, 'editor')
    const before = await callRaw(
      worker.endpoint(tokens.access_token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )
    await env.DB.prepare('DELETE FROM members WHERE user_id = ?1').bind(userId).run()
    const logs = captureLogs()

    const after = await callRaw(
      worker.endpoint(tokens.access_token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )

    expect([before.status, after.status]).toEqual([200, 401])
    expect(logs.entries()).toContainEqual(
      expect.objectContaining({ kind: 'auth_refused', reason: 'no_user' }),
    )
  })

  it('is refused by the deployment of another site, though it shares the KV and the URL', async () => {
    const [definition] = Object.values(CONFIG.sites ?? {})
    if (definition === undefined) throw new Error('the test config has no site')
    const other = boot({
      config: defineConfig({
        sites: { [OTHER_SITE_KEY]: definition },
        auth: { dynamicClientRegistration: true },
      }),
    })
    const { tokens } = await tokenFor(other, 'owner', OTHER_SITE_KEY)
    const logs = captureLogs()

    const response = await callRaw(
      boot().endpoint(tokens.access_token),
      'modern',
      'list_entries',
      INPUTS.list_entries,
    )

    expect(response.status).toBe(401)
    expect(logs.entries()).toContainEqual(expect.objectContaining({ reason: 'other_site' }))
  })

  const listAt = (worker: Booted, path: string, token: string) =>
    worker.send(path, {
      method: 'POST',
      token,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })

  it('reaches only the resource it was issued for: /mcp, its editorial profile or /v1', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const full = await tokenFor(worker, 'owner')
    const editorial = await tokenFor(worker, 'owner', SITE_KEY, ALL, EDITORIAL)

    const statuses = await Promise.all(
      [
        listAt(worker, '/mcp', full.tokens.access_token),
        listAt(worker, '/mcp/editorial', full.tokens.access_token),
        listAt(worker, '/mcp/editorial', editorial.tokens.access_token),
        listAt(worker, '/mcp', editorial.tokens.access_token),
        worker.send('/v1/site', { token: editorial.tokens.access_token }),
      ].map(async (response) => (await response).status),
    )

    expect(statuses).toEqual([200, 401, 200, 401, 401])
  })

  it('refreshes for the resource it was issued for, and no other', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { clientId, tokens } = await tokenFor(worker, 'editor')

    const other = await refreshWith(worker, clientId, tokens.refresh_token, undefined, EDITORIAL)
    const own = await refreshWith(worker, clientId, tokens.refresh_token)

    expect([other.status, own.status]).toEqual([400, 200])
  })

  it('reaches both profiles as a personal token', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { role: 'owner' })

    const statuses = [
      (await listAt(worker, '/mcp', token)).status,
      (await listAt(worker, '/mcp/editorial', token)).status,
    ]

    expect(statuses).toEqual([200, 200])
  })

  it('is refused at /v1: it was issued for /mcp', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const { tokens } = await tokenFor(worker, 'owner')

    const response = await worker.send('/v1/site', { token: tokens.access_token })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"')
  })
})

describe("the admin's own routes and the tokens of other clients", () => {
  it('refuse a token of another client, even for /v1 with schema:admin, the admin alone may use', async () => {
    const worker = boot({ config: WITH_REGISTRATION })
    const person = await signedIn('owner')
    const clientId = await register(worker)
    const { verifier, challenge } = await pkce()
    const scope = `${ALL} schema:admin`
    const { handle, offered, cookies } = await consent(
      worker,
      clientId,
      challenge,
      person.cookie,
      scope,
      `${PUBLIC_URL}/v1`,
    )
    expect(offered).toContain('schema:admin')
    const redirect = await allow(worker, handle, cookies, ['content:read', 'schema:admin'])
    const code = new URL(redirect.headers.get('location') ?? '').searchParams.get('code') ?? ''
    const tokens = await exchange(worker, clientId, code, verifier, `${PUBLIC_URL}/v1`)

    const read = await worker.send('/v1/site', { token: tokens.access_token })
    const admin = await worker.send('/v1/admin/tokens', { token: tokens.access_token })

    expect(read.status).toBe(200)
    expect(admin.status).toBe(403)
    expect(await admin.json()).toMatchObject({ message: 'Only the admin may do this.' })
  })
})
