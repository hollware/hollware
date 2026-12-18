import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

type Grants = Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>

const LISTED = 1000

const DROPPED = 100

const DROP_PAGES = 3

const CLEANUP_PAGE = 50

const CLEANUP_OPERATIONS = 200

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

export async function stepGrantCleanups(db: D1Database, kv: KVNamespace, now: string) {
  for (let spent = 0; spent < CLEANUP_OPERATIONS - 3;) {
    const cleanup = await db
      .prepare(
        'SELECT id, site_id AS site, user_id AS userId, everywhere, cursor FROM grant_cleanups ORDER BY created_at, id LIMIT 1',
      )
      .first<{
        id: string
        site: string
        userId: string
        everywhere: number
        cursor: string | null
      }>()
    if (cleanup === null) return
    const prefix = `grant:${cleanup.userId}:`
    const listed = await kv.list({
      prefix,
      limit: CLEANUP_PAGE,
      ...(cleanup.cursor === null ? {} : { cursor: cleanup.cursor }),
    })
    spent += 4
    if (
      (await db.prepare('SELECT 1 FROM grant_cleanups WHERE id = ?1').bind(cleanup.id).first()) ===
      null
    )
      return
    for (const { name } of listed.keys) {
      if (spent >= CLEANUP_OPERATIONS) return
      const grant = await kv.get<{ metadata?: unknown }>(name, 'json')
      spent += 1
      if (grant === null) return
      if (cleanup.everywhere !== 1 && siteOf(grant.metadata) !== cleanup.site) continue
      for (let left = true; left;) {
        const room = CLEANUP_OPERATIONS - spent - 2
        if (room < 1) return
        const tokens = await kv.list({
          prefix: `token:${cleanup.userId}:${name.slice(prefix.length)}:`,
          limit: room,
        })
        for (const token of tokens.keys) await kv.delete(token.name)
        spent += 1 + tokens.keys.length
        left = !tokens.list_complete
      }
      await kv.delete(name)
      spent += 1
    }
    const written = await (
      listed.list_complete
        ? db
            .prepare('DELETE FROM grant_cleanups WHERE id = ?1 OR (?2 = 1 AND user_id = ?3)')
            .bind(cleanup.id, cleanup.everywhere, cleanup.userId)
        : db
            .prepare('UPDATE grant_cleanups SET cursor = ?2, updated_at = ?3 WHERE id = ?1')
            .bind(cleanup.id, listed.cursor, now)
    ).run()
    if (written.meta.changes === 0) return
  }
}
