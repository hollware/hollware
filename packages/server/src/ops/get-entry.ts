import {
  altIn,
  HollwareError,
  referencedSlugs,
  referenceTarget,
  renderHtml,
  resolveAssetReferences,
  type EntryDocument,
} from '@hollware/core'
import type { EntryView, StoredSection, View } from '../ports.ts'
import { assetUrlOf, forReaders, imagesNamed, readsUrls, summaryImages } from './asset-reads.ts'
import { automaticValues, summaryFor } from './automatic.ts'
import { translationOutdated } from './translations.ts'
import {
  publicationView,
  verdictView,
  withFields,
  type EntrySummary as EntrySummaryOutput,
} from './answers.ts'
import {
  collectionOfEntry,
  fallbacksOf,
  requireCollection,
  requireLocale,
  seen,
} from './collections.ts'
import { entryPath } from './event.ts'
import type { OperationContext, OperationHandler } from './types.ts'
import { Transient } from '../ports.ts'

export const getEntry: OperationHandler<'get_entry'> = async (input, context) => {
  const collection = requireCollection(context.site, input.collection)
  requireLocale(context.site, input.locale)
  const ref = { collection: input.collection, locale: input.locale, slug: input.slug }
  if (input.changeset !== undefined && (input.published || context.view === 'published')) {
    throw new HollwareError(
      'invalid_input',
      'A ChangeSet is read as the latest revisions it has, not as what is published.',
      'Read it without published, with a token of a member of the site.',
    )
  }
  const changeset = input.changeset
  const find = (locale: string) =>
    changeset === undefined
      ? context.store.findEntry(
          context.site.key,
          { ...ref, locale },
          input.published ? 'published' : context.view,
        )
      : context.store.findEntryIn(context.site.key, changeset, { ...ref, locale })
  const own = await find(input.locale)
  const fallbacks = own === null ? fallbacksOf(context, input.locale, input.fallback) : []
  const found =
    fallbacks.length === 0 ? own : await (await import('./fallbacks.ts')).firstOf(fallbacks, find)
  const fallbackFor = own === null && found !== null ? { fallbackFor: input.locale } : {}
  if (found === null) {
    if (collection.edition === null) return { outcome: 'not_found' }
    const { alternatesOf } = await import('./alternates.ts')
    return {
      outcome: 'not_found',
      alternates: await alternatesOf(context, collection, input.locale, { slug: input.slug }),
    }
  }
  if (collection.edition === null) {
    return { ...(await entryAnswer(input, context, found)), ...fallbackFor }
  }
  const { linksInVersion, versionOf } = await import('./alternates.ts')
  const rendered =
    input.outline || !(input.formats.includes('document') || input.formats.includes('html'))
      ? found
      : await linksInVersion(
          changeset === undefined ? context : { ...context, view: { changeset } },
          collection,
          found,
        )
  const answer = await entryAnswer(input, context, rendered)
  return {
    ...answer,
    ...fallbackFor,
    ...(await versionOf(context, collection, found.entry.locale, found.entry.id)),
  }
}

