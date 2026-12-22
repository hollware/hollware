import { generatePersonalToken, hashPersonalToken, newId } from '@hollware/core'
import type { TestHarness } from 'wrangler'
import { HOLLWARE_URL, HOLLWARE_WORKER } from './workers.ts'

export const SITE_KEY = 'playground'

export const ALL_SCOPES = ['content:read', 'content:write', 'content:publish', 'schema:admin']

interface Statement {
  bind(...values: unknown[]): Statement
}

interface Database {
  prepare(sql: string): Statement
  batch(statements: Statement[]): Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function migrate(server: TestHarness): Promise<void> {
  await server.getWorker(HOLLWARE_WORKER).applyD1Migrations('DB')
}

export async function seedOwnerToken(
  server: TestHarness,
  scopes: readonly string[] = ALL_SCOPES,
  site: string = SITE_KEY,
  bounds: string | null = null,
): Promise<string> {
  const env = await server.getWorker<{ DB: Database }>(HOLLWARE_WORKER).getEnv()
  const now = new Date().toISOString()
  const userId = newId('usr')
  const token = generatePersonalToken()
  await env.DB.batch([
    env.DB.prepare(
      'INSERT OR IGNORE INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)',
    ).bind(site, now),
    env.DB.prepare(
      "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Owner', 'owner', ?2, ?2)",
    ).bind(userId, now),
    env.DB.prepare(
      "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, ?2, ?3, 'owner', ?4, ?4)",
    ).bind(newId('mbr'), site, userId, now),
    env.DB.prepare(
      `INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, created_at, updated_at, bounds)
          VALUES (?1, ?2, ?3, 'harness', ?4, ?5, ?6, ?6, ?7)`,
    ).bind(
      newId('tok'),
      site,
      userId,
      await hashPersonalToken(token),
      JSON.stringify(bounds === null ? scopes : []),
      now,
      bounds === null ? null : JSON.stringify({ ...JSON.parse(bounds), scopes }),
    ),
  ])
  return token
}

export interface ToolAnswer {
  readonly isError: boolean
  readonly output: Record<string, unknown>
}

export function agentWith(server: TestHarness, token: string, path = '/mcp') {
  return {
    async call(
      tool: string,
      args: Record<string, unknown>,
      meta: Record<string, unknown> = {},
    ): Promise<ToolAnswer> {
      const response = await server.fetch(`${HOLLWARE_URL}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/call',
          'mcp-name': tool,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: tool,
            arguments: args,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientInfo': { name: 'harness-agent', version: '0.0.0' },
              'io.modelcontextprotocol/clientCapabilities': {},
              ...meta,
            },
          },
        }),
      })
      const message: unknown = await response.json()
      const result = isRecord(message) ? message['result'] : undefined
      if (response.status !== 200 || !isRecord(result)) {
        throw new Error(`${tool} was not answered: ${response.status} ${JSON.stringify(message)}`)
      }
      const structured = result['structuredContent']
      const content = result['content']
      const text = Array.isArray(content) && isRecord(content[0]) ? content[0]['text'] : undefined
      const output: unknown = isRecord(structured)
        ? structured
        : typeof text === 'string'
          ? JSON.parse(text)
          : undefined
      if (!isRecord(output))
        throw new Error(`${tool} answered no output: ${JSON.stringify(result)}`)
      return { isError: result['isError'] === true, output }
    },
  }
}

export type Agent = ReturnType<typeof agentWith>

export interface Draft {
  readonly collection?: string
  readonly locale: 'es' | 'en'
  readonly slug: string
  readonly markdown: string
  readonly parent?: string
}

function entryOf(answer: ToolAnswer): { id: string; version: number } {
  const { entry } = answer.output
  if (!isRecord(entry) || typeof entry['id'] !== 'string' || typeof entry['version'] !== 'number') {
    throw new Error(`the answer has no entry: ${JSON.stringify(answer.output)}`)
  }
  return { id: entry['id'], version: entry['version'] }
}

export async function createDraft(agent: Agent, draft: Draft) {
  const answer = await agent.call('create_draft', { collection: 'blog', ...draft })
  if (answer.output['outcome'] !== 'saved') {
    throw new Error(`${draft.locale}/${draft.slug} was not saved: ${JSON.stringify(answer.output)}`)
  }
  return entryOf(answer)
}

function warningsOf(answer: ToolAnswer): { contract: unknown; path: unknown }[] {
  const { verdict } = answer.output
  const warnings = isRecord(verdict) ? verdict['warnings'] : undefined
  if (!Array.isArray(warnings)) {
    throw new Error(`the answer lists no warnings: ${JSON.stringify(answer.output)}`)
  }
  return warnings.map((warning: unknown) => ({
    contract: isRecord(warning) ? warning['contract'] : undefined,
    path: isRecord(warning) ? warning['path'] : undefined,
  }))
}

export async function publishNew(agent: Agent, draft: Draft): Promise<string> {
  const { id, version } = await createDraft(agent, draft)
  let answer = await agent.call('publish', { id, version })
  if (answer.output['outcome'] === 'needs_acknowledgement') {
    answer = await agent.call('publish', { id, version, acknowledgeWarnings: warningsOf(answer) })
  }
  if (answer.output['outcome'] !== 'published') {
    throw new Error(
      `${draft.locale}/${draft.slug} was not published: ${JSON.stringify(answer.output)}`,
    )
  }
  return id
}

export async function publishHelpTree(agent: Agent): Promise<void> {
  const page = (slug: string, title: string, parent?: string) => ({
    collection: 'help',
    locale: 'es' as const,
    slug,
    markdown: `---\ntitle: ${title}\n---\n\nTexto de ${title}.\n`,
    ...(parent === undefined ? {} : { parent }),
  })
  await publishNew(agent, page('cuenta', 'Cuenta'))
  await publishNew(agent, page('facturacion', 'Facturación'))
  await publishNew(agent, page('pagos', 'Pagos', 'facturacion'))
  await publishNew(agent, page('reembolsos', 'Reembolsos', 'pagos'))
}

export async function moveHelpEntry(agent: Agent, slug: string, parent: string): Promise<void> {
  const found = await agent.call('get_entry', { collection: 'help', locale: 'es', slug })
  const entry: unknown = found.output['entry']
  if (typeof entry !== 'object' || entry === null) throw new Error(`${slug} is not there`)
  const moved = await agent.call('move_entry', {
    id: Reflect.get(entry, 'id'),
    version: Reflect.get(entry, 'version'),
    parent,
  })
  if (moved.output['outcome'] !== 'moved') {
    throw new Error(`${slug} did not move: ${JSON.stringify(moved.output)}`)
  }
}

export async function changesetPreviewOf(
  agent: Agent,
  change: { readonly slug: string; readonly markdown: string; readonly path: string },
): Promise<{ readonly changeset: string; readonly url: URL }> {
  const opened = await agent.call('create_changeset', { title: `Preview of ${change.slug}` })
  const changeset = opened.output['changeset']
  const id = isRecord(changeset) ? changeset['id'] : undefined
  if (typeof id !== 'string') throw new Error(`no ChangeSet: ${JSON.stringify(opened.output)}`)
  const read = await agent.call('get_entry', {
    collection: 'blog',
    locale: 'en',
    slug: change.slug,
  })
  const entry = read.output['entry']
  if (!isRecord(entry)) throw new Error(`no entry ${change.slug}: ${JSON.stringify(read.output)}`)
  const written = await agent.call('update_draft', {
    id: entry['id'],
    version: entry['version'],
    markdown: change.markdown,
    changeset: id,
  })
  if (written.output['outcome'] !== 'saved') {
    throw new Error(`not saved in the ChangeSet: ${JSON.stringify(written.output)}`)
  }
  const link = await agent.call('preview_changeset', { id, path: change.path })
  const url = link.output['url']
  if (typeof url !== 'string') throw new Error(`no preview link: ${JSON.stringify(link.output)}`)
  return { changeset: id, url: new URL(url) }
}

export interface AdminSession {
  readonly access: string
  readonly userId: string
  call(path: string, body?: unknown, method?: string): ReturnType<TestHarness['fetch']>
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function textOf(value: unknown, ...path: string[]): string {
  let current = value
  for (const key of path) current = isRecord(current) ? current[key] : undefined
  return typeof current === 'string' ? current : ''
}

export async function signInToAdmin(
  server: TestHarness,
  role: 'owner' | 'admin' | 'editor' | 'author',
  site: string = SITE_KEY,
): Promise<AdminSession> {
  const { softAuthenticator } =
    await import('../../../../packages/server/tests/support/authenticator.ts')
  const env = await server.getWorker<{ DB: Database }>(HOLLWARE_WORKER).getEnv()
  const invitation = `hw_inv_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`
  const now = new Date().toISOString()
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO invitations (id, site_id, hash, role, user_id, email, expires_at, used_at, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, NULL, ?5, '2099-01-01T00:00:00.000Z', NULL, ?6, ?6)`,
    ).bind(
      newId('inv'),
      site,
      await sha256Hex(invitation),
      role,
      `${crypto.randomUUID()}@example.org`,
      now,
    ),
  ])
  const post = (path: string, body: object) =>
    server.fetch(`${HOLLWARE_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: HOLLWARE_URL },
      body: JSON.stringify(body),
    })
  const authenticator = await softAuthenticator(HOLLWARE_URL)
  const asked: unknown = await (await post('/auth/register/options', { invitation })).json()
  const registered = await post('/auth/register/verify', {
    challengeId: textOf(asked, 'challengeId'),
    response: await authenticator.register({
      challenge: textOf(asked, 'options', 'challenge'),
      user: { id: textOf(asked, 'options', 'user', 'id') },
    }),
    name: `A ${role}`,
    label: 'Harness',
  })
  const cookie = (registered.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const admin: unknown = await (await server.fetch(`${HOLLWARE_URL}/admin/config.json`)).json()
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: textOf(admin, 'clientId'),
    redirect_uri: textOf(admin, 'redirectUri'),
    scope: textOf(admin, 'scope'),
    state: 's',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: textOf(admin, 'resource'),
  })
  const redirect = await server.fetch(`${HOLLWARE_URL}/authorize?${query.toString()}`, {
    headers: { cookie },
    redirect: 'manual',
  })
  const code = new URL(redirect.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const tokens: unknown = await (
    await server.fetch(`${HOLLWARE_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: textOf(admin, 'redirectUri'),
        client_id: textOf(admin, 'clientId'),
        code_verifier: verifier,
        resource: textOf(admin, 'resource'),
      }).toString(),
    })
  ).json()
  const access = textOf(tokens, 'access_token')
  const call = (path: string, body?: unknown, method?: string) =>
    server.fetch(`${HOLLWARE_URL}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${access}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const me: unknown = await (await call('/v1/admin/me')).json()
  return { access, userId: textOf(me, 'user', 'id'), call }
}
