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
import { compiledAtVersion, compiledFromCreation, withoutStaleIndexNow } from './compiling.ts'

export const POLL_MS = 1_000

interface Compiled {
  readonly version: number
  readonly createdAt: string
  readonly site: ResolvedSite | null
}

interface VersionRow {
  readonly id: string
  readonly version: number
  readonly createdAt: string
}

interface HeldRow {
  readonly version: number
  readonly content: number
  readonly createdAt: string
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
  let generation = 0
  let moved = options.seed === undefined
  let checked = false

  const same = (held: Pick<VersionRow, 'createdAt' | 'version'>, row: VersionRow) =>
    held.version === row.version && held.createdAt === row.createdAt

  const take = (row: VersionRow & { readonly definition: string | null }) => {
    const held = compiled.get(row.id)
    const kept = { version: row.version, createdAt: row.createdAt }
    if (row.definition === null) {
      compiled.set(row.id, { ...kept, site: null })
      return
    }
    try {
      const definition = withoutStaleIndexNow(row.id, JSON.parse(row.definition), options.log)
      const site = compileSites({ [row.id]: definition }).sites.get(row.id) ?? null
      if (site !== null) {
        compiledAtVersion(site, row.version)
        compiledFromCreation(site, row.createdAt)
      }
      compiled.set(row.id, { ...kept, site })
    } catch (error) {
      if (held?.site == null || held.createdAt !== row.createdAt) {
        compiled.set(row.id, { ...kept, version: -1, site: null })
      }
      options.log({
        kind: 'site_definition_invalid',
        site: row.id,
        version: row.version,
        message: error instanceof ConfigError ? error.message : String(error),
      })
    }
  }

  const refresh = async (db: D1Like, refreshOptions: { readonly force?: boolean } = {}) => {
    const now = options.now()
    if (!refreshOptions.force && now.getTime() - polledAt < pollMs) return
    if (!checked) {
      await checkMoved(db)
      checked = true
    }
    if (!moved && options.seed !== undefined) {
      await moveConfig(db, options.seed, now.toISOString())
      moved = true
    }
    type Fetched = VersionRow & { readonly definition: string | null }
    const fetched = new Map<string, Fetched>()
    for (let attempt = 0; attempt < 2; attempt++) {
      const start = generation
      const { results: versions } = await db
        .prepare('SELECT id, version, created_at AS createdAt FROM sites')
        .all<VersionRow>()
      if (start !== generation) continue
      const missing = new Set(compiled.keys())
      const stale: string[] = []
      for (const row of versions) {
        const held = compiled.get(row.id)
        if (held && same(held, row)) {
          missing.delete(row.id)
          continue
        }
        const read = fetched.get(row.id)
        if (!read || !same(read, row)) stale.push(row.id)
      }
      for (const id of stale) fetched.delete(id)
      for (const ids of stale.length ? listsOf(stale) : []) {
        const { results } = await db
          .prepare(
            `SELECT id, version, created_at AS createdAt, CASE WHEN deleted_at IS NULL THEN definition END AS definition FROM sites WHERE id IN (${LISTED}(?1))`,
          )
          .bind(ids)
          .all<Fetched>()
        for (const row of results) fetched.set(row.id, row)
      }
      if (start !== generation) continue
      for (const { id } of versions) {
        if (!missing.has(id) && compiled.has(id)) continue
        const row = fetched.get(id)
        if (row) {
          missing.delete(id)
          take(row)
        }
      }
      for (const id of missing) compiled.delete(id)
      generation++
      sites.clear()
      keys.clear()
      for (const [key, { site }] of compiled) {
        if (site === null) continue
        sites.set(key, site)
        keys.add(key)
      }
      polledAt = Math.max(polledAt, now.getTime())
      return
    }
  }

  const listedVersion = (db: D1Like, site: string) =>
    db
      .prepare(
        'SELECT id, version, created_at AS createdAt FROM sites WHERE id = ?1 AND deleted_at IS NULL',
      )
      .bind(site)
      .first<VersionRow>()

  const heldOf = (content: D1Like, site: string) =>
    content
      .prepare(
        'SELECT version, content_version AS content, created_at AS createdAt FROM sites WHERE id = ?1',
      )
      .bind(site)
      .first<HeldRow>()

  const behind = (site: string, listed: VersionRow | null, held: HeldRow | null) => {
    const current = compiled.get(site)
    return (
      listed === null ||
      current?.site == null ||
      !same(current, listed) ||
      (held !== null && held.createdAt !== listed.createdAt) ||
      (held?.version ?? 0) > current.version
    )
  }

  const readTag = async (
    db: D1Like,
    content: D1Like,
    site: string,
  ): Promise<string | undefined> => {
    const [listed, held] = await Promise.all([listedVersion(db, site), heldOf(content, site)])
    return behind(site, listed, held)
      ? undefined
      : `${listed?.version}.${held?.content ?? 0}.${listed?.createdAt}`
  }

  const isCurrent = async (db: D1Like, content: D1Like, site: string): Promise<boolean> => {
    const [listed, held] = await Promise.all([listedVersion(db, site), heldOf(content, site)])
    return !behind(site, listed, held)
  }

  return { sites, keys, refresh, readTag, isCurrent }
}
