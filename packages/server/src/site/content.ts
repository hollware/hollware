import type { D1Like } from '../db/d1.ts'
import { createD1Store, withPeople } from '../db/store.ts'
import type { Clock, ContentStore } from '../ports.ts'
import type { SiteStore } from './object.ts'
import { remoteSiteStore } from './remote.ts'
import { d1Over } from './sql.ts'

export type Placement = 'd1' | 'moving' | 'site'

export type PlacementOf = (site: string) => Placement

export const ALL_IN_D1: PlacementOf = () => 'd1'

export interface ContentBindings {
  readonly DB: D1Database
  readonly SITES?: DurableObjectNamespace<SiteStore>
}

export interface ContentOptions {
  readonly clock?: Clock
  readonly session?: boolean
}

export function siteDb(env: ContentBindings, placement: Placement, site: string): D1Like {
  if (placement !== 'site') return env.DB
  const { SITES } = env
  if (SITES === undefined) {
    throw new Error('A site keeps its content in a SiteStore, and this Worker binds no SITES')
  }
  return d1Over((statements) =>
    SITES.get(SITES.idFromName(site)).run(
      statements.map(({ query, params }) => ({ query, params })),
    ),
  )
}

export function contentStore(
  env: ContentBindings,
  placement: Placement,
  options: ContentOptions = {},
): ContentStore {
  const people: D1Like =
    options.session === true ? env.DB.withSession('first-unconstrained') : env.DB
  if (placement !== 'site') {
    return createD1Store(people, options.clock === undefined ? {} : { clock: options.clock })
  }
  if (env.SITES === undefined) {
    throw new Error('A site keeps its content in a SiteStore, and this Worker binds no SITES')
  }
  return withPeople(remoteSiteStore(env.SITES, options.clock), people)
}
