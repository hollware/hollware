import {
  type CompiledRoute,
  matchRoute,
  pathnameOf,
  type ResolvedCollection,
  type ResolvedSite,
  routeViolation,
  slugsTaken,
  type Violation,
} from '@hollware/core'
import type { RouteScope, StructureStore } from '../ports.ts'
import { entryPath } from './event.ts'
import { routesOf } from './resolve.ts'

const EXAMPLES = 3

interface Taken {
  readonly path: string
  readonly by: ResolvedCollection
}

export function takenFrom(
  site: ResolvedSite,
  collection: ResolvedCollection,
  locale: string,
  slugPath: string,
): Taken | null {
  const path = entryPath(collection, locale, slugPath)
  if (path === null) return null
  const answered = matchRoute(pathnameOf(path), routesOf(site))
  const by = site.collections.get(answered?.collection ?? '')
  if (answered === undefined || by === undefined) return null
  const own =
    by === collection &&
    answered.locale === locale &&
    (collection.singleton || answered.slugPath === slugPath)
  return own ? null : { path, by }
}

export function takenViolation(
  site: ResolvedSite,
  collection: ResolvedCollection,
  locale: string,
  slugPath: string,
): Violation | null {
  const taken = takenFrom(site, collection, locale, slugPath)
  if (taken === null) return null
  return routeViolation(taken.path, { collection: taken.by.edition?.family ?? taken.by.name })
}

export interface Takeovers {
  readonly problems: readonly {
    readonly path: string
    readonly message: string
    readonly fix: string
  }[]
  readonly scopes: readonly RouteScope[]
}

export async function takeovers(
  store: Pick<StructureStore, 'publishedUnder'>,
  before: ResolvedSite,
  after: ResolvedSite,
): Promise<Takeovers> {
  const held = new Set(routesOf(before).map((route) => JSON.stringify(route)))
  const isNew = (route: CompiledRoute) => !held.has(JSON.stringify(route))
  const problems: Takeovers['problems'][number][] = []
  const scopes: RouteScope[] = []
  for (const route of routesOf(after)) {
    const collection = after.collections.get(route.collection)
    if (collection === undefined || route.alternate === true) continue
    if (collection.edition?.state === 'deleted') continue
    const prefixes = new Set<string>()
    for (const other of routesOf(after)) {
      if (other === route || !(isNew(route) || isNew(other))) continue
      const prefix = slugsTaken(route, other)
      if (prefix !== null) prefixes.add(prefix)
    }
    const { locale } = route
    for (const prefix of prefixes.has('') ? [''] : prefixes) {
      const scope = { collection: collection.name, locale, prefix }
      const known = await store.publishedUnder(after.key, scope)
      scopes.push({ ...scope, known })
      const lost = known.flatMap((slugPath) => {
        const taken = takenFrom(after, collection, locale, slugPath)
        const was = before.collections.get(collection.name)
        const already = was !== undefined && takenFrom(before, was, locale, slugPath) !== null
        return taken === null || already ? [] : [taken]
      })
      const [first] = lost
      if (first === undefined) continue
      const paths = [...new Set(lost.map(({ path }) => JSON.stringify(path)))]
      const more = paths.length - EXAMPLES
      problems.push({
        path: `sites.${after.key}.collections.${first.by.name}.routes`,
        message: `would answer ${paths.slice(0, EXAMPLES).join(', ')}${more > 0 ? ` and ${more} more` : ''}, where ${JSON.stringify(collection.edition?.family ?? collection.name)} publishes pages in ${locale}`,
        fix: 'Use another route or another key of the version, or move those pages first with move_entry, which leaves redirects.',
      })
    }
  }
  return { problems, scopes }
}
