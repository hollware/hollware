import type { HollwareEnv } from '../index.ts'
import type { OAuth } from './server.ts'

const KEY = 'hollware:admin-client:'

export interface AdminClient {
  readonly clientId: string
  readonly redirectUri: string
}

export async function adminClient(oauth: OAuth, env: HollwareEnv): Promise<AdminClient> {
  const redirectUri = oauth.adminCallback
  const key = KEY + redirectUri
  const known = await env.DB.prepare('SELECT value FROM _hollware_meta WHERE key = ?1')
    .bind(key)
    .first<string>('value')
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

export async function adminClientIds(db: D1Database) {
  const { results } = await db
    .prepare('SELECT value FROM _hollware_meta WHERE key GLOB ?1')
    .bind(KEY + '*')
    .all<{ value: string }>()
  return new Set(results.map(({ value }) => value))
}
