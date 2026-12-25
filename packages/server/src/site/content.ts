import type { D1Like } from '../db/d1.ts'
import { withPeople } from '../db/store.ts'
import type { Clock, ContentStore } from '../ports.ts'
import { atSite, type SiteBindings } from './near.ts'
import { remoteSiteStore } from './remote.ts'
import { d1Over } from './sql.ts'

export type ContentBindings = SiteBindings

export interface ContentOptions {
  readonly clock?: Clock
}

export function siteDb(env: ContentBindings, site: string): D1Like {
  return d1Over((statements) =>
    atSite(env, site, (store) =>
      store.run(
        site,
        statements.map(({ query, params }) => ({ query, params })),
      ),
    ),
  )
}

export function contentStore(env: ContentBindings, options: ContentOptions = {}): ContentStore {
  return withPeople(remoteSiteStore(env, options.clock), env.DB, (operation) =>
    remoteSiteStore(env, options.clock, operation),
  )
}
