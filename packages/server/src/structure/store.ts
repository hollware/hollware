import { isGuardFailure, unreachableRefusal } from '../db/errors.ts'
import { FORMER_PERSON, newId } from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import type { StructureActor, StructureStore } from '../ports.ts'
import { Transient } from '../ports.ts'

function metaOf(actor: StructureActor): string | null {
  return actor.meta === null ? null : JSON.stringify(actor.meta)
}

function appendChange(
  db: D1Like,
  site: string,
  actor: StructureActor,
  now: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO site_changes (id, site_id, version, actor_user_id, actor_meta, before, after, created_at, updated_at)
       SELECT ?1, id, version, ?2, ?3, NULL, definition, ?4, ?4 FROM sites WHERE id = ?5 AND updated_at = ?4`,
    )
    .bind(newId('sit'), actor.userId, metaOf(actor), now, site)
}

function guardsOf(
  db: D1Like,
  site: string,
  depths: readonly { readonly collection: string; readonly maxDepth: number }[],
): D1PreparedStatement[] {
  return depths.map(({ collection, maxDepth }) =>
    db
      .prepare(
        "SELECT json('hollware: an entry is deeper than its collection allows') FROM sites WHERE id = ?1 AND EXISTS (SELECT 1 FROM entries WHERE site_id = ?1 AND collection = ?2 AND length(slug_path) - length(replace(slug_path, '/', '')) + 1 > ?3)",
      )
      .bind(site, collection, maxDepth),
  )
}

export interface Committed {
  readonly createdAt: string
  readonly version: number
  readonly definition: string | null
  readonly deletedAt: string | null
}

export interface Change {
  readonly id: string
  readonly at: string
  readonly before: string | null
  readonly after: string | null
}

function recordChange(
  db: D1Like,
  site: string,
  actor: StructureActor | null,
  version: number,
  change: Change,
  createdAt: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO site_changes (id, site_id, version, actor_user_id, actor_meta, before, after, created_at, updated_at)
       SELECT ?1, ?2, ?3, (SELECT id FROM users WHERE id IN (?4, ?8) ORDER BY id = ?4 DESC LIMIT 1),
         CASE WHEN EXISTS (SELECT 1 FROM users WHERE id = ?4) THEN ?5 END, ?6, ?7, ?9, ?9
       WHERE EXISTS (SELECT 1 FROM sites WHERE id=?2 AND created_at=?10) AND NOT EXISTS (SELECT 1 FROM site_changes WHERE id = ?1 OR (site_id = ?2 AND version = ?3))`,
    )
    .bind(
      change.id,
      site,
      version,
      actor?.userId ?? null,
      actor === null ? null : metaOf(actor),
      change.before,
      change.after,
      FORMER_PERSON,
      change.at,
      createdAt,
    )
}

async function heldChange(
  db: D1Like,
  site: string,
  version: number,
  change: Change,
): Promise<void> {
  const { results } = await db
    .prepare(
      'SELECT id, version, before, after FROM site_changes WHERE site_id = ?1 AND (id = ?2 OR version = ?3)',
    )
    .bind(site, change.id, version)
    .all<{ id: string; version: number; before: string | null; after: string | null }>()
  const same = results.filter(
    (row) =>
      row.id === change.id &&
      row.version === version &&
      row.before === change.before &&
      row.after === change.after,
  )
  if (same.length === 1 && results.length === 1) return
  throw new Error(
    `The history of ${site} holds another change at version ${version}, so the change ${change.id} is not recorded`,
  )
}

async function fencePurge(db: D1Like, site: string, at: string): Promise<void> {
  await db.prepare('UPDATE sites SET retention_fenced_at = ?2 WHERE id = ?1').bind(site, at).run()
}

function auditOf(definition: string | null): string {
  const parsed: unknown = definition === null ? null : JSON.parse(definition)
  return JSON.stringify(Reflect.get(Object(parsed), 'audit') ?? null)
}

export async function mirror(
  db: D1Like,
  site: string,
  actor: StructureActor | null,
  at: string,
  committed: Committed,
  change: Change,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        'UPDATE sites SET definition = ?2, version = ?3, deleted_at = ?4, updated_at = ?5 WHERE id = ?1 AND version < ?3 AND created_at=?6',
      )
      .bind(
        site,
        committed.definition,
        committed.version,
        committed.deletedAt,
        at,
        committed.createdAt,
      ),
    recordChange(db, site, actor, committed.version, change, committed.createdAt),
  ])
  await heldChange(db, site, committed.version, change)
}

