import { HollwareError } from '@hollware/core'
import type { HollwareEnv } from '../index.ts'
import type { OAuth } from './server.ts'

const KEY = 'hollware:admin-client:'

const pending = () =>
  new HollwareError('unavailable', 'Admin registration pending.', 'Retry in a minute.')

export const isPending = (error: unknown) =>
  error instanceof HollwareError && error.code === 'unavailable'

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
  return { clientId: clientId ?? id, redirectUri }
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
    const keys = [KEY + issuer + '/callback', KEY + issuer + '/admin/callback']
    const clients = await Promise.all(keys.map((key) => kv.get(key))).catch(() => {
      throw pending()
    })
    if (
      !clients.some(Boolean) &&
      !(await db
        .prepare('SELECT 1 FROM _hollware_meta WHERE key IN (?1,?2)')
        .bind(...keys)
        .first())
    )
      continue
    found.add(issuer)
    for (const client of clients) {
      if (!client) continue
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

export async function isAdminClient(
  db: D1Database,
  kv: KVNamespace,
  user: string,
  client: unknown,
): Promise<boolean> {
  const found = await db
    .prepare(
      'SELECT ?3 IN (SELECT value FROM _hollware_meta WHERE key GLOB ?2)k,(SELECT origins FROM admin_sign_outs WHERE user_id=?1)o',
    )
    .bind(user, KEY + '*', String(client))
    .first<{ k: number; o: string | null }>()
  if (found?.k || !found?.o) return found?.k === 1
  await rememberClients(db, kv, found.o)
  await db
    .prepare('UPDATE admin_sign_outs SET origins=NULL WHERE user_id=?1 AND origins=?2')
    .bind(user, found.o)
    .run()
  return isAdminClient(db, kv, user, client)
}

export async function adminClientIds(db: D1Database) {
  const { results } = await db
    .prepare('SELECT value FROM _hollware_meta WHERE key GLOB ?1')
    .bind(KEY + '*')
    .all<{ value: string }>()
  return new Set(results.map(({ value }) => value))
}
