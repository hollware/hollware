import type { D1Like } from '../db/d1.ts'
import { withPeople } from '../db/store.ts'
import type { Clock, ContentStore } from '../ports.ts'
import type { SiteStore } from './object.ts'
import { remoteSiteStore } from './remote.ts'
import { d1Over } from './sql.ts'

export interface ContentBindings {
  readonly DB: D1Database
  readonly SITES: DurableObjectNamespace<SiteStore>
}

export interface ContentOptions {
  readonly clock?: Clock
}

export function siteDb(env: ContentBindings, site: string): D1Like {
  const { SITES } = env
  return d1Over((statements) =>
    SITES.get(SITES.idFromName(site)).run(
      site,
      statements.map(({ query, params }) => ({ query, params })),
    ),
  )
}

export function contentStore(env: ContentBindings, options: ContentOptions = {}): ContentStore {
  return withPeople(remoteSiteStore(env.SITES, options.clock), env.DB, (operation) =>
    remoteSiteStore(env.SITES, options.clock, operation),
  )
}
