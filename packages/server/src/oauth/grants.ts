import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

type Grants = Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>

const LISTED = 1000

const DROPPED = 100

const DROP_PAGES = 3

const CLEANUP_PAGE = 50

const CLEANUP_OPERATIONS = 200

const CLEANUP_PAGES = 3

const MOVED = 'UPDATE grant_cleanups SET cursor = ?2, tokens = ?3, updated_at = ?4 WHERE id = ?1'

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
  const oldest = db.prepare('SELECT * FROM grant_cleanups ORDER BY created_at, id LIMIT 1')
  let spent = 0
  for (let page = 0; page < CLEANUP_PAGES && spent < CLEANUP_OPERATIONS; page++) {
    const cleanup = await oldest.first<{
      id: string
      site_id: string
      user_id: string
      everywhere: number
      cursor: string | null
      tokens: string | null
    }>()
    if (cleanup === null) return
    const listed = await kv.list({
      prefix: `grant:${cleanup.user_id}:`,
      limit: CLEANUP_PAGE,
      cursor: cleanup.cursor,
    })
    spent++
    if ((await oldest.first<{ id: string }>())?.id !== cleanup.id) return
    for (const { name } of listed.keys) {
      if (spent++ >= CLEANUP_OPERATIONS) return
      const grant = await kv.get<{ metadata?: unknown }>(name, 'json')
      if (grant === null) return
      if (!cleanup.everywhere && siteOf(grant.metadata) !== cleanup.site_id) continue
      const [held, from] = (cleanup.tokens ?? '').split(' ')
      for (let cursor = held === name ? from : ''; ;) {
        const room = CLEANUP_OPERATIONS - spent - 2
        if (room < 1) {
          await db.prepare(MOVED).bind(cleanup.id, cleanup.cursor, `${name} ${cursor}`, now).run()
          return
        }
        const tokens: KVNamespaceListResult<unknown> = await kv.list({
          prefix: `token${name.slice(5)}:`,
          limit: room,
          cursor: cursor || null,
        })
        for (const token of tokens.keys) await kv.delete(token.name)
        spent += 1 + tokens.keys.length
        if (tokens.list_complete) break
        cursor = tokens.cursor
      }
      await kv.delete(name)
      spent++
    }
    const written = await (
      listed.list_complete
        ? db
            .prepare('DELETE FROM grant_cleanups WHERE user_id = ?1 AND (?2 = 1 OR id = ?3)')
            .bind(cleanup.user_id, cleanup.everywhere, cleanup.id)
        : db.prepare(MOVED).bind(cleanup.id, listed.cursor, null, now)
    ).run()
    if (written.meta.changes === 0) return
  }
}
