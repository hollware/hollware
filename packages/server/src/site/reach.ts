import { compileSites, type ResolvedSite } from '@hollware/core'
import { UNREACHABLE } from '../db/errors.ts'
import { lostPage, reachesOf } from '../ops/route-owner.ts'
import type { RouteReach } from '../ports.ts'
import { withoutStaleIndexNow } from '../structure/compiling.ts'

const PUBLISHED = `SELECT slug_path AS path FROM entries
  WHERE site_id = ?1 AND collection = ?2 AND locale = ?3 AND status = 'published' AND deleted_at IS NULL`

export function under(
  site: string,
  { collection, locale, prefix }: RouteReach,
): { readonly sql: string; readonly values: readonly string[] } {
  if (prefix === '') {
    return { sql: `${PUBLISHED} ORDER BY slug_path`, values: [site, collection, locale] }
  }
  return {
    sql: `${PUBLISHED}
      AND (slug_path = ?4 OR (slug_path > ?4 || '/' AND slug_path < ?4 || '0')) ORDER BY slug_path`,
    values: [site, collection, locale, prefix],
  }
}

interface Held {
  readonly id: string
  readonly version: number
  readonly seq: number
}

interface Compiled {
  readonly version: number
  readonly definition: string | null
  site?: ResolvedSite | null
}

export function compiledOf(site: string, definition: string | null): ResolvedSite | null {
  if (definition === null) return null
  try {
    const raw = withoutStaleIndexNow(site, JSON.parse(definition), () => undefined)
    return compileSites({ [site]: raw }).sites.get(site) ?? null
  } catch {
    return null
  }
}

const heldOf = (sql: SqlStorage): Held | null =>
  sql
    .exec<{ id: string; version: number; seq: number }>(
      'SELECT id, version, activation_seq AS seq FROM sites',
    )
    .toArray()
    .at(0) ?? null

export class Reach {
  #compiled: Compiled | null = null

  #definition(sql: SqlStorage, { version }: Held): Compiled {
    if (this.#compiled?.version === version) return this.#compiled
    const { definition } = sql
      .exec<{ definition: string | null }>('SELECT definition FROM sites')
      .one()
    this.#compiled = { version, definition }
    return this.#compiled
  }

  #site(id: string, compiled: Compiled): ResolvedSite | null {
    if (compiled.site === undefined) compiled.site = compiledOf(id, compiled.definition)
    return compiled.site
  }

  kept<T>(storage: DurableObjectStorage, write: () => T): T {
    try {
      return storage.transactionSync(() => this.#judged(storage.sql, write))
    } catch (error) {
      this.#compiled = null
      throw error
    }
  }

  #judged<T>(sql: SqlStorage, write: () => T): T {
    const before = heldOf(sql)
    const was = before === null ? null : this.#definition(sql, before)
    const done = write()
    const after = heldOf(sql)
    if (before === null || was === null || after === null) return done
    if (after.version === before.version && after.seq === before.seq) return done
    const lost = this.#lost(sql, before, was, after)
    if (lost !== null) throw new Error(`${UNREACHABLE} ${encodeURI(lost)}`)
    return done
  }

  #lost(sql: SqlStorage, before: Held, was: Compiled, after: Held): string | null {
    const site = this.#site(after.id, this.#definition(sql, after))
    if (site === null) return null
    const old = this.#site(before.id, was)
    const changed = sql
      .exec<{ collection: string; locale: string; path: string; was: string | null }>(
        `SELECT e.collection AS collection, e.locale AS locale, e.slug_path AS path,
            (SELECT CASE WHEN json_extract(c.before, '$.publishedRev') IS NOT NULL
                THEN json_extract(c.before, '$.slugPath') END
              FROM production_changes AS c WHERE c.site_id = e.site_id AND c.subject = 'entry'
                AND c.subject_id = e.id AND c.seq > ?2 ORDER BY c.seq LIMIT 1) AS was
          FROM entries AS e WHERE e.site_id = ?1 AND e.status = 'published' AND e.deleted_at IS NULL
            AND e.id IN (SELECT entry_id FROM production_changes
              WHERE site_id = ?1 AND seq > ?2 AND subject = 'entry')`,
        after.id,
        before.seq,
      )
      .toArray()
    for (const { collection, locale, path, was: from } of changed) {
      const page = { collection, locale, slugPath: path }
      const lost = lostPage(from === path ? old : null, site, page)
      if (lost !== null) return lost.path
    }
    if (after.version === before.version || old === null) return null
    for (const reach of reachesOf(old, site)) {
      const { collection, locale } = reach
      const pages = under(after.id, reach)
      for (const { path } of sql.exec<{ path: string }>(pages.sql, ...pages.values)) {
        const lost = lostPage(old, site, { collection, locale, slugPath: path })
        if (lost !== null) return lost.path
      }
    }
    return null
  }
}
