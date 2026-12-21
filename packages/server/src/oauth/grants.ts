import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { registeredClients, adminClientIds, rememberClients } from './admin.ts'

type Grants = Pick<OAuthHelpers, 'listUserGrants' | 'revokeGrant'>

const LISTED = 1000

const DROPPED = 100

const DROP_PAGES = 3

const CLEANUP_PAGE = 50

const CLEANUP_OPERATIONS = 200

const CLEANUP_DRAINS = 3

export function openSince(held: unknown, since: string | null): boolean {
  if (since === null) return true
  const at: unknown =
    typeof held === 'object' && held !== null ? Reflect.get(held, 'signedInAt') : undefined
  return typeof at === 'string' && at >= since
}

async function collect(
  helpers: Pick<Grants, 'listUserGrants'>,
  userId: string,
  keep: (grant: GrantSummary) => boolean | Promise<boolean>,
  most: { readonly grants: number; readonly pages: number },
): Promise<GrantSummary[]> {
  const grants: GrantSummary[] = []
  let cursor: string | undefined
  for (let page = 0; page < most.pages && grants.length < most.grants; page++) {
    const listed = await helpers.listUserGrants(userId, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    })
    for (const item of listed.items) {
      if (await keep(item)) grants.push(item)
      if (grants.length === most.grants) return grants
    }
    cursor = listed.cursor
    if (cursor === undefined) break
  }
  return grants
}

const ANY = { grants: Infinity, pages: Infinity }

export function everyGrant(
  helpers: Pick<Grants, 'listUserGrants'>,
  userId: string,
  keep: (grant: GrantSummary) => boolean | Promise<boolean>,
): Promise<GrantSummary[]> {
  return collect(helpers, userId, keep, ANY)
}

export function grantsOf(
  helpers: Pick<Grants, 'listUserGrants'>,
  userId: string,
  keep: (grant: GrantSummary) => boolean | Promise<boolean>,
): Promise<GrantSummary[]> {
  return collect(helpers, userId, keep, { ...ANY, grants: LISTED })
}

export interface SignIns {
  readonly since: string | null
  readonly adminSince: string | null
}

export function memberOf(db: D1Database, site: string, userId: string) {
  return db
    .prepare(
      `SELECT m.role, u.sign_ins_since AS since, u.admin_sign_ins_since AS adminSince
        FROM members AS m JOIN users AS u ON u.id = m.user_id
        WHERE m.site_id = ?1 AND m.user_id = ?2`,
    )
    .bind(site, userId)
    .first<{ role: string; since: string | null; adminSince: string | null }>()
}

export function sinceFor(admin: boolean, signIns: SignIns): string | null {
  const { since, adminSince } = signIns
  if (!admin || adminSince === null) return since
  return since === null || adminSince > since ? adminSince : since
}

export function markedAdmin(grant: { readonly metadata?: unknown }): boolean {
  const { metadata } = grant
  return (
    typeof metadata === 'object' && metadata !== null && Reflect.get(metadata, 'admin') === true
  )
}

export function adminGrant(
  grant: { readonly clientId?: unknown; readonly metadata?: unknown },
  admins: ReadonlySet<string>,
): boolean {
  const { clientId } = grant
  return markedAdmin(grant) || (typeof clientId === 'string' && admins.has(clientId))
}

