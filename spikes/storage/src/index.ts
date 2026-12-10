import { DurableObject } from 'cloudflare:workers'
import { bench } from './bench.ts'
import { D1Store } from './d1-store.ts'
import { DurableObjectStore } from './do-store.ts'
import type { ReleaseStore } from './store.ts'

export { SiteStore } from './do-store.ts'

export type Backend = 'd1-shared' | 'd1-per-site' | 'do-sqlite'

export const BACKENDS: readonly Backend[] = ['d1-shared', 'd1-per-site', 'do-sqlite']

export function siteDatabases(env: Env): readonly D1Database[] {
  return [env.SITE_DB_0, env.SITE_DB_1, env.SITE_DB_2, env.SITE_DB_3]
}

function databaseForSite(env: Env, site: string): D1Database {
  const databases = siteDatabases(env)
  let sum = 0
  for (const char of site) sum = (sum + char.charCodeAt(0)) % databases.length
  const database = databases.at(sum)
  if (database === undefined) throw new Error('no database for the site')
  return database
}

export function storeFor(env: Env, backend: Backend): ReleaseStore {
  if (backend === 'd1-shared') return new D1Store(() => env.SHARED_DB)
  if (backend === 'd1-per-site') return new D1Store((site) => databaseForSite(env, site))
  return new DurableObjectStore(env.SITE)
}

export async function migrate(env: Env): Promise<void> {
  for (const db of [env.SHARED_DB, ...siteDatabases(env)]) await D1Store.migrate(db)
}

export class Runner extends DurableObject<Env> {
  override fetch(request: Request): Promise<Response> {
    return bench(request, this.env)
  }
}

export default {
  fetch(request, env): Promise<Response> {
    if (new URL(request.url).pathname.startsWith('/direct/')) return bench(request, env)
    return env.RUNNER.get(env.RUNNER.idFromName('runner'), { locationHint: 'enam' }).fetch(request)
  },
} satisfies ExportedHandler<Env>
