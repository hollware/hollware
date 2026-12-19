import {
  compileSites,
  ConfigError,
  newId,
  type ResolvedSite,
  type SiteDefinitionInput,
} from '@hollware/core'
import type { D1Like } from '../db/d1.ts'
import { LISTED, listsOf } from '../db/lists.ts'
import { checkMoved } from '../site/moved.ts'
import { compiledAtVersion, withoutStaleIndexNow } from './compiling.ts'

export const POLL_MS = 1_000

interface Compiled {
  readonly version: number
  readonly site: ResolvedSite | null
}

interface VersionRow {
  readonly id: string
  readonly version: number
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
  refresh(db: D1Like, options?: { readonly force?: boolean }): Promise<void>
  readTag(db: D1Like, content: D1Like, site: string): Promise<string | undefined>
  readonly isCurrent: (db: D1Like, content: D1Like, site: string) => Promise<boolean>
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
  const compiled = new Map<string, Compiled>()
  let polledAt = Number.NEGATIVE_INFINITY
  let moved = options.seed === undefined
  let checked = false

  const refresh = async (db: D1Like, refreshOptions: { readonly force?: boolean } = {}) => {
    const now = options.now()
    if (refreshOptions.force !== true && now.getTime() - polledAt < pollMs) return
    if (!checked) {
      await checkMoved(db)
      checked = true
    }
    if (!moved && options.seed !== undefined) {
      await moveConfig(db, options.seed, now.toISOString())
      moved = true
    }
    const { results: versions } = await db
      .prepare('SELECT id, version FROM sites')
      .all<VersionRow>()
    const newer = (row: { readonly id: string; readonly version: number }) =>
      (compiled.get(row.id)?.version ?? -1) < row.version
    const stale = versions.filter(newer)
    const fetched: { id: string; version: number; definition: string | null }[] = []
    for (const ids of stale.length === 0 ? [] : listsOf(stale.map((row) => row.id))) {
      const { results } = await db
        .prepare(
          `SELECT id, version, CASE WHEN deleted_at IS NULL THEN definition END AS definition FROM sites WHERE id IN (${LISTED}(?1))`,
        )
        .bind(ids)
        .all<(typeof fetched)[number]>()
      fetched.push(...results)
    }
    for (const row of fetched) {
      if (!newer(row)) continue
      if (row.definition === null) {
        compiled.set(row.id, { version: row.version, site: null })
        continue
      }
      try {
        const definition = withoutStaleIndexNow(row.id, JSON.parse(row.definition), options.log)
        const site = compileSites({ [row.id]: definition }).sites.get(row.id)
        if (site !== undefined) {
          compiledAtVersion(site, row.version)
          compiled.set(row.id, { version: row.version, site })
        }
      } catch (error) {
        options.log({
          kind: 'site_definition_invalid',
          site: row.id,
          version: row.version,
          message: error instanceof ConfigError ? error.message : String(error),
        })
      }
    }
    sites.clear()
    keys.clear()
    for (const [key, { site }] of compiled) {
      if (site === null) continue
      sites.set(key, site)
      keys.add(key)
    }
    polledAt = now.getTime()
  }

  const listedVersion = (db: D1Like, site: string) =>
    db
      .prepare('SELECT version FROM sites WHERE id = ?1 AND deleted_at IS NULL')
      .bind(site)
      .first<number>('version')

  const heldOf = (content: D1Like, site: string) =>
    content
      .prepare('SELECT version, content_version AS content FROM sites WHERE id = ?1')
      .bind(site)
      .first<{ version: number; content: number }>()

  const behind = (site: string, listed: number | null, held: number | undefined) => {
    const current = compiled.get(site)
    return (
      listed === null ||
      current?.site == null ||
      current.version !== listed ||
      (held ?? 0) > current.version
    )
  }

  const readTag = async (
    db: D1Like,
    content: D1Like,
    site: string,
  ): Promise<string | undefined> => {
    const [listed, held] = await Promise.all([listedVersion(db, site), heldOf(content, site)])
    return behind(site, listed, held?.version) ? undefined : `${listed}.${held?.content ?? 0}`
  }

  const isCurrent = async (db: D1Like, content: D1Like, site: string): Promise<boolean> => {
    const [listed, held] = await Promise.all([listedVersion(db, site), heldOf(content, site)])
    return !behind(site, listed, held?.version)
  }

  return { sites, keys, refresh, readTag, isCurrent }
}
