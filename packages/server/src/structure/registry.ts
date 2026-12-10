import {
  compileSites,
  ConfigError,
  INDEXNOW_KEY,
  newId,
  type ResolvedSite,
  type SiteDefinitionInput,
} from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import type { Placement } from '../site/content.ts'

export const POLL_MS = 1_000

interface Compiled {
  readonly version: number
  readonly site: ResolvedSite
}

interface VersionRow {
  readonly id: string
  readonly version: number
  readonly served: number
  readonly store: Placement
}

interface TagRow {
  readonly version: number
  readonly content_version: number
}

export interface SiteRegistryOptions {
  readonly seed?: Readonly<Record<string, SiteDefinitionInput>>
  readonly now: () => Date
  readonly log: (entry: object) => void
  readonly pollMs?: number
}

export interface SiteRegistry {
  readonly sites: ReadonlyMap<string, ResolvedSite>
  readonly keys: ReadonlySet<string>
  readonly placement: (site: string) => Placement
  refresh(db: D1Like, options?: { readonly force?: boolean }): Promise<void>
  readTag(db: D1Like, content: D1Like, site: string): Promise<string | undefined>
}

async function moveConfig(
  db: D1Like,
  seed: Readonly<Record<string, SiteDefinitionInput>>,
  now: string,
): Promise<void> {
  const statements = Object.entries(seed).flatMap(([key, definition]) => {
    const json = JSON.stringify(definition)
    return [
      db
        .prepare(
          `INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, ?2, 1, ?3, ?3)
           ON CONFLICT (id) DO UPDATE SET definition = excluded.definition, version = 1, updated_at = excluded.updated_at
           WHERE sites.definition IS NULL`,
        )
        .bind(key, json, now),
      db
        .prepare(
          `INSERT OR IGNORE INTO site_changes (id, site_id, version, actor_user_id, actor_meta, before, after, created_at, updated_at)
           SELECT ?1, ?2, 1, NULL, NULL, NULL, definition, ?3, ?3 FROM sites WHERE id = ?2 AND version = 1`,
        )
        .bind(newId('sit'), key, now),
    ]
  })
  if (statements.length > 0) await db.batch(statements)
}

export function createSiteRegistry(options: SiteRegistryOptions): SiteRegistry {
  const pollMs = options.pollMs ?? POLL_MS
  const sites = new Map<string, ResolvedSite>()
  const keys = new Set<string>()
  let placements = new Map<string, Placement>()
  let compiled = new Map<string, Compiled>()
  let polledAt = Number.NEGATIVE_INFINITY
  let moved = options.seed === undefined

  const refresh = async (db: D1Like, refreshOptions: { readonly force?: boolean } = {}) => {
    const now = options.now()
    if (refreshOptions.force !== true && now.getTime() - polledAt < pollMs) return
    if (!moved && options.seed !== undefined) {
      await moveConfig(db, options.seed, now.toISOString())
      moved = true
    }
    const { results: versions } = await db
      .prepare(
        'SELECT id, version, (definition IS NOT NULL AND deleted_at IS NULL) AS served, store FROM sites',
      )
      .all<VersionRow>()
    const stale = versions.filter(
      (row) => row.served === 1 && compiled.get(row.id)?.version !== row.version,
    )
    const fetched =
      stale.length === 0
        ? []
        : (
            await db
              .prepare(
                `SELECT id, version, definition FROM sites WHERE id IN (${stale.map((_, index) => `?${index + 1}`).join(', ')})`,
              )
              .bind(...stale.map((row) => row.id))
              .all<{ id: string; version: number; definition: string | null }>()
          ).results
    const next = new Map<string, Compiled>()
    for (const row of versions) {
      const current = compiled.get(row.id)
      if (row.served === 1 && current !== undefined && current.version >= row.version) {
        next.set(row.id, current)
      }
    }
    for (const row of fetched) {
      if (row.definition === null || (next.get(row.id)?.version ?? -1) >= row.version) continue
      try {
        const definition = withoutStaleIndexNow(row.id, JSON.parse(row.definition), options.log)
        const site = compileSites({ [row.id]: definition }).sites.get(row.id)
        if (site !== undefined) next.set(row.id, { version: row.version, site })
      } catch (error) {
        options.log({
          kind: 'site_definition_invalid',
          site: row.id,
          version: row.version,
          message: error instanceof ConfigError ? error.message : String(error),
        })
        const previous = compiled.get(row.id)
        if (previous !== undefined) next.set(row.id, previous)
      }
    }
    compiled = next
    placements = new Map(versions.map((row) => [row.id, row.store]))
    sites.clear()
    keys.clear()
    for (const [key, value] of next) {
      sites.set(key, value.site)
      keys.add(key)
    }
    polledAt = now.getTime()
  }

  const readTag = async (
    db: D1Like,
    content: D1Like,
    site: string,
  ): Promise<string | undefined> => {
    const [row, held] = await Promise.all([
      db
        .prepare('SELECT version, content_version FROM sites WHERE id = ?1 AND deleted_at IS NULL')
        .bind(site)
        .first<TagRow>(),
      content === db
        ? Promise.resolve(null)
        : content
            .prepare('SELECT content_version FROM sites WHERE id = ?1')
            .bind(site)
            .first<number>('content_version'),
    ])
    if (row === null || compiled.get(site)?.version !== row.version) return undefined
    return `${row.version}.${held ?? row.content_version}`
  }

  const placement = (site: string): Placement => placements.get(site) ?? 'd1'

  return { sites, keys, placement, refresh, readTag }
}

export function withoutStaleIndexNow(
  site: string,
  definition: unknown,
  log: (entry: object) => void,
): unknown {
  if (typeof definition !== 'object' || definition === null) return definition
  const events: unknown = Reflect.get(definition, 'events')
  if (typeof events !== 'object' || events === null) return definition
  const indexNow: unknown = Reflect.get(events, 'indexNow')
  if (typeof indexNow !== 'object' || indexNow === null) return definition
  const key: unknown = Reflect.get(indexNow, 'key')
  if (typeof key === 'string' && INDEXNOW_KEY.test(key)) return definition
  log({ kind: 'indexnow_off', site, reason: 'the definition names a secret, not the key itself' })
  return { ...definition, events: { ...events, indexNow: null } }
}
