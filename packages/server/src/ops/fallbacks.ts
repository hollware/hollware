import type { ResolvedCollection, ResolvedPath } from '@hollware/core'
import { entryPath } from './event.ts'
import type { OperationContext } from './types.ts'

export async function firstOf<Found>(
  locales: readonly string[],
  find: (locale: string) => Promise<Found | null>,
): Promise<Found | null> {
  for (const locale of locales) {
    const found = await find(locale)
    if (found !== null) return found
  }
  return null
}

export async function fallbackPath(
  context: OperationContext,
  collection: ResolvedCollection,
  matched: { readonly locale: string; readonly slug: string },
  fallbacks: readonly string[],
): Promise<ResolvedPath | null> {
  const found = await firstOf(fallbacks, async (locale) => {
    const view = await context.store.findEntry(
      context.site.key,
      { collection: collection.name, locale, slug: matched.slug },
      context.view,
    )
    if (view === null) return null
    const path = entryPath(collection, locale, view.entry.slugPath)
    return path === null ? null : { view, path }
  })
  if (found === null) return null
  const { entry } = found.view
  const answer = {
    outcome: 'ok' as const,
    collection: entry.collection,
    locale: entry.locale,
    slug: entry.slug,
    path: found.path,
    fallbackFor: matched.locale,
  }
  if (collection.edition === null) return answer
  const { alternatesOf } = await import('./alternates.ts')
  return {
    ...answer,
    alternates: await alternatesOf(context, collection, entry.locale, { entryId: entry.id }),
  }
}
