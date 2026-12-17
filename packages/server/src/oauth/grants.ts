import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

type Grants = Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>

const LISTED = 1000

const DROPPED = 100

const DROP_PAGES = 3

export function openSince(held: unknown, since: string | null): boolean {
  if (since === null) return true
  const at: unknown =
    typeof held === 'object' && held !== null ? Reflect.get(held, 'signedInAt') : undefined
  return typeof at === 'string' && at >= since
}

async function collect(
  helpers: Pick<Grants, 'listUserGrants'>,
  userId: string,
  keep: (grant: GrantSummary) => boolean,
  most: { readonly grants: number; readonly pages: number },
): Promise<GrantSummary[]> {
  const grants: GrantSummary[] = []
  let cursor: string | undefined
  for (let page = 0; page < most.pages && grants.length < most.grants; page++) {
    const listed = await helpers.listUserGrants(userId, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    })
    grants.push(...listed.items.filter(keep))
    cursor = listed.cursor
    if (cursor === undefined) break
  }
  return grants.slice(0, most.grants)
}

const ANY = { grants: Infinity, pages: Infinity }

export function everyGrant(
  helpers: Pick<Grants, 'listUserGrants'>,
  userId: string,
  keep: (grant: GrantSummary) => boolean,
): Promise<GrantSummary[]> {
  return collect(helpers, userId, keep, ANY)
}

export function grantsOf(
  helpers: Pick<Grants, 'listUserGrants'>,
  userId: string,
  since: string | null,
): Promise<GrantSummary[]> {
  return collect(helpers, userId, ({ metadata }) => openSince(metadata, since), {
    ...ANY,
    grants: LISTED,
  })
}

export async function closedGrant(
  kv: KVNamespace,
  grant: { readonly userId: string; readonly grantId: string },
  since: string | null,
): Promise<boolean> {
  const held = await kv.get<{ metadata?: unknown }>(
    `grant:${grant.userId}:${grant.grantId}`,
    'json',
  )
  return held !== null && !openSince(held.metadata, since)
}

export async function dropClosed(helpers: Grants, userId: string, since: string): Promise<void> {
  const closed = await collect(helpers, userId, ({ metadata }) => !openSince(metadata, since), {
    grants: DROPPED,
    pages: DROP_PAGES,
  })
  for (const { id } of closed) await helpers.revokeGrant(id, userId)
}
