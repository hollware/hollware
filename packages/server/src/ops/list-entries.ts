import { withFields } from './answers.ts'
import { summaryFor } from './automatic.ts'
import { forReaders, imagesNamed, readsUrls, summaryImages } from './asset-reads.ts'
import { fallbacksOf, requireCollection, requireLocale } from './collections.ts'
import { translationOutdated } from './translations.ts'
import type { OperationHandler } from './types.ts'

export const listEntries: OperationHandler<'list_entries'> = async (input, given) => {
  const context = input.published === true ? { ...given, view: 'published' as const } : given
  const collection = requireCollection(context.site, input.collection)
  if (input.locale !== undefined) requireLocale(context.site, input.locale)
  const indexed =
    input.where === undefined && input.orderBy === undefined
      ? {}
      : (await import('./where.ts')).indexedQuery(collection, context.view, input)
  const fallbacks =
    input.locale === undefined || input.trashed === true
      ? []
      : fallbacksOf(context, input.locale, input.fallback)
  const page = await context.store.listEntries(context.site.key, {
    ...indexed,
    ...(fallbacks.length === 0 ? {} : { fallbacks }),
    collection: input.collection,
    locale: input.locale,
    tag: input.tag,
    status: input.status,
    trashed: input.trashed,
    changedSince:
      input.changedSince === undefined ? undefined : new Date(input.changedSince).toISOString(),
    view: context.view,
    sortField: collection.sortByField,
    limit: input.limit,
    cursor: input.cursor,
    ...(context.within?.paths == null ? {} : { paths: context.within.paths }),
  })
  const outdated = await translationOutdated(context, page.entries)
  const summaries = page.entries.map((view) => withFields(summaryFor(context, view), input.fields))
  const images = readsUrls(context)
    ? await imagesNamed(
        context,
        summaries.map((summary) => summary.frontmatter),
      )
    : new Map()
  return {
    outcome: 'ok',
    ...(collection.edition === null ? {} : { contentVersion: collection.edition.key }),
    ...(fallbacks.length === 0 ? {} : { locales: [input.locale ?? '', ...fallbacks] }),
    entries: summaries.map((summary) => {
      const stale = outdated.get(summary.id)
      return {
        ...forReaders(context, {
          ...summary,
          ...(stale === undefined ? {} : { translationOutdated: stale }),
        }),
        ...summaryImages(context, summary.frontmatter, images, summary.locale),
      }
    }),
    nextCursor: page.nextCursor,
  }
}
