import { trimLeadingControls, urlScheme } from './policy.ts'
import type { LinkRef, LinkTarget } from './types.ts'

export interface CompiledRoute {
  readonly collection: string
  readonly locale: string
  readonly segments: readonly string[]
  readonly slugAt: number
  readonly maxDepth: number
  readonly alternate?: true
}

const SLUG = /:slug(?![A-Za-z0-9_])/

const WELL_FORMED = /^(?=.{1,200}$)[a-z0-9]+(?:-[a-z0-9]+)*$/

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
        const segments = segmentsOf(pattern).map(safeDecode)
        const slugAt = segments.findIndex((segment) => SLUG.test(segment))
        const route = {
          collection,
          locale,
          segments,
          slugAt,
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
  return route.segments[route.slugAt] === ':slug'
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
  const { segments, slugAt } = route
  if (path.length !== segments.length - 1 + depth) return undefined
  const end = slugAt + depth
  if (segments.slice(0, slugAt).some((segment, at) => path[at] !== segment)) return undefined
  if (segments.slice(slugAt + 1).some((segment, at) => path[end + at] !== segment)) return undefined
  const [before = '', after = ''] = (segments[slugAt] ?? '').split(SLUG)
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

export interface Classification {
  readonly kind: LinkRef['kind']
  readonly target?: LinkTarget
}

export function classifyLink(href: string, routes: readonly CompiledRoute[]): Classification {
  const value = trimLeadingControls(href)
  if (value.startsWith('#')) return { kind: 'anchor' }
  if (urlScheme(value) !== undefined || value.startsWith('//')) return { kind: 'external' }
  if (value.startsWith('/')) {
    const end = value.search(/[?#]/)
    const matched = matchRoute(end === -1 ? value : value.slice(0, end), routes)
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
