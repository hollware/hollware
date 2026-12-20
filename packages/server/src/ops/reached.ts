import { matchRoute, pathnameOf, type ResolvedSite } from '@hollware/core'
import { fallbacksOf, hidden } from './collections.ts'
import { landing, routesOf, servedPath, singletonOf, visible } from './resolve.ts'
import type { Reading } from './types.ts'

export function linkTarget(site: ResolvedSite, href: string) {
  let at = 0
  while (at < href.length && href.charCodeAt(at) <= 0x20) at++
  const value = href.slice(at)
  return value.startsWith('/') && !value.startsWith('//')
    ? matchRoute(pathnameOf(value), routesOf(site))
    : undefined
}

export async function reached(context: Reading, href: string) {
  const matched = linkTarget(context.site, href)
  const collection = matched && context.site.collections.get(matched.collection)
  if (matched === undefined || collection === undefined) return null
  const gone = collection.edition?.state === 'deleted'
  if (!gone && hidden(collection.edition)) return null
  const fallen = async () => {
    const locales = gone ? [] : fallbacksOf(context, matched.locale, undefined)
    const one =
      locales.length === 0
        ? null
        : await (
            await import('./fallbacks.ts')
          ).firstOf(locales, async (locale) =>
            visible(
              matched.slug === ''
                ? await singletonOf(context, matched.collection, locale)
                : await context.store.findEntry(
                    context.site.key,
                    { collection: matched.collection, locale, slug: matched.slug },
                    context.view,
                  ),
            ),
          )
    return one && { id: one.entry.id, exact: false, matched }
  }
  if (matched.slug === '') {
    const one = visible(await singletonOf(context, matched.collection, matched.locale))
    return one === null ? fallen() : { id: one.entry.id, exact: false, matched }
  }
  const { target, exact } = await landing(context, matched, gone)
  return target === null || servedPath(context.site, target.entry) === null
    ? fallen()
    : { id: target.entry.id, exact, matched }
}
