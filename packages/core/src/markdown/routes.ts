import { trimLeadingControls, urlScheme } from './policy.ts'
import type { LinkRef, LinkTarget } from './types.ts'

export interface CompiledRoute {
  readonly collection: string
  readonly locale: string
  readonly segments: readonly string[]
  readonly slugAt: number
  readonly before: string
  readonly after: string
  readonly maxDepth: number
  readonly alternate?: true
}

const SLUG = /:slug(?![A-Za-z0-9_])/

const WELL_FORMED = /^(?=.{1,200}$)[a-z0-9]+(?:-[a-z0-9]+)*$/

/** The path of a URL or a route, without its query and fragment. */
export function pathnameOf(path: string): string {
  const end = path.search(/[?#]/)
  return end === -1 ? path : path.slice(0, end)
}

export function canonicalRoute(route: string): string {
  return JSON.stringify(
    segmentsOf(pathnameOf(route)).map((segment) => segment.split(SLUG).map(safeDecode)),
  )
}

function segmentsOf(path: string): string[] {
  const segments = path.slice(1).split('/')
  if (segments[segments.length - 1] === '') segments.pop()
  return segments
}

export function compileRoutes(
  routes: Readonly<Record<string, Readonly<Record<string, string>>>>,
  depths: Readonly<Record<string, number>> = {},
  alternates: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {},
): CompiledRoute[] {
  const compiled: CompiledRoute[] = []
  const fixed: CompiledRoute[] = []
  for (const collection of Object.keys(routes).sort()) {
    const byLocale = routes[collection] ?? {}
    const maxDepth = depths[collection] ?? 1
    for (const locale of Object.keys(byLocale).sort()) {
      const patterns = [byLocale[locale] ?? '', ...(alternates[collection]?.[locale] ?? [])]
      patterns.forEach((pattern, at) => {
        if (!pattern.startsWith('/')) return
        const raw = segmentsOf(pathnameOf(pattern))
        const slugAt = raw.findIndex((segment) => SLUG.test(segment))
        if (slugAt === -1 && SLUG.test(pattern)) return
        const [before = '', after = ''] = (raw[slugAt] ?? '').split(SLUG).map(safeDecode)
        const route = {
          collection,
          locale,
          segments: raw.map(safeDecode),
          slugAt,
          before,
          after,
          ...(at > 0 ? { alternate: true as const } : {}),
        }
        if (slugAt !== -1) compiled.push({ ...route, maxDepth })
        else fixed.push({ ...route, maxDepth: 0 })
      })
    }
  }
  compiled.sort((a, b) => b.slugAt - a.slugAt)
  return [
    ...fixed,
    ...compiled.filter(takesWholeSegment),
    ...compiled.filter((route) => !takesWholeSegment(route)),
  ]
}

function takesWholeSegment(route: CompiledRoute): boolean {
  return route.before === '' && route.after === ''
}

function isFixedAt(path: readonly string[], route: CompiledRoute): boolean {
  return (
    path.length === route.segments.length &&
    route.segments.every((segment, at) => path[at] === segment)
  )
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function slugsAt(
  path: readonly string[],
  route: CompiledRoute,
  depth: number,
): string[] | undefined {
  const { segments, slugAt, before, after } = route
  if (path.length !== segments.length - 1 + depth) return undefined
  const end = slugAt + depth
  if (segments.slice(0, slugAt).some((segment, at) => path[at] !== segment)) return undefined
  if (segments.slice(slugAt + 1).some((segment, at) => path[end + at] !== segment)) return undefined
  const first = path[slugAt] ?? ''
  const last = path[end - 1] ?? ''
  if (!first.startsWith(before) || !last.endsWith(after)) return undefined
  const slugs = path.slice(slugAt, end)
  slugs[depth - 1] = last.slice(0, last.length - after.length)
  slugs[0] = (slugs[0] ?? '').slice(before.length)
  return slugs.includes('') ? undefined : slugs
}

/**
 * The entry a site path names, by the routes: the collection, the locale and the slug, the last
 * of the segments that take the place of `:slug`; `slugPath` holds them all, joined by `/`. The
 * fixed path of a singleton names its one entry of the locale, with an empty slug.
 */
export function matchRoute(
  path: string,
  routes: readonly CompiledRoute[],
):
  | (LinkTarget & {
      readonly slugPath: string
      readonly nested: boolean
      readonly alternate?: true
    })
  | undefined {
  const segments = segmentsOf(path).map(safeDecode)
  let malformed: ReturnType<typeof matchRoute>
  for (const route of routes) {
    if (route.slugAt === -1) {
      if (!isFixedAt(segments, route)) continue
      return {
        collection: route.collection,
        locale: route.locale,
        slug: '',
        slugPath: '',
        nested: false,
      }
    }
    for (let depth = 1; depth <= route.maxDepth; depth++) {
      const slugs = slugsAt(segments, route, depth)
      if (slugs === undefined) continue
      const target = {
        collection: route.collection,
        locale: route.locale,
        slug: slugs[slugs.length - 1] ?? '',
        slugPath: slugs.join('/'),
        nested: route.maxDepth > 1,
        ...(route.alternate === true ? { alternate: true as const } : {}),
      }
      if (slugs.every((slug) => WELL_FORMED.test(slug))) return target
      if (takesWholeSegment(route)) malformed ??= target
    }
  }
  return malformed
}

/**
 * Where the pages of `route` meet the paths `other` takes: the slugs the paths of both start with,
 * joined by `/`, empty when any page may be one, or `null` when none is.
 */
export function slugsTaken(route: CompiledRoute, other: CompiledRoute): string | null {
  if (route.slugAt === -1) return null
  const fixed = other.slugAt === -1
  const longest = ({ segments, maxDepth }: CompiledRoute) =>
    segments.length - 1 + Math.max(maxDepth, 1)
  if (longest(route) < other.segments.length || longest(other) < route.segments.length) return null
  const shared = fixed ? route.slugAt : Math.min(route.slugAt, other.slugAt)
  if (route.segments.slice(0, shared).some((segment, at) => other.segments[at] !== segment)) {
    return null
  }
  if (!takesWholeSegment(route)) return ''
  if (!fixed && other.slugAt < route.slugAt) return null
  const end = fixed
    ? other.segments.length - (route.segments.length - 1 - route.slugAt)
    : other.slugAt
  const slugs = other.segments.slice(route.slugAt, end)
  return slugs.every((slug) => WELL_FORMED.test(slug)) ? slugs.join('/') : null
}

export interface Classification {
  readonly kind: LinkRef['kind']
  readonly target?: LinkTarget
}

export function classifyLink(href: string, routes: readonly CompiledRoute[]): Classification {
  const value = trimLeadingControls(href)
  if (value.startsWith('#')) return { kind: 'anchor' }
  if (urlScheme(value) !== undefined || value.startsWith('//')) return { kind: 'external' }
  if (value.startsWith('/')) {
    const matched = matchRoute(pathnameOf(value), routes)
    if (matched !== undefined) {
      return {
        kind: 'internal',
        target: {
          collection: matched.collection,
          locale: matched.locale,
          slug: matched.slug,
          ...(matched.nested ? { slugPath: matched.slugPath } : {}),
        },
      }
    }
  }
  return { kind: 'site' }
}