export async function matchingSite(
  db: D1Like,
  content: D1Like,
  site: string,
  expected?: string,
  options: { readonly trashed?: 'allowed' } = {},
) {
  const [listed, held] = await Promise.all(
    [db, content].map((store) =>
      store
        .prepare('SELECT created_at,deleted_at FROM sites WHERE id = ?1')
        .bind(site)
        .first<{ created_at: string; deleted_at: string | null }>(),
    ),
  )
  if (
    !listed ||
    !held ||
    listed.created_at !== held.created_at ||
    (expected !== undefined &&
      (listed.created_at !== expected ||
        (options.trashed !== 'allowed' &&
          (listed.deleted_at !== null || held.deleted_at !== null))))
  )
    throw new Transient(
      'unavailable',
      'The site and its content do not match.',
      'Restore the matching site and content together.',
    )
  return listed.created_at
}

export function createStructureStore(
  db: D1Like,
  now: () => Date,
  contentOf: (site: string) => D1Like,
): StructureStore {
  return {
    async read(site) {
      const row = await contentOf(site)
        .prepare('SELECT version, definition, deleted_at FROM sites WHERE id = ?1')
        .bind(site)
        .first<{ version: number; definition: string | null; deleted_at: string | null }>()
      if (row === null || row.definition === null) return null
      return {
        version: row.version,
        definition: JSON.parse(row.definition) as unknown,
        deletedAt: row.deleted_at,
      }
    },

    async write({ site, expected, definition, actor, event, depths = [], layouts = [], seq, job }) {
      const content = contentOf(site)
      const at = now().toISOString()
      const change = newId('sit')
      const after = JSON.stringify(definition)
      const held = await content
        .prepare('SELECT definition,created_at FROM sites WHERE id = ?1')
        .bind(site)
        .first<{ definition: string | null; created_at: string }>()
      if (!held) throw new Error('Missing site')
      const before = held.definition
      if (auditOf(before) !== auditOf(after)) await fencePurge(db, site, at)
      const deeper = [
        ...guardsOf(content, site, depths),
        ...(layouts.length === 0
          ? []
          : (await import('./layout-guards.ts')).layoutGuards(content, site, layouts)),
      ]
      let written
      try {
        written = await content.batch([
          ...deeper,
          content
            .prepare(
              'UPDATE sites SET definition = ?1, version = version + 1, updated_at = ?2 WHERE id = ?3 AND version = ?4 AND deleted_at IS NULL AND (?5 IS NULL OR activation_seq = ?5)',
            )
            .bind(after, at, site, expected, seq ?? null),
          ...(event === undefined
            ? []
            : [
                content
                  .prepare(
                    `INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at)
                   SELECT ?1, ?2, 'site.changed', NULL, ?3, NULL, ?4, ?4
                   WHERE changes() = 1`,
                  )
                  .bind(event.id, site, event.payload, at),
              ]),
          ...(job === undefined || event === undefined
            ? []
            : (await import('../versions/copy.ts')).startCopy(content, {
                site,
                at,
                event: event.id,
                job,
                owed: { version: expected + 1, change, before: before ?? null, after },
              })),
        ])
      } catch (error) {
        if (deeper.length > 0 && isGuardFailure(error)) return 'guarded'
        if (unreachableRefusal(error) !== null) return 'guarded'
        throw error
      }
      const moved = written[deeper.length]
      if ((moved?.meta.changes ?? 0) !== 1) return 'conflict'
      const committed = {
        createdAt: held.created_at,
        version: expected + 1,
        definition: after,
        deletedAt: null,
      }
      const made = { id: change, at, before: before ?? null, after }
      if (job === undefined) {
        await mirror(db, site, actor, at, committed, made)
        return 'written'
      }
      await mirror(db, site, actor, at, committed, made).then(
        () =>
          content
            .prepare('UPDATE jobs SET mirror_next_at = NULL WHERE id = ?1 AND mirror_change = ?2')
            .bind(job.id, change)
            .run(),
        () => null,
      )
      return 'written'
    },

    async create({ site, definition, actor }) {
      const at = now().toISOString()
      const [made] = await db.batch([
        db
          .prepare(
            'INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, ?2, 1, ?3, ?3) ON CONFLICT (id) DO NOTHING',
          )
          .bind(site, JSON.stringify(definition), at),
        db
          .prepare(
            `INSERT INTO members (id, site_id, user_id, role, created_at, updated_at)
             SELECT ?1, ?2, ?3, 'owner', ?4, ?4 WHERE EXISTS (SELECT 1 FROM sites WHERE id = ?2 AND created_at = ?4 AND version = 1)
             ON CONFLICT (site_id, user_id) DO NOTHING`,
          )
          .bind(newId('mbr'), site, actor.userId, at),
        appendChange(db, site, actor, at),
      ])
      return (made?.meta.changes ?? 0) === 1 ? 'created' : 'taken'
    },

    async mirror(site, actor, written) {
      const createdAt = await contentOf(site)
        .prepare('SELECT created_at FROM sites WHERE id = ?1')
        .bind(site)
        .first<string>('created_at')
      if (createdAt === null) throw new Error('Missing site')
      const at = now().toISOString()
      await mirror(
        db,
        site,
        actor,
        at,
        { createdAt, version: written.version, definition: written.definition, deletedAt: null },
        { id: newId('sit'), at, before: written.before, after: written.definition },
      )
    },

    async trash(site, actor) {
      const content = contentOf(site)
      const created = await matchingSite(db, content, site)
      const at = now().toISOString()
      await fencePurge(db, site, at)
      const moved = await content
        .prepare(
          'UPDATE sites SET deleted_at = ?1, version = version + 1, updated_at = ?1 WHERE id = ?2 AND created_at=?3 AND deleted_at IS NULL AND definition IS NOT NULL RETURNING version, definition,created_at',
        )
        .bind(at, site, created)
        .first<{ version: number; definition: string | null; created_at: string }>()
      if (moved === null) return false
      await mirror(
        db,
        site,
        actor,
        at,
        {
          createdAt: moved.created_at,
          version: moved.version,
          definition: moved.definition,
          deletedAt: at,
        },
        { id: newId('sit'), at, before: moved.definition, after: null },
      )
      return true
    },

    async restore(site, actor) {
      const content = contentOf(site)
      const created = await matchingSite(db, content, site)
      const at = now().toISOString()
      const moved = await content
        .prepare(
          'UPDATE sites SET deleted_at = NULL, version = version + 1, updated_at = ?1 WHERE id = ?2 AND created_at=?3 AND deleted_at IS NOT NULL RETURNING version, definition,created_at',
        )
        .bind(at, site, created)
        .first<{ version: number; definition: string | null; created_at: string }>()
      if (moved === null) return false
      await mirror(
        db,
        site,
        actor,
        at,
        {
          createdAt: moved.created_at,
          version: moved.version,
          definition: moved.definition,
          deletedAt: null,
        },
        { id: newId('sit'), at, before: null, after: moved.definition },
      )
      return true
    },

    async roleOf(site, userId) {
      const role = await db
        .prepare('SELECT role FROM members WHERE site_id = ?1 AND user_id = ?2')
        .bind(site, userId)
        .first<string>('role')
      return role === 'owner' || role === 'editor' || role === 'author' ? role : null
    },

    async agentMembers(site) {
      const { results } = await db
        .prepare(
          `SELECT m.user_id AS id FROM members AS m JOIN users AS u ON u.id = m.user_id
            WHERE m.site_id = ?1 AND u.kind = 'agent'`,
        )
        .bind(site)
        .all<{ id: string }>()
      return new Set(results.map((row) => row.id))
    },

    async counts(site) {
      const content = contentOf(site)
      await matchingSite(db, content, site)
      const [collections, locales] = await content.batch<{ key: string; n: number }>([
        content
          .prepare(
            'SELECT collection AS key, count(*) AS n FROM entries WHERE site_id = ?1 GROUP BY collection',
          )
          .bind(site),
        content
          .prepare(
            'SELECT locale AS key, count(*) AS n FROM entries WHERE site_id = ?1 GROUP BY locale',
          )
          .bind(site),
      ])
      const mapOf = (rows: readonly { key: string; n: number }[] | undefined) =>
        new Map((rows ?? []).map((row) => [row.key, row.n]))
      return { byCollection: mapOf(collections?.results), byLocale: mapOf(locales?.results) }
    },

    async publishedUnder(site, reach) {
      const { under } = await import('../site/reach.ts')
      const { sql, values } = under(site, reach)
      const { results } = await contentOf(site)
        .prepare(sql)
        .bind(...values)
        .all<{ path: string }>()
      return results.map((row) => row.path)
    },

    async frontmatters(site, collection, limit) {
      const { results } = await contentOf(site)
        .prepare(
          `SELECT e.slug AS slug, r.frontmatter AS frontmatter FROM entries e
           JOIN revisions r ON r.id = e.head_rev AND r.site_id = e.site_id
           WHERE e.site_id = ?1 AND e.collection = ?2 ORDER BY e.slug LIMIT ?3`,
        )
        .bind(site, collection, limit)
        .all<{ slug: string; frontmatter: string }>()
      return results.map((row) => ({
        slug: row.slug,
        frontmatter: JSON.parse(row.frontmatter) as unknown,
      }))
    },
  }
}

export function createSecretStore(db: D1Like, now: () => Date) {
  return {
    async read(site: string, name: string): Promise<string | null> {
      return db
        .prepare('SELECT sealed FROM site_secrets WHERE site_id = ?1 AND name = ?2')
        .bind(site, name)
        .first<string>('sealed')
    },
    async write(site: string, name: string, sealed: string): Promise<void> {
      const at = now().toISOString()
      await db
        .prepare(
          `INSERT INTO site_secrets (id, site_id, name, sealed, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
           ON CONFLICT (site_id, name) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at`,
        )
        .bind(newId('sec'), site, name, sealed, at)
        .run()
    },
  }
}
