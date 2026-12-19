import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

type Grants = Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>

const LISTED = 1000

const DROPPED = 100

const DROP_PAGES = 3

const CLEANUP_PAGE = 50

const CLEANUP_OPERATIONS = 200

const CLEANUP_DRAINS = 5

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
  let spent = 0
  const { results: drains } = await db
    .prepare('SELECT * FROM grant_drains ORDER BY created_at, name LIMIT ?1')
    .bind(CLEANUP_DRAINS)
    .all<{ id: string; name: string; cursor: string | null; pass: number }>()
  for (const drain of drains) {
    if (spent + 3 > CLEANUP_OPERATIONS) return
    let { cursor, pass } = drain
    let done = false
    for (let room; (room = CLEANUP_OPERATIONS - spent - 2) > 0;) {
      if (cursor === null && pass === 0) {
        await kv.delete(drain.name)
        spent++
      }
      const tokens: KVNamespaceListResult<unknown> = await kv.list({
        prefix: `token${drain.name.slice(5)}:`,
        limit: room,
        cursor,
      })
      for (const token of tokens.keys) await kv.delete(token.name)
      spent += 1 + tokens.keys.length
      if (!tokens.list_complete) cursor = tokens.cursor
      else {
        if (pass) {
          spent++
          if ((await kv.get(drain.name)) === null) {
            done = true
            break
          }
        }
        pass ^= 1
        cursor = null
      }
    }
    await (
      done
        ? db
            .prepare('DELETE FROM grant_drains WHERE id = ?1 AND cursor IS ?2 AND pass = ?3')
            .bind(drain.id, drain.cursor, drain.pass)
        : db
            .prepare(
              'UPDATE grant_drains SET cursor = ?4, pass = ?5, updated_at = ?6 WHERE id = ?1 AND cursor IS ?2 AND pass = ?3',
            )
            .bind(drain.id, drain.cursor, drain.pass, cursor, pass, now)
    ).run()
  }
  if (drains.length === CLEANUP_DRAINS || spent + CLEANUP_PAGE + 1 > CLEANUP_OPERATIONS) return
  const cleanup = await db
    .prepare('SELECT * FROM grant_cleanups ORDER BY created_at, id LIMIT 1')
    .first<{
      id: string
      site_id: string
      user_id: string
      everywhere: number
      cursor: string | null
      pass: number
    }>()
  if (cleanup === null) return
  const listed = await kv.list({
    prefix: `grant:${cleanup.user_id}:`,
    limit: CLEANUP_PAGE,
    cursor: cleanup.cursor,
  })
  const found: string[] = []
  for (const { name } of listed.keys) {
    const grant = await kv.get<{ metadata?: unknown }>(name, 'json')
    if (grant === null) return
    if (cleanup.everywhere || siteOf(grant.metadata) === cleanup.site_id) found.push(name)
  }
  const read = [cleanup.id, cleanup.cursor, cleanup.pass]
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO grant_drains (id, site_id, name, pass, created_at, updated_at)
          SELECT 'anm_' || upper(hex(randomblob(13))), ?2, value, 0, ?4, ?4 FROM json_each(?3)
          WHERE EXISTS (SELECT 1 FROM grant_cleanups WHERE id = ?1)`,
      )
      .bind(cleanup.id, cleanup.site_id, JSON.stringify(found), now),
    listed.list_complete && cleanup.pass
      ? db
          .prepare(
            `DELETE FROM grant_cleanups WHERE user_id = ?2 AND (?3 = 1 OR id = ?1)
              AND EXISTS (SELECT 1 FROM grant_cleanups WHERE id = ?1)`,
          )
          .bind(cleanup.id, cleanup.user_id, cleanup.everywhere)
      : db
          .prepare(
            'UPDATE grant_cleanups SET cursor = ?4, pass = ?5, updated_at = ?6 WHERE id = ?1 AND cursor IS ?2 AND pass = ?3',
          )
          .bind(
            ...read,
            listed.list_complete ? null : listed.cursor,
            listed.list_complete ? 1 : cleanup.pass,
            now,
          ),
  ])
}