export async function entryAnswer(
  input: Parameters<OperationHandler<'get_entry'>>[0],
  context: OperationContext,
  found: EntryView,
): ReturnType<OperationHandler<'get_entry'>> {
  const { entry, revision } = found
  if (input.outline && input.sections !== undefined) {
    throw new HollwareError(
      'invalid_input',
      'outline answers no body, and sections asks for some of it.',
      'Read the outline first, then the sections it names.',
    )
  }
  if (input.layout && (input.outline || input.sections !== undefined)) {
    throw new HollwareError(
      'invalid_input',
      'layout names nodes of the whole document, and outline or sections answer part of it.',
      'Read the layout with the whole body, without outline or sections.',
    )
  }
  const partial = input.fields !== undefined || input.sections !== undefined || input.outline
  const reader = context.reader === true
  const [publication, unpublishAt, outdated, units, stamp] = await Promise.all([
    context.store.lastPublication(context.site.key, entry.id),
    context.store.unpublishOf(context.site.key, entry.id),
    translationOutdated(context, [found], input.changeset),
    reader && !partial ? null : context.store.unitsOf(context.site.key, revision.id),
    input.published || context.view === 'published'
      ? context.store.publishedAs(context.site.key, revision.id)
      : null,
  ])
  const sectioned = partial ? (units ?? unsectioned()) : null
  const split = sectioned === null ? null : await import('./parts.ts')
  const parts =
    split === null || sectioned === null ? null : split.partsOf(revision, sectioned, input.sections)
  const body = input.outline ? null : (parts ?? revision)
  const stale = outdated.get(entry.id)
  const summary = withFields(summaryFor(context, found), input.fields)
  const automatic = automaticValues(context, found)
  const html = body !== null && input.formats.includes('html')
  const urls = readsUrls(context)
  const images =
    urls || html
      ? await imagesNamed(context, [
          urls ? summary.frontmatter : null,
          html || (urls && input.formats.includes('document')) ? (body?.document ?? null) : null,
        ])
      : new Map()
  const imageOf = (id: string) => {
    const row = images.get(id)
    return row === undefined ? undefined : { ...row, alt: altIn(row, entry.locale) }
  }
  const ancestors = await ancestorsOf(
    context,
    found,
    input.published || reader ? readerView(context) : context.view,
  )
  const related = input.related
    ? await relatedEntries(context, entry.id, entry.collection)
    : undefined
  const references = input.references ? await referencedEntries(context, found) : undefined
  const sections =
    input.outline || input.sections !== undefined
      ? parts?.sections
      : reader
        ? undefined
        : units?.sections
  const schemaVersion = units?.schemaVersion ?? stamp?.schemaVersion ?? null
  const entryImages = summaryImages(context, summary.frontmatter, images, entry.locale)
  const stored = input.blocks ? await context.store.blocksOf(context.site.key, revision.id) : null
  const blocks = stored
    ? (split !== null && parts !== null && body === parts
        ? split.blocksIn(parts.sections, stored)
        : stored
      ).map(({ id, name, parent, slot, path, hash }) => ({
        id,
        name,
        parent,
        slot,
        path: [...path],
        hash,
      }))
    : undefined
  const laid = input.layout
    ? await (
        await import('./layout-read.ts')
      ).readLayout(context, {
        collection: collectionOfEntry(context.site, entry),
        revision: revision.id,
        locale: entry.locale,
        written: revision.frontmatter,
        frontmatter: forReaders(context, summaryFor(context, found).frontmatter),
        images: entryImages.images,
        document: revision.document,
        units,
        html: html
          ? (document) => renderHtml(resolveAssetReferences(document, assetUrlOf(context), imageOf))
          : null,
      })
    : undefined
  return {
    outcome: 'ok',
    entry: {
      ...forReaders(context, {
        ...summary,
        ...(stale === undefined ? {} : { translationOutdated: stale }),
      }),
      ...entryImages,
      revision: revision.id,
      ...(Object.keys(automatic).length === 0 ? {} : { automatic }),
      unpublishAt,
      verdict: verdictView(revision.verdict),
      lastPublication: publicationView(publication),
      ...(body !== null && input.formats.includes('markdown') ? { markdown: body.markdown } : {}),
      ...(body !== null && input.formats.includes('document')
        ? {
            document: urls
              ? {
                  ...resolveAssetReferences(body.document, assetUrlOf(context), imageOf),
                  frontmatter: forReaders(context, summary.frontmatter),
                }
              : body.document,
          }
        : {}),
      ...(html
        ? {
            html: await renderHtml(
              resolveAssetReferences(body.document, assetUrlOf(context), imageOf),
            ),
          }
        : {}),
      ...(schemaVersion === null ? {} : { schemaVersion }),
      ...(units === null || reader
        ? {}
        : {
            fieldHashes: withFields({ frontmatter: units.fieldHashes }, input.fields).frontmatter,
          }),
      ...(sections === undefined
        ? {}
        : {
            sections: sections.map((section) => ({
              id: section.id,
              heading: section.heading,
              level: section.level,
              anchor: anchorOf(revision.document, section),
              hash: section.hash,
            })),
          }),
    },
    ...(stamp === null ? {} : { release: stamp.release }),
    ...(ancestors === null ? {} : { ancestors }),
    ...(related === undefined ? {} : { related }),
    ...(references === undefined ? {} : { references }),
    ...(laid === undefined ? {} : { layout: laid.layout }),
    ...(laid?.fallback === null || laid === undefined ? {} : { layoutFallback: laid.fallback }),
    ...(blocks === undefined ? {} : { blocks }),
  }
}

function anchorOf(document: EntryDocument, section: StoredSection): string | null {
  const node = section.level === 0 ? undefined : document.nodes[section.nodeStart]
  const id = Array.isArray(node) ? Reflect.get(Object(node[1]), 'id') : undefined
  return typeof id === 'string' ? id : null
}

function unsectioned(): never {
  throw new Transient(
    'unavailable',
    'Hollware has not split this revision into its sections yet.',
    'Read the entry whole, without fields, sections or outline, or again in a few minutes.',
  )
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
    const target = referenceTarget(contract)
    if (typeof field !== 'string' || target === null) continue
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
    answer[field] = seen(context, views, found.entry.collection).map((view) =>
      forReaders(context, summaryFor(context, view)),
    )
  }
  return answer
}

async function relatedEntries(context: OperationContext, entryId: string, collection: string) {
  if ((context.semantic ?? null) === null) return []
  const related = await context.store.relatedOf(context.site.key, entryId)
  const summaries = await context.store.findSummaries(
    context.site.key,
    related.map((item) => item.id),
    readerView(context),
  )
  return seen(context, summaries, collection).map((summary) =>
    forReaders(context, summaryFor(context, summary)),
  )
}
