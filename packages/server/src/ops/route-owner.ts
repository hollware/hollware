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
import type { RouteReach, StructureStore } from '../ports.ts'
import type { Problem } from './candidate.ts'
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

const readable = (collection: ResolvedCollection | undefined): collection is ResolvedCollection =>
  collection !== undefined && (collection.edition?.state ?? 'ready') === 'ready'

function heldBefore(before: ResolvedSite) {
  const written = (site: ResolvedSite, route: CompiledRoute) =>
    JSON.stringify([route, templateOf(site, route)])
  const held = new Set(
    routesOf(before)
      .filter((route) => readable(before.collections.get(route.collection)))
      .map((route) => written(before, route)),
  )
  return (site: ResolvedSite, route: CompiledRoute) => held.has(written(site, route))
}

const templateOf = (site: ResolvedSite, { collection, locale }: CompiledRoute) =>
  site.collections.get(collection)?.routes[locale] ?? ''

export function reachesOf(before: ResolvedSite, after: ResolvedSite): RouteReach[] {
  const held = heldBefore(before)
  const routes = routesOf(after)
  return routes.flatMap((route) => {
    if (route.alternate === true || !readable(after.collections.get(route.collection))) return []
    const reread = /[%?#]/.test(templateOf(after, route))
    const prefixes = new Set(
      routes.flatMap((other) => {
        if (other === route || (held(after, route) && held(after, other))) return []
        return reread ? '' : (slugsTaken(route, other) ?? [])
      }),
    )
    const nested = (prefix: string) => [...prefixes].some((other) => prefix.startsWith(`${other}/`))
    const { collection, locale } = route
    return (prefixes.has('') ? [''] : [...prefixes].filter((prefix) => !nested(prefix))).map(
      (prefix) => ({
        collection,
        locale,
        prefix,
      }),
    )
  })
}

export function lostPage(
  before: ResolvedSite | null,
  after: ResolvedSite,
  page: { readonly collection: string; readonly locale: string; readonly slugPath: string },
): Taken | null {
  const collection = after.collections.get(page.collection)
  if (!readable(collection)) return null
  const taken = takenFrom(after, collection, page.locale, page.slugPath)
  const was = before?.collections.get(page.collection)
  const already =
    before !== null && readable(was) && takenFrom(before, was, page.locale, page.slugPath) !== null
  return already ? null : taken
}

function problemsOf(
  after: ResolvedSite,
  name: string,
  locale: string,
  lost: readonly Taken[],
): Problem[] {
  const family = after.collections.get(name)?.edition?.family ?? name
  return [...Map.groupBy(lost, ({ by }) => by.name)].map(([by, pages]) => {
    const paths = [...new Set(pages.map(({ path }) => JSON.stringify(path)))]
    const more = paths.length - EXAMPLES
    return {
      path: `sites.${after.key}.collections.${by}.routes`,
      message: `would answer ${paths.slice(0, EXAMPLES).join(', ')}${more > 0 ? ` and ${more} more` : ''}, where ${JSON.stringify(family)} publishes pages in ${locale}`,
      fix: 'Use another route or another key of the version, or move those pages first with move_entry, which leaves redirects.',
    }
  })
}

export async function copyProblems(
  store: Pick<StructureStore, 'publishedUnder'>,
  after: ResolvedSite,
  source: string,
  target: string,
): Promise<readonly Problem[]> {
  const copy = after.collections.get(target)
  if (copy === undefined) return []
  const problems: Problem[] = []
  for (const locale of after.locales) {
    const pages = await store.publishedUnder(after.key, { collection: source, locale, prefix: '' })
    const lost = pages.flatMap((slugPath) => takenFrom(after, copy, locale, slugPath) ?? [])
    problems.push(...problemsOf(after, target, locale, lost))
  }
  return problems
}

export async function takeovers(
  store: Pick<StructureStore, 'publishedUnder'>,
  before: ResolvedSite,
  after: ResolvedSite,
  leaves: (page: string) => boolean = () => false,
): Promise<readonly Problem[]> {
  const problems: Problem[] = []
  for (const reach of reachesOf(before, after)) {
    const { collection: name, locale } = reach
    const pages = await store.publishedUnder(after.key, reach)
    const lost = pages.flatMap((slugPath) => {
      if (leaves(pageOf({ collection: name, locale, slugPath }))) return []
      return lostPage(before, after, { collection: name, locale, slugPath }) ?? []
    })
    problems.push(...problemsOf(after, name, locale, lost))
  }
  return problems
}

export const pageOf = (page: {
  readonly collection: string
  readonly locale: string
  readonly slugPath: string
}) => JSON.stringify([page.collection, page.locale, page.slugPath])
