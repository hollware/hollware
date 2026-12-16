import { isGuardFailure } from '../db/errors.ts'
import { FORMER_PERSON, newId } from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import { SCOPES, scopeChunks, scopeMatch } from '../db/layout-scopes.ts'
import type { LayoutScope, StructureActor, StructureStore } from '../ports.ts'

function metaOf(actor: StructureActor): string | null {
  return actor.meta === null ? null : JSON.stringify(actor.meta)
}

function appendChange(
  db: D1Like,
  site: string,
  actor: StructureActor,
  now: string,
  before: string | null,
  after: 'definition' | 'null',
  id: string = newId('sit'),
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO site_changes (id, site_id, version, actor_user_id, actor_meta, before, after, created_at, updated_at)
       SELECT ?1, id, version, ?2, ?3, ?4, ${after === 'definition' ? 'definition' : 'NULL'}, ?5, ?5 FROM sites WHERE id = ?6 AND updated_at = ?5`,
    )
    .bind(id, actor.userId, metaOf(actor), before, now, site)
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

function layoutGuards(
  db: D1Like,
  site: string,
  scopes: readonly LayoutScope[],
): D1PreparedStatement[] {
  const match = scopeMatch('r.frontmatter', 'e.collection', false).replace(SCOPES, '?2')
  return scopeChunks(scopes).map((chunk) =>
    db
      .prepare(
        `SELECT json('hollware: a published entry names a recipe its collection cannot lay out') FROM sites WHERE id = ?1 AND EXISTS (
          SELECT 1 FROM entries AS e JOIN revisions AS r ON r.id = e.published_rev AND r.site_id = e.site_id
          WHERE e.site_id = ?1 AND e.status = 'published' AND e.deleted_at IS NULL AND ${match})`,
      )
      .bind(site, chunk),
  )
}

function recordChange(
  db: D1Like,
  site: string,
  actor: StructureActor | null,
  before: string | null,
  origin: Origin,
  id: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO site_changes (id, site_id, version, actor_user_id, actor_meta, before, after, created_at, updated_at)
       SELECT ?1, ?2, ?3, (SELECT id FROM users WHERE id IN (?4, ?8) ORDER BY id = ?4 DESC LIMIT 1),
         CASE WHEN EXISTS (SELECT 1 FROM users WHERE id = ?4) THEN ?5 END, ?6, ?7, ?9, ?9
       WHERE NOT EXISTS (SELECT 1 FROM site_changes WHERE id = ?1 OR (site_id = ?2 AND version = ?3))`,
    )
    .bind(
      id,
      site,
      origin.version,
      actor?.userId ?? null,
      actor === null ? null : metaOf(actor),
      before,
      origin.after,
      FORMER_PERSON,
      origin.at,
    )
}

type Origin = { readonly version: number; readonly at: string; readonly after: string | null }

async function heldChange(
  db: D1Like,
  site: string,
  before: string | null,
  origin: Origin,
  id: string,
): Promise<void> {
  const { results } = await db
    .prepare(
      'SELECT id, version, before, after FROM site_changes WHERE site_id = ?1 AND (id = ?2 OR version = ?3)',
    )
    .bind(site, id, origin.version)
    .all<{ id: string; version: number; before: string | null; after: string | null }>()
  const same = results.filter(
    (row) =>
      row.id === id &&
      row.version === origin.version &&
      row.before === before &&
      row.after === origin.after,
  )
  if (same.length === 1 && results.length === 1) return
  throw new Error(
    `The history of ${site} holds another change at version ${origin.version}, so the change ${id} is not recorded`,
  )
}

export async function mirror(
  db: D1Like,
  content: D1Like,
  site: string,
  actor: StructureActor | null,
  at: string,
  before: string | null,
  after: 'definition' | 'null',
  change: string = newId('sit'),
  origin?: Origin,
): Promise<void> {
  const held = await content
    .prepare('SELECT definition, version, deleted_at FROM sites WHERE id = ?1')
    .bind(site)
    .first<{ definition: string | null; version: number; deleted_at: string | null }>()
  if (held === null) throw new Error(`The store of ${site} holds no site`)
  const history =
    origin === undefined
      ? actor === null
        ? []
        : [appendChange(db, site, actor, at, before, after, change)]
      : [recordChange(db, site, actor, before, origin, change)]
  await db.batch([
    db
      .prepare(
        'UPDATE sites SET definition = ?2, version = ?3, deleted_at = ?4, updated_at = ?5 WHERE id = ?1 AND version < ?3',
      )
      .bind(site, held.definition, held.version, held.deleted_at, at),
    ...history,
  ])
  if (origin !== undefined) await heldChange(db, site, before, origin, change)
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

    async write({ site, expected, definition, actor, event, depths = [], layouts = [], job }) {
      const content = contentOf(site)
      const at = now().toISOString()
      const change = newId('sit')
      const before = await content
        .prepare('SELECT definition FROM sites WHERE id = ?1')
        .bind(site)
        .first<string | null>('definition')
      const deeper = [...guardsOf(content, site, depths), ...layoutGuards(content, site, layouts)]
      let written
      try {
        written = await content.batch([
          ...deeper,
          content
            .prepare(
              'UPDATE sites SET definition = ?1, version = version + 1, updated_at = ?2 WHERE id = ?3 AND version = ?4 AND deleted_at IS NULL',
            )
            .bind(JSON.stringify(definition), at, site, expected),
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
          ...(job === undefined
            ? []
            : (await import('../versions/copy.ts')).startCopy(content, {
                site,
                at,
                version: expected + 1,
                job,
              })),
        ])
      } catch (error) {
        if (deeper.length > 0 && isGuardFailure(error)) return 'guarded'
        throw error
      }
      const moved = written[deeper.length]
      if ((moved?.meta.changes ?? 0) !== 1) return 'conflict'
      await mirror(db, content, site, actor, at, before ?? null, 'definition', change)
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
        appendChange(db, site, actor, at, null, 'definition'),
      ])
      return (made?.meta.changes ?? 0) === 1 ? 'created' : 'taken'
    },

    async mirror(site, actor, before) {
      await mirror(db, contentOf(site), site, actor, now().toISOString(), before, 'definition')
    },

    async trash(site, actor) {
      const content = contentOf(site)
      const at = now().toISOString()
      const before = await content
        .prepare('SELECT definition FROM sites WHERE id = ?1')
        .bind(site)
        .first<string | null>('definition')
      const moved = await content
        .prepare(
          'UPDATE sites SET deleted_at = ?1, version = version + 1, updated_at = ?1 WHERE id = ?2 AND deleted_at IS NULL AND definition IS NOT NULL',
        )
        .bind(at, site)
        .run()
      if (moved.meta.changes !== 1) return false
      await mirror(db, content, site, actor, at, before ?? null, 'null')
      return true
    },

    async restore(site, actor) {
      const content = contentOf(site)
      const at = now().toISOString()
      const moved = await content
        .prepare(
          'UPDATE sites SET deleted_at = NULL, version = version + 1, updated_at = ?1 WHERE id = ?2 AND deleted_at IS NOT NULL',
        )
        .bind(at, site)
        .run()
      if (moved.meta.changes !== 1) return false
      await mirror(db, content, site, actor, at, null, 'definition')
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