export async function closedGrant(
  db: D1Database,
  kv: KVNamespace,
  grant: { readonly userId: string; readonly grantId: string },
  signIns: SignIns,
): Promise<boolean> {
  const held = await kv.get<{ clientId?: unknown; metadata?: unknown }>(
    `grant:${grant.userId}:${grant.grantId}`,
    'json',
  )
  if (held === null) return false
  const admin =
    !openSince(held.metadata, signIns.adminSince) &&
    (markedAdmin(held) || adminGrant(held, await registeredClients(db, kv, grant.userId)))
  return !openSince(held.metadata, sinceFor(admin, signIns))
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

const FRESH_ID = "'anm_' || upper(hex(randomblob(13)))"

const SETTLE_MS = 5 * 60 * 1000

const LEASE_MS = 5 * 60 * 1000

const WORK_MS = 4 * 60 * 1000

const SWEPT = 2

const OUTLIVED = new Error('The run outlived its hold on the grant cleanups')

const leased = (at: number) =>
  `EXISTS (SELECT 1 FROM _hollware_meta WHERE key = 'grant_cleanups' AND value = ?${String(at)})`

interface Cleanup {
  readonly id: string
  readonly site_id: string
  readonly user_id: string
  readonly everywhere: number | null
  readonly origins: string | null
  readonly closed_before: string | null
  readonly cursor: string | null
  readonly pass: number
}

type Held = { readonly clientId?: unknown; readonly metadata?: unknown }

function cleaning(cleanup: Cleanup, admins: ReadonlySet<string>): (grant: Held) => boolean {
  const { closed_before: closedBefore } = cleanup
  if (closedBefore === null) {
    return ({ metadata }) => cleanup.everywhere === 1 || siteOf(metadata) === cleanup.site_id
  }
  return (grant) => adminGrant(grant, admins) && !openSince(grant.metadata, closedBefore)
}

export async function stepGrantCleanups(
  db: D1Database,
  kv: KVNamespace,
  now: string,
  clock: () => string = () => now,
): Promise<void> {
  const lease = `${new Date(Date.parse(now) + LEASE_MS).toISOString()} ${crypto.randomUUID()}`
  const { meta } = await db
    .prepare(
      `INSERT INTO _hollware_meta (key, value) VALUES ('grant_cleanups', ?1)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE substr(value, 1, length(?2)) <= ?2`,
    )
    .bind(lease, now)
    .run()
  if (meta.changes === 0) return
  const until = Date.parse(now) + WORK_MS
  const held = () => {
    if (Date.parse(clock()) >= until) throw OUTLIVED
  }
  try {
    await step(db, kv, { now, clock, lease, held })
  } catch (error) {
    if (error !== OUTLIVED) throw error
  } finally {
    await db
      .prepare("DELETE FROM _hollware_meta WHERE key = 'grant_cleanups' AND value = ?1")
      .bind(lease)
      .run()
  }
}

async function step(
  db: D1Database,
  kv: KVNamespace,
  run: {
    readonly now: string
    readonly clock: () => string
    readonly lease: string
    readonly held: () => void
  },
): Promise<void> {
  const { now, clock, lease, held } = run
  let spent = 0
  const settled = new Date(Date.parse(now) - SETTLE_MS).toISOString()
  const { results: drains } = await db
    .prepare(
      `SELECT * FROM grant_drains WHERE pass <> ?3 OR cursor IS NOT NULL OR updated_at <= ?2
        ORDER BY created_at, name LIMIT ?1`,
    )
    .bind(CLEANUP_DRAINS, settled, SWEPT)
    .all<{
      id: string
      site_id: string
      name: string
      cursor: string | null
      pass: number
      created_at: string
    }>()
  for (const drain of drains) {
    if (spent + 3 > CLEANUP_OPERATIONS) return
    let { cursor, pass } = drain
    let done = false
    let back = false
    const legacy = pass !== 0 && pass !== SWEPT
    for (let room; !legacy && (room = CLEANUP_OPERATIONS - spent - 2) > 0;) {
      held()
      if (cursor === null && pass === 0) {
        await kv.delete(drain.name)
        spent++
        held()
      }
      const tokens: KVNamespaceListResult<unknown> = await kv.list({
        prefix: `token${drain.name.slice(5)}:`,
        limit: room,
        cursor,
      })
      for (const token of tokens.keys) {
        held()
        await kv.delete(token.name)
      }
      spent += 1 + tokens.keys.length
      if (!tokens.list_complete) {
        cursor = tokens.cursor
        continue
      }
      cursor = null
      if (pass === 0) {
        pass = SWEPT
        break
      }
      spent++
      held()
      back = (await kv.get(drain.name)) !== null
      done = !back
      break
    }
    held()
    const { meta } = await (
      done
        ? db
            .prepare(`DELETE FROM grant_drains WHERE id = ?1 AND ${leased(2)}`)
            .bind(drain.id, lease)
        : db
            .prepare(
              `INSERT INTO grant_drains (id, site_id, name, cursor, pass, created_at, updated_at)
                SELECT ${FRESH_ID}, ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${leased(7)}
                ON CONFLICT (name) DO UPDATE SET cursor = excluded.cursor, pass = excluded.pass,
                  updated_at = excluded.updated_at`,
            )
            .bind(
              drain.site_id,
              drain.name,
              legacy ? null : cursor,
              legacy ? SWEPT : back ? 0 : pass,
              drain.created_at,
              clock(),
              lease,
            )
    ).run()
    if (meta.changes === 0) return
  }
  if (drains.length === CLEANUP_DRAINS || spent + CLEANUP_PAGE + 1 > CLEANUP_OPERATIONS) return
  const cleanup = await db
    .prepare(
      `SELECT id, site_id, user_id, everywhere, NULL AS closed_before,NULL AS origins, cursor,
          pass, created_at FROM grant_cleanups
        UNION ALL
        SELECT id, site_id, user_id, NULL, closed_before,origins, cursor, pass, created_at
          FROM admin_sign_outs
        ORDER BY created_at, id LIMIT 1`,
    )
    .first<Cleanup>()
  if (cleanup === null) return
  if (cleanup.origins !== null) {
    if (spent) return
    held()
    const [origin, ...rest] = cleanup.origins.split(/\s+/)
    await rememberClients(db, kv, origin ?? '', held)
    held()
    await db
      .prepare(`UPDATE admin_sign_outs SET origins=?1 WHERE id=?2 AND origins=?3 AND ${leased(4)}`)
      .bind(rest.join(' ') || null, cleanup.id, cleanup.origins, lease)
      .run()
    return
  }
  const admins = cleanup.closed_before === null ? new Set<string>() : await adminClientIds(db)
  held()
  const listed = await kv.list({
    prefix: `grant:${cleanup.user_id}:`,
    limit: CLEANUP_PAGE,
    cursor: cleanup.cursor,
  })
  const cleans = cleaning(cleanup, admins)
  const found: string[] = []
  let unread = false
  for (const { name } of listed.keys) {
    held()
    const grant = await kv.get<Held>(name, 'json')
    if (grant === null) unread = true
    else if (cleans(grant)) found.push(name)
  }
  held()
  const jobs = cleanup.closed_before === null ? 'grant_cleanups' : 'admin_sign_outs'
  const cursor = unread ? cleanup.cursor : listed.list_complete ? null : listed.cursor
  const pass = !unread && listed.list_complete ? cleanup.pass + 1 : cleanup.pass
  await db.batch([
    db
      .prepare(
        `INSERT INTO grant_drains (id, site_id, name, pass, created_at, updated_at)
          SELECT ${FRESH_ID}, ?2, value, 0, ?4, ?4 FROM json_each(?3)
          WHERE EXISTS (SELECT 1 FROM ${jobs} WHERE id = ?1) AND ${leased(5)}
          ON CONFLICT (name) DO UPDATE SET cursor = NULL, pass = 0, updated_at = excluded.updated_at`,
      )
      .bind(cleanup.id, cleanup.site_id, JSON.stringify(found), now, lease),
    pass === 2
      ? db
          .prepare(
            `DELETE FROM ${jobs} WHERE ${leased(4)} AND EXISTS (SELECT 1 FROM ${jobs} WHERE id = ?1)
              AND (id = ?1 OR (user_id = ?2 AND ?3 = 1))`,
          )
          .bind(cleanup.id, cleanup.user_id, cleanup.everywhere, lease)
      : db
          .prepare(
            `UPDATE ${jobs} SET cursor = ?2, pass = ?3, updated_at = ?4
              WHERE id = ?1 AND ${leased(5)}`,
          )
          .bind(cleanup.id, cursor, pass, now, lease),
  ])
}
