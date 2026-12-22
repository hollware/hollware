import { newId } from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import { siteEventFor } from '../ops/event.ts'
import { mirror } from './store.ts'

export const DEFINITION_STALE_MS = 60_000

export const BEHIND = `SELECT version, definition, deleted_at, created_at FROM sites
  WHERE id = ?1 AND version > ?2 AND updated_at <= ?3
    AND NOT EXISTS (SELECT 1 FROM jobs WHERE site_id = ?1
      AND (state = 'running' OR mirror_next_at IS NOT NULL))`

export async function holdsSite(
  db: D1Like,
  content: D1Like,
  site: string,
  version: number,
  createdAt?: string,
): Promise<boolean> {
  const [current, held] = await Promise.all([
    createdAt === undefined ? null : listedSite(db, site),
    content
      .prepare('SELECT version,created_at FROM sites WHERE id = ?1')
      .bind(site)
      .first<{ version: number; created_at: string }>(),
  ])
  if (
    createdAt !== undefined &&
    (!current?.served || current.created_at !== createdAt || current.version !== version)
  )
    return false
  return (
    held === null ||
    (held.version <= version && (createdAt === undefined || held.created_at === createdAt))
  )
}

export async function listedSite(d1: D1Like, site: string) {
  return d1
    .prepare(
      'SELECT version, created_at, (definition IS NOT NULL AND deleted_at IS NULL) AS served FROM sites WHERE id = ?1',
    )
    .bind(site)
    .first<{ version: number; created_at: string; served: number }>()
}

interface Held {
  readonly created_at: string
  readonly version: number
  readonly definition: string | null
  readonly deleted_at: string | null
}

export async function repairDefinition(
  d1: D1Like,
  content: D1Like,
  site: string,
  now: Date,
): Promise<boolean> {
  const listedNow = async () =>
    d1
      .prepare('SELECT version, definition, deleted_at, created_at FROM sites WHERE id = ?1')
      .bind(site)
      .first<Held>()
  const listed = await listedNow()
  if (listed === null) return false
  const live = await content
    .prepare(BEHIND)
    .bind(site, listed.version, new Date(now.getTime() - DEFINITION_STALE_MS).toISOString())
    .first<Held>()
  if (live === null || live.created_at !== listed.created_at) return false
  const at = now.toISOString()
  const event = siteEventFor({
    site,
    at,
    definitions: [listed, live].map(({ definition }) => JSON.parse(definition ?? '{}')),
  })
  await content
    .prepare(
      `INSERT INTO outbox (id, site_id, kind, entry_id, payload, sent_at, created_at, updated_at)
       VALUES (?1, ?2, 'site.changed', NULL, ?3, NULL, ?4, ?4)`,
    )
    .bind(event.id, site, event.payload, at)
    .run()
  try {
    await mirror(
      d1,
      site,
      null,
      at,
      {
        createdAt: live.created_at,
        version: live.version,
        definition: live.definition,
        deletedAt: live.deleted_at,
      },
      {
        id: newId('sit'),
        at,
        before: listed.deleted_at === null ? listed.definition : null,
        after: live.deleted_at === null ? live.definition : null,
      },
    )
  } catch (error) {
    const written = await listedNow().then(
      (row) => row === null || row.version >= live.version,
      () => true,
    )
    if (!written)
      await content
        .prepare('DELETE FROM outbox WHERE id = ?1 AND site_id = ?2')
        .bind(event.id, site)
        .run()
    throw error
  }
  return true
}
