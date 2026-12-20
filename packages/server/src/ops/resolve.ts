import {
  type CompiledRoute,
  compileRoutes,
  matchRoute,
  pathnameOf,
  type ResolvedPath,
  type resolvePathInput,
  type ResolvedSite,
} from '@hollware/core'
import type * as z from 'zod'
import { fallbacksOf, hidden } from './collections.ts'
import { entryPath } from './event.ts'
import type { EntryView, StoredEntry } from '../ports.ts'
import type { OperationContext, Reading } from './types.ts'

const compiled = new WeakMap<ResolvedSite, readonly CompiledRoute[]>()

export function routesOf(site: ResolvedSite): readonly CompiledRoute[] {
  const held = compiled.get(site)
  if (held !== undefined) return held
  const collections = [...site.collections]
  const routes = compileRoutes(
    Object.fromEntries(collections.map(([name, collection]) => [name, collection.routes])),
    Object.fromEntries(
      collections.flatMap(([name, collection]) =>
        collection.nesting === null ? [] : [[name, collection.nesting.maxDepth]],
      ),
    ),
    Object.fromEntries(collections.map(([name, collection]) => [name, collection.alternateRoutes])),
  )
  compiled.set(site, routes)
  return routes
}

async function singletonOf(context: Reading, collection: string, locale: string) {
  const page = await context.store.listEntries(context.site.key, {
    collection,
    locale,
    view: context.view,
    limit: 1,
  })
  return page.entries[0]
}

const visible = <V extends Pick<EntryView, 'entry'>>(view: V | null | undefined) =>
  view !== null && view !== undefined && view.entry.status === 'published' ? view : null

export async function landing(
  context: Reading,
  matched: NonNullable<ReturnType<typeof matchRoute>>,
  gone: boolean,
) {
  const ref = { collection: matched.collection, locale: matched.locale, slug: matched.slug }
  const live = gone
    ? null
    : visible(await context.store.findEntry(context.site.key, ref, context.view))
  const here = live !== null && live.entry.slugPath === matched.slugPath
  const moved = here
    ? null
    : await context.store.redirectOf(context.site.key, { ...ref, slugPath: matched.slugPath })
  const target =
    here || (moved !== null && !moved.exact && live !== null)
      ? live
      : moved === null
        ? live
        : visible(await context.store.findEntryById(context.site.key, moved.entryId, context.view))
  return { live, here, exact: moved?.exact === true, target }
}

export function servedPath(
  site: ResolvedSite,
  entry: Pick<StoredEntry, 'collection' | 'locale' | 'slugPath'>,
) {
  const owner = site.collections.get(entry.collection)
  return owner === undefined || hidden(owner.edition)
    ? null
    : entryPath(owner, entry.locale, entry.slugPath)
}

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

export async function resolvePath(
  input: z.output<typeof resolvePathInput>,
  context: OperationContext,
): Promise<ResolvedPath> {
  const matched = matchRoute(pathnameOf(input.path), routesOf(context.site))
  if (matched === undefined) return { outcome: 'not_found' }
  const collection = context.site.collections.get(matched.collection)
  if (collection === undefined) return { outcome: 'not_found' }
  const edition = collection.edition
  const gone = edition?.state === 'deleted'
  if (!gone && hidden(edition)) return { outcome: 'not_found' }
  const fallbacks = gone ? [] : fallbacksOf(context, matched.locale, input.fallback)
  if (matched.slug === '') {
    const own = visible(await singletonOf(context, matched.collection, matched.locale))
    const single =
      own !== null || fallbacks.length === 0
        ? own
        : await (
            await import('./fallbacks.ts')
          ).firstOf(fallbacks, async (locale) =>
            visible(await singletonOf(context, matched.collection, locale)),
          )
    return single === null
      ? { outcome: 'not_found' }
      : {
          outcome: 'ok',
          collection: single.entry.collection,
          locale: single.entry.locale,
          slug: single.entry.slug,
          path: entryPath(collection, single.entry.locale, single.entry.slugPath) ?? input.path,
          ...(own === null ? { fallbackFor: matched.locale } : {}),
        }
  }
  const { live, here, target } = await landing(context, matched, gone)
  const owner = target === null ? undefined : context.site.collections.get(target.entry.collection)
  const path = target === null ? null : servedPath(context.site, target.entry)
  if (target === null || owner === undefined || path === null) {
    if (fallbacks.length > 0) {
      const fallen = await (
        await import('./fallbacks.ts')
      ).fallbackPath(context, collection, matched, fallbacks)
      if (fallen !== null) return fallen
    }
    if (edition === null || gone) return { outcome: 'not_found' }
    const { alternatesOf } = await import('./alternates.ts')
    return {
      outcome: 'not_found',
      contentVersion: edition.key,
      alternates: await alternatesOf(context, collection, matched.locale, {
        slugPath: matched.slugPath,
      }),
    }
  }
  const { entry } = target
  const temporary =
    matched.alternate === true &&
    context.site.families.get(edition?.family ?? '')?.urlStrategy === 'prefixed'
  const answer = {
    collection: entry.collection,
    locale: entry.locale,
    slug: entry.slug,
    path,
  }
  if (!here || entry.id !== live?.entry.id || temporary) {
    return { outcome: 'redirect', ...answer, ...(temporary ? { permanent: false } : {}) }
  }
  if (owner.edition === null) return { outcome: 'ok', ...answer }
  const { alternatesOf } = await import('./alternates.ts')
  return {
    outcome: 'ok',
    ...answer,
    alternates: await alternatesOf(context, owner, entry.locale, { entryId: entry.id }),
  }
}
