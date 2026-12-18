import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

type Grants = Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>

const LISTED = 1000

const DROPPED = 100

const DROP_PAGES = 3

const CLEANUP_PAGE = 50

const CLEANUP_PAGES = 3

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

export function siteOf(metadata: unknown): string | null {
  if (typeof metadata !== 'object' || metadata === null) return null
  const site: unknown = Reflect.get(metadata, 'site')
  return typeof site === 'string' ? site : null
}

export async function endGrantsOf(
  db: D1Database,
  helpers: Grants,
  input: { readonly site: string; readonly userId: string; readonly now: string },
): Promise<boolean> {
  const cleanup = await db
    .prepare(
      'SELECT id, everywhere, cursor FROM grant_cleanups WHERE site_id = ?1 AND user_id = ?2',
    )
    .bind(input.site, input.userId)
    .first<{ id: string; everywhere: number; cursor: string | null }>()
  if (cleanup === null) return true
  let cursor = cleanup.cursor ?? undefined
  let revoked = 0
  for (let page = 0; page < CLEANUP_PAGES && revoked < CLEANUP_PAGE; page++) {
    const listed = await helpers.listUserGrants(input.userId, {
      limit: CLEANUP_PAGE - revoked,
      ...(cursor === undefined ? {} : { cursor }),
    })
    for (const { id, metadata } of listed.items) {
      if (cleanup.everywhere !== 1 && siteOf(metadata) !== input.site) continue
      await helpers.revokeGrant(id, input.userId)
      revoked += 1
    }
    cursor = listed.cursor
    if (cursor === undefined) {
      const ended = await db
        .prepare('DELETE FROM grant_cleanups WHERE id = ?1 OR (?2 = 1 AND user_id = ?3)')
        .bind(cleanup.id, cleanup.everywhere, input.userId)
        .run()
      return ended.meta.changes > 0
    }
    await db
      .prepare('UPDATE grant_cleanups SET cursor = ?2, updated_at = ?3 WHERE id = ?1')
      .bind(cleanup.id, cursor, input.now)
      .run()
  }
  return false
}
