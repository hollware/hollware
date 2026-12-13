import { HollwareError, referencedSlugs, renderHtml, resolveAssetReferences } from '@hollware/core'
import type { EntryView, View } from '../ports.ts'
import { assetUrlOf, forReaders, imagesNamed, readsUrls, summaryImages } from './assets.ts'
import { automaticValues, summaryFor } from './automatic.ts'
import { translationOutdated } from './translations.ts'
import { publicationView, verdictView, type EntrySummary as EntrySummaryOutput } from './answers.ts'
import { collectionOfEntry, requireCollection, requireLocale } from './collections.ts'
import { entryPath } from './event.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export const getEntry: OperationHandler<'get_entry'> = async (input, context) => {
  requireCollection(context.site, input.collection)
  requireLocale(context.site, input.locale)
  const ref = { collection: input.collection, locale: input.locale, slug: input.slug }
  if (input.changeset !== undefined && (input.published || context.view === 'published')) {
    throw new HollwareError(
      'invalid_input',
      'A ChangeSet is read as the latest revisions it has, not as what is published.',
      'Read it without published, with a token of a member of the site.',
    )
  }
  const found =
    input.changeset === undefined
      ? await context.store.findEntry(
          context.site.key,
          ref,
          input.published ? 'published' : context.view,
        )
      : await context.store.findEntryIn(context.site.key, input.changeset, ref)
  if (found === null) return { outcome: 'not_found' }
  return entryAnswer(input, context, found)
}

export async function entryAnswer(
  input: Parameters<OperationHandler<'get_entry'>>[0],
  context: OperationContext,
  found: EntryView,
): ReturnType<OperationHandler<'get_entry'>> {
  const { entry, revision } = found
  const [publication, unpublishAt, outdated, units] = await Promise.all([
    context.store.lastPublication(context.site.key, entry.id),
    context.store.unpublishOf(context.site.key, entry.id),
    translationOutdated(context, [found]),
    context.reader === true ? null : context.store.unitsOf(context.site.key, revision.id),
  ])
  const stale = outdated.get(entry.id)
  const summary = summaryFor(context, found)
  const automatic = automaticValues(context, found)
  const html = input.formats.includes('html')
  const urls = readsUrls(context)
  const images =
    urls || html
      ? await imagesNamed(context, [
          urls ? summary.frontmatter : null,
          html || (urls && input.formats.includes('document')) ? revision.document : null,
        ])
      : new Map()
  const imageOf = (id: string) => images.get(id)
  const ancestors = await ancestorsOf(
    context,
    found,
    input.published || context.reader === true ? readerView(context) : context.view,
  )
  const related = input.related ? await relatedEntries(context, entry.id) : undefined
  const references = input.references ? await referencedEntries(context, found) : undefined
  return {
    outcome: 'ok',
    entry: {
      ...forReaders(context, {
        ...summary,
        ...(stale === undefined ? {} : { translationOutdated: stale }),
      }),
      ...summaryImages(context, summary.frontmatter, images),
      revision: revision.id,
      ...(Object.keys(automatic).length === 0 ? {} : { automatic }),
      unpublishAt,
      verdict: verdictView(revision.verdict),
      lastPublication: publicationView(publication),
      ...(input.formats.includes('markdown') ? { markdown: revision.markdown } : {}),
      ...(input.formats.includes('document')
        ? {
            document: urls
              ? {
                  ...resolveAssetReferences(revision.document, assetUrlOf(context), imageOf),
                  frontmatter: forReaders(context, summary.frontmatter),
                }
              : revision.document,
          }
        : {}),
      ...(html
        ? {
            html: await renderHtml(
              resolveAssetReferences(revision.document, assetUrlOf(context), imageOf),
            ),
          }
        : {}),
      ...(units === null
        ? {}
        : {
            schemaVersion: units.schemaVersion,
            fieldHashes: units.fieldHashes,
            sections: units.sections.map(({ id, heading, level, hash }) => ({
              id,
              heading,
              level,
              hash,
            })),
          }),
    },
    ...(ancestors === null ? {} : { ancestors }),
    ...(related === undefined ? {} : { related }),
    ...(references === undefined ? {} : { references }),
  }
}

function readerView(context: OperationContext): View {
  return typeof context.view === 'string' ? 'published' : context.view
}

async function ancestorsOf(context: OperationContext, found: EntryView, view: View) {
  const collection = collectionOfEntry(context.site, found.entry)
  if (collection.nesting === null) return null
  const slugs = found.entry.slugPath.split('/').slice(0, -1)
  const views = await context.store.summariesBySlug(
    context.site.key,
    { collection: found.entry.collection, locale: found.entry.locale },
    slugs,
    view,
  )
  return views.map((ancestor) => {
    const title = summaryFor(context, ancestor).frontmatter['title']
    return {
      slug: ancestor.entry.slug,
      title: typeof title === 'string' && title !== '' ? title : ancestor.entry.slug,
      path: entryPath(collection, ancestor.entry.locale, ancestor.entry.slugPath),
    }
  })
}

async function referencedEntries(context: OperationContext, found: EntryView) {
  const collection = collectionOfEntry(context.site, found.entry)
  const answer: Record<string, EntrySummaryOutput[]> = {}
  for (const contract of collection.contracts) {
    if (contract.rule?.name !== 'reference') continue
    const params = contract.rule.params
    const field = params['field']
    const target = params['collection']
    if (typeof field !== 'string' || typeof target !== 'string') continue
    const locale = typeof params['locale'] === 'string' ? params['locale'] : found.entry.locale
    const named = referencedSlugs(found.revision.frontmatter[field]).slice(0, 50)
    const views = await Promise.all(
      named.map((slug) =>
        context.store.findEntry(
          context.site.key,
          { collection: target, locale, slug },
          readerView(context),
        ),
      ),
    )
    answer[field] = views.flatMap((view) =>
      view === null ? [] : [forReaders(context, summaryFor(context, view))],
    )
  }
  return answer
}

async function relatedEntries(context: OperationContext, entryId: string) {
  if ((context.semantic ?? null) === null) return []
  const related = await context.store.relatedOf(context.site.key, entryId)
  const summaries = await context.store.findSummaries(
    context.site.key,
    related.map((item) => item.id),
    readerView(context),
  )
  return summaries.map((summary) => forReaders(context, summaryFor(context, summary)))
}
