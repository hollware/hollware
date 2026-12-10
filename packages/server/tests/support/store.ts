import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'

import { createD1Store } from '../../src/db/index.ts'
import { withPeople } from '../../src/db/store.ts'
import type { Clock, ContentStore } from '../../src/ports.ts'
import type { D1Like } from '../../src/db/index.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { remoteSiteStore } from '../../src/site/remote.ts'
import { d1Over, executeIn, isSiteStatement } from '../../src/site/sql.ts'
import { siteOnly, tablesNamedIn } from './site-only.ts'
import { SITE_TABLES } from '../../src/site/tables.ts'

interface SiteRow {
  readonly id: string
  readonly definition: string | null
  readonly version: number
  readonly deleted_at: string | null
  readonly created_at: string
  readonly updated_at: string
}

export async function storeOf(db: D1Database, site: string, clock: Clock): Promise<ContentStore> {
  if (env.STORE_BACKEND !== 'site') return createD1Store(siteOnly(db), { clock, people: db })
  const row = await db
    .prepare(
      'SELECT id, definition, version, deleted_at, created_at, updated_at FROM sites WHERE id = ?1',
    )
    .bind(site)
    .first<SiteRow>()
  if (row === null) throw new Error(`There is no site ${site} to give a store`)
  await env.SITES.get(env.SITES.idFromName(site)).putSite({
    id: row.id,
    definition: row.definition,
    version: row.version,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })
  return withPeople(remoteSiteStore(env.SITES, clock), db)
}

export function siteSql(site: string): D1Like {
  const stub = env.SITES.get(env.SITES.idFromName(site))
  return d1Over((statements) =>
    runInDurableObject(stub, (_: SiteStore, state) => executeIn(state.storage, statements)),
  )
}

export function routed(db: D1Database, site: string): D1Database {
  if (env.STORE_BACKEND !== 'site') return db
  const inSite = siteSql(site)
  return {
    prepare(query) {
      const named = tablesNamedIn(query)
      if (named.length === 0 || !named.every((name) => SITE_TABLES.includes(name))) {
        return db.prepare(query)
      }
      return inSite.prepare(query)
    },
    batch: (statements) =>
      statements.every(isSiteStatement) ? inSite.batch(statements) : db.batch(statements),
    exec: (query) => db.exec(query),
    withSession: (constraint) => db.withSession(constraint),
    dump: () => db.dump(),
  }
}
