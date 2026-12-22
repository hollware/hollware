import { hashSecret } from '../identity/secrets.ts'
import { siteOf } from './grants.ts'

export const REUSE_GRACE_SECONDS = 60

const rotatedKey = (grantId: string, tokenId: string) => `hollware:rotated:${grantId}:${tokenId}`

interface RefreshToken {
  readonly token: string
  readonly userId: string
  readonly grantId: string
}

export async function refreshTokenOf(request: Request): Promise<RefreshToken | null> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/oauth/token') return null
  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/x-www-form-urlencoded') return null
  const form = new URLSearchParams(await request.clone().text())
  if (form.get('grant_type') !== 'refresh_token') return null
  const token = form.get('refresh_token') ?? ''
  const parts = token.split(':')
  const [userId, grantId] = parts
  if (parts.length !== 3 || userId === undefined || grantId === undefined) return null
  return { token, userId, grantId }
}

export interface ReusedGrant {
  readonly userId: string
  readonly grantId: string
  readonly site: string | null
}

export async function spentRefresh(
  kv: KVNamespace,
  refresh: RefreshToken,
  now: number,
): Promise<ReusedGrant | 'current' | 'retried' | null> {
  const grant = await kv.get<Record<string, unknown>>(
    `grant:${refresh.userId}:${refresh.grantId}`,
    {
      type: 'json',
    },
  )
  if (grant === null) return null
  const id = await hashSecret(refresh.token)
  if (grant['refreshTokenId'] === id) return 'current'
  if (grant['previousRefreshTokenId'] !== id) return null
  const rotated = Number(await kv.get(rotatedKey(refresh.grantId, id)))
  if (Number.isFinite(rotated) && rotated > 0 && now - rotated <= REUSE_GRACE_SECONDS) {
    return 'retried'
  }
  return { userId: refresh.userId, grantId: refresh.grantId, site: siteOf(grant['metadata']) }
}

export async function recordRotation(kv: KVNamespace, refresh: RefreshToken, now: number) {
  await kv.put(rotatedKey(refresh.grantId, await hashSecret(refresh.token)), String(now), {
    expirationTtl: REUSE_GRACE_SECONDS * 2,
  })
}

const revoked = (error_description: string) =>
  Response.json(
    { error: 'invalid_grant', error_description },
    { status: 400, headers: { 'cache-control': 'no-store' } },
  )

export function unrecordedAnswer(): Response {
  return Response.json(
    {
      error: 'temporarily_unavailable',
      error_description:
        'The renewal could not be recorded, so this refresh token was kept. Try it again in a few seconds.',
    },
    { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '5' } },
  )
}

export function reusedAnswer(): Response {
  return revoked(
    'This refresh token was already used, so its grant was revoked. Connect the app again.',
  )
}

export function spentAnswer(): Response {
  return revoked(
    'Another request renewed with this refresh token at the same time. Use the refresh token it received.',
  )
}

export function closedAnswer(): Response {
  return revoked(
    'The sign-in that connected this app was closed when the person proved their address or signed out everywhere. Connect the app again.',
  )
}
