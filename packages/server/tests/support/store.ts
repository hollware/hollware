import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'

import { createD1Store } from '../../src/db/index.ts'
import { withPeople } from '../../src/db/store.ts'
import type { Clock, ContentStore } from '../../src/ports.ts'
import type { D1Like } from '../../src/db/index.ts'
import type { SiteStore } from '../../src/site/object.ts'
import type { PlacementOf } from '../../src/site/content.ts'
import { remoteSiteStore } from '../../src/site/remote.ts'
import { d1Over, executeIn } from '../../src/site/sql.ts'
import { outsideTheSite, siteOnly, tablesNamedIn } from './site-only.ts'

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

type Target = 'd1' | 'site' | 'both'

function targetOf(query: string): Target {
  const named = tablesNamedIn(query).filter((name) => !name.startsWith('json_'))
  if (outsideTheSite(query).length > 0) return 'd1'
  if (named.length === 0) return 'both'
  if (named.every((name) => name === 'sites') && /^\s*(?:insert|update|delete)\b/i.test(query)) {
    return 'both'
  }
  return 'site'
}

class RoutedStatement implements D1PreparedStatement {
  readonly d1: D1PreparedStatement | null
  readonly site: D1PreparedStatement | null

  constructor(d1: D1PreparedStatement | null, site: D1PreparedStatement | null) {
    this.d1 = d1
    this.site = site
  }

  async #answering(): Promise<D1PreparedStatement> {
    if (this.d1 !== null && this.site !== null) await this.d1.run()
    const answering = this.site ?? this.d1
    if (answering === null) throw new Error('A statement routed to nowhere')
    return answering
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new RoutedStatement(this.d1?.bind(...values) ?? null, this.site?.bind(...values) ?? null)
  }

  first<T = unknown>(colName: string): Promise<T | null>
  first<T = Record<string, unknown>>(): Promise<T | null>
  async first<T>(colName?: string): Promise<T | null> {
    const answering = await this.#answering()
    return colName === undefined ? answering.first<T>() : answering.first<T>(colName)
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return (await this.#answering()).run<T>()
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return (await this.#answering()).all<T>()
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>
  async raw<T>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    const answering = await this.#answering()
    return options?.columnNames === true
      ? answering.raw<T>({ columnNames: true })
      : answering.raw<T>()
  }
}

function routedTo(db: D1Database, inSite: D1Like): D1Database {
  const prepare = (query: string): D1PreparedStatement => {
    const target = targetOf(query)
    return new RoutedStatement(
      target === 'site' ? null : db.prepare(query),
      target === 'd1' ? null : inSite.prepare(query),
    )
  }
  const batch = async <T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> => {
    const routes = statements.map((statement) => {
      if (!(statement instanceof RoutedStatement)) {
        throw new Error('A routed batch runs only routed statements')
      }
      return statement
    })
    const d1 = routes.flatMap((route) => (route.d1 === null ? [] : [route.d1]))
    const site = routes.flatMap((route) => (route.site === null ? [] : [route.site]))
    const fromD1 = d1.length === 0 ? [] : await db.batch<T>(d1)
    const fromSite = site.length === 0 ? [] : await inSite.batch<T>(site)
    let nextD1 = 0
    let nextSite = 0
    return routes.map((route) => {
      const fromBoth = route.d1 === null ? undefined : fromD1[nextD1++]
      const answer = route.site === null ? fromBoth : fromSite[nextSite++]
      if (answer === undefined) throw new Error('A routed batch lost an answer')
      return answer
    })
  }
  return {
    prepare,
    batch,
    exec: (query) => db.exec(query),
    withSession: () => ({ prepare, batch, getBookmark: () => null }),
    dump: () => db.dump(),
  }
}

export function routed(db: D1Database, site: string): D1Database {
  if (env.STORE_BACKEND !== 'site') return db
  return routedTo(db, siteSql(site))
}

export function contentDb(): D1Database {
  if (env.STORE_BACKEND !== 'site') return env.DB
  return routedTo(env.DB, siteSql('tests:content'))
}

export const testPlacement: PlacementOf = () => (env.STORE_BACKEND === 'site' ? 'site' : 'd1')
