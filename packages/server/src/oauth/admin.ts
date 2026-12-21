import { HollwareError } from '@hollware/core'
import type { HollwareEnv } from '../index.ts'
import type { OAuth } from './server.ts'

const KEY = 'hollware:admin-client:'

export interface AdminClient {
  readonly clientId: string
  readonly redirectUri: string
}

function valueOf(db: D1Database, key: string) {
  return db
    .prepare('SELECT value FROM _hollware_meta WHERE key = ?1')
    .bind(key)
    .first<string>('value')
}

export async function importClients(env: HollwareEnv) {
  const db = env.DB
  const key = 'admin-origins'
  const origins = adminOrigins(env)
  if ((await valueOf(db, key)) === origins) return
  const found = await rememberClients(db, env.OAUTH_KV, origins)
  for (const issuer of issuersOf(env.HOLLWARE_PREVIOUS_ADMIN_ORIGINS ?? ''))
    if (!found.has(issuer)) throw new Error(issuer)
  await db
    .prepare('INSERT OR REPLACE INTO _hollware_meta (key,value) VALUES (?1,?2)')
    .bind(key, origins)
    .run()
}

export async function adminClient(oauth: OAuth, env: HollwareEnv): Promise<AdminClient> {
  const redirectUri = oauth.adminCallback
  const key = KEY + redirectUri
  const known = await valueOf(env.DB, key)
  if (known !== null) return { clientId: known, redirectUri }
  const other =
    KEY +
    oauth.issuer +
    (redirectUri === oauth.issuer + '/callback' ? '/admin/callback' : '/callback')
  const [previous, alternate] = await Promise.all([env.OAUTH_KV.get(key), env.OAUTH_KV.get(other)])
  if (alternate !== null)
    await env.DB.prepare('INSERT OR IGNORE INTO _hollware_meta (key,value) VALUES (?1,?2)')
      .bind(other, alternate)
      .run()
  const id =
    previous ??
    (
      await oauth.authorizationServer.getOAuthApi(env).createClient({
        clientName: 'Hollware admin',
        redirectUris: [redirectUri],
        tokenEndpointAuthMethod: 'none',
      })
    ).clientId
  const clientId = await env.DB.prepare(
    'INSERT INTO _hollware_meta (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=value RETURNING value',
  )
    .bind(key, id)
    .first<string>('value')
  if (clientId === null) throw new Error('The admin client was not registered')
  return { clientId, redirectUri }
}

export function adminOrigins(env: HollwareEnv) {
  return [env.HOLLWARE_PUBLIC_URL, env.HOLLWARE_PREVIOUS_ADMIN_ORIGINS].join(' ').trim()
}

export async function rememberClients(
  db: D1Database,
  kv: KVNamespace,
  origins: string,
  held?: () => void,
) {
  const found = new Set<string>()
  for (const issuer of issuersOf(origins)) {
    held?.()
    const clients = await Promise.all(
      ['/callback', '/admin/callback'].map((path) => kv.get(KEY + issuer + path)),
    )
    for (const client of clients) {
      if (!client) continue
      found.add(issuer)
      held?.()
      await db
        .prepare('INSERT OR IGNORE INTO _hollware_meta (key,value) VALUES (?1,?2)')
        .bind(KEY + 'legacy:' + client, client)
        .run()
    }
  }
  return found
}

function issuersOf(origins: string) {
  return new Set(
    origins
      .split(/\s+/)
      .filter((value) => /^https?:\/\//i.test(value) && URL.canParse(value))
      .map((value) => new URL(value).origin),
  )
}

export async function registeredClients(
  db: D1Database,
  kv: KVNamespace,
  user: string,
): Promise<Set<string>> {
  const job = await db
    .prepare('SELECT id,origins FROM admin_sign_outs WHERE user_id=?1 AND origins IS NOT NULL')
    .bind(user)
    .first<{ id: string; origins: string }>()
  if (!job) return adminClientIds(db)
  try {
    await rememberClients(db, kv, job.origins)
  } catch {
    throw new HollwareError('unavailable', 'Admin registration pending.', 'Retry in a minute.')
  }
  const written = await db
    .prepare('UPDATE admin_sign_outs SET origins=NULL WHERE id=?1 AND origins=?2')
    .bind(job.id, job.origins)
    .run()
  if (!written.meta.changes) return registeredClients(db, kv, user)
  return adminClientIds(db)
}

export async function isAdminClient(
  db: D1Database,
  kv: KVNamespace,
  user: string,
  client: unknown,
): Promise<boolean> {
  const found = await db
    .prepare(
      'SELECT ?3 IN (SELECT value FROM _hollware_meta WHERE key GLOB ?2)k,EXISTS(SELECT 1 FROM admin_sign_outs WHERE user_id=?1 AND origins IS NOT NULL)p',
    )
    .bind(user, KEY + '*', String(client))
    .first<{ k: number; p: number }>()
  return found?.k || !found?.p
    ? found?.k === 1
    : (await registeredClients(db, kv, user)).has(String(client))
}

export async function adminClientIds(db: D1Database) {
  const { results } = await db
    .prepare('SELECT value FROM _hollware_meta WHERE key GLOB ?1')
    .bind(KEY + '*')
    .all<{ value: string }>()
  return new Set(results.map(({ value }) => value))
}
