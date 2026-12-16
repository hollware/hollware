import type { DataStore, LiveLoader, Loader, LoaderContext } from 'astro/loaders'
import type { CollectionNavigation, PageSection, SiteMenu } from '@hollware/client'
import {
  asError,
  createSource,
  scopedReader,
  type ChangesetPreview,
  type EntryParts,
  type ListOptions,
  type PreviewOptions,
  type ReaderOptions,
  type Source,
  type SourceOptions,
  type SourceEntry,
  type Translation,
} from './source.ts'

export const name = '@hollware/astro'

export type {
  ChangesetPreview,
  EntryParts,
  ListOptions,
  PreviewOptions,
  ReaderOptions,
  Source,
  SourceEntry,
  SourceOptions,
  Translation,
} from './source.ts'
export type {
  CollectionNavigation,
  ContentVersionAlternate,
  HollwareReader,
  NavigationEntry,
  NavigationGroup,
  PageAncestor,
  PageSection,
  SiteMenu,
  SiteMenuEntry,
  SiteMenuItem,
} from '@hollware/client'
export { flattenNavigation, trailOf } from '@hollware/client'
export {
  contentNodes,
  elementOf,
  imageOf,
  type ContentElement,
  type ContentNode,
  type HollwareEntryLike,
  type HollwareMetadata,
} from './content.ts'
export { hollwareBinding, hollwarePreviewBinding } from '@hollware/client'
export { layoutHtml, type LayoutHtmlOptions } from './layout.ts'
export {
  hollwarePreview,
  refusePreview,
  type HollwarePreviewLocals,
  type HollwarePreviewOptions,
} from './preview.ts'

function withMetadata(html: string, entry: SourceEntry) {
  const metadata = {
    ...(entry.document === undefined ? {} : { document: entry.document }),
    ...(entry.blocks === undefined ? {} : { blocks: entry.blocks }),
    ...(entry.ancestors === undefined ? {} : { ancestors: entry.ancestors }),
    ...(entry.images === undefined ? {} : { images: entry.images }),
    ...(entry.alternates === undefined ? {} : { alternates: entry.alternates }),
    ...(entry.indexing === undefined ? {} : { indexing: entry.indexing }),
    ...(entry.fallbackFor === undefined ? {} : { fallbackFor: entry.fallbackFor }),
  }
  return Object.keys(metadata).length === 0 ? { html } : { html, metadata }
}

/** The options of `hollwareLoader`. */
export type HollwareLoaderOptions = SourceOptions & ReaderOptions & PreviewOptions

/**
 * A content loader for `defineCollection` in `src/content.config.ts`: it reads the published
 * entries of one collection of a Hollware site at build time (and when the content layer is
 * refreshed), over HTTP with a read token or through any reader. An entry's id is its slug (in a
 * nested collection, the slugs of its ancestors and its own joined by `/`, for `[...path]`), its
 * data the frontmatter, and its `rendered.html` the HTML Hollware made, so Astro's `render(entry)`
 * works. A schema in `defineCollection` validates the frontmatter.
 */
export function hollwareLoader(options: HollwareLoaderOptions): Loader {
  const source = createSource(options)
  return {
    name: `${name}:${options.collection}:${options.locale}`,
    load: (context) => loadInto(source, context),
  }
}

/** What a build-time load needs of Astro's `LoaderContext`. */
export interface LoadContext {
  readonly store: Pick<DataStore, 'set' | 'keys' | 'delete'>
  readonly parseData: LoaderContext['parseData']
  readonly generateDigest: LoaderContext['generateDigest']
  readonly logger: Pick<LoaderContext['logger'], 'info'>
}

/**
 * Stores every published entry of the source with its HTML, its data validated by the schema of
 * the collection, and removes what is no longer published.
 */
export async function loadInto(source: Source, context: LoadContext): Promise<void> {
  const { store, logger } = context
  const seen = new Set<string>()
  for (const summary of await source.list()) {
    const entry = await source.get(summary.id)
    if (entry === undefined) continue
    const data = await context.parseData({ id: entry.id, data: entry.data })
    const html = entry.html ?? ''
    store.set({
      id: entry.id,
      data,
      rendered: withMetadata(html, entry),
      digest: context.generateDigest(
        entry.blocks === undefined ? { data, html } : { data, html, blocks: entry.blocks },
      ),
    })
    seen.add(entry.id)
  }
  for (const id of store.keys()) {
    if (!seen.has(id)) store.delete(id)
  }
  logger.info(`Loaded ${seen.size} published entries`)
}

/**
 * The filter of `getLiveCollection`: with `changeset`, `Astro.locals.hollwareChangeset`, it lists
 * the candidate of the ChangeSet the visitor previews.
 */
export type HollwareCollectionFilter = ListOptions & {
  readonly changeset?: ChangesetPreview | undefined
}

/**
 * The filter of `getLiveEntry`: the slug, the preview the visitor is in, and the parts of the
 * entry to read: with `sections`, by the ids `hollwareOutline` gives, `rendered.html` and the
 * document hold those sections alone; with `fields`, `data` holds those fields alone.
 */
export interface HollwareEntryFilter extends EntryParts {
  readonly id: string
  /** `Astro.locals.hollwareChangeset`: the entry as the ChangeSet the visitor previews has it. */
  readonly changeset?: ChangesetPreview | undefined
}

/**
 * A live loader for `defineLiveCollection` in `src/live.config.ts`: it reads at request time, so
 * a publish shows on the next request with no rebuild. On Workers, give it the service binding
 * through a function, because the binding exists only while a request runs:
 *
 * ```ts
 * import { env } from 'cloudflare:workers'
 * hollwareLiveLoader({
 *   site: 'my-site',
 *   collection: 'blog',
 *   locale: 'en',
 *   reader: () => hollwareBinding(env.HOLLWARE),
 * })
 * ```
 *
 * `getLiveEntry('blog', slug)` has the entry with its `rendered.html`; `getLiveEntry('blog', { id:
 * slug, changeset: Astro.locals.hollwareChangeset })` has it as the preview the visitor is in
 * shows it; `getLiveCollection('blog', { tag, limit })` lists the entries.
 */
export function hollwareLiveLoader(
  options: HollwareLoaderOptions,
): LiveLoader<Record<string, unknown>, HollwareEntryFilter, HollwareCollectionFilter> {
  const source = createSource(options)
  return {
    name: `${name}:${options.collection}:${options.locale}`,
    async loadEntry({ filter }) {
      try {
        const live = filter.changeset !== undefined
        const entry = await (live ? createSource(options, filter.changeset) : source).get(
          filter.id,
          filter,
        )
        if (entry === undefined) return undefined
        return {
          id: entry.id,
          data: entry.data,
          rendered: withMetadata(entry.html ?? '', entry),
          ...(!live ? { cacheHint: { lastModified: new Date(entry.updatedAt) } } : {}),
        }
      } catch (error) {
        return { error: asError(error) }
      }
    },
    async loadCollection({ filter }) {
      try {
        const { changeset, ...listing } = filter ?? {}
        const entries = await createSource(options, changeset).list(listing)
        return {
          entries: entries.map((entry) => ({
            id: entry.id,
            data: entry.data,
            ...(entry.images === undefined
              ? {}
              : { rendered: { html: '', metadata: { images: entry.images } } }),
            ...(changeset === undefined
              ? { cacheHint: { lastModified: new Date(entry.updatedAt) } }
              : {}),
          })),
        }
      } catch (error) {
        return { error: asError(error) }
      }
    },
  }
}

/**
 * The entries of a translation group of a collection, one per locale: `{ locale, slug }`, to
 * link to. The group is the value of the frontmatter field that `describe_site` names as
 * `translationGroupField`.
 */
export function hollwareTranslations(
  options: HollwareLoaderOptions,
  group: string,
  changeset?: ChangesetPreview,
): Promise<Translation[]> {
  return createSource(options, changeset).translations(group)
}

/**
 * The published entries of the collection in the locale of `options`, grouped and ordered as the
 * collection's navigation says, for a sidebar: `groups`, each with its `entries` and their paths.
 */
export function hollwareNavigation(
  options: HollwareLoaderOptions,
  changeset?: ChangesetPreview,
): Promise<CollectionNavigation> {
  return createSource(options, changeset).navigation()
}

/** What `hollwareMenu` reads a menu with: the site, the locale and the version of the content. */
export type HollwareMenuOptions = Pick<SourceOptions, 'site' | 'locale' | 'contentVersion'> &
  ReaderOptions &
  PreviewOptions

/**
 * The menu `name` of the site in the locale of `options`, nested, each link to an entry at the
 * path it has now: `undefined` when the site has no such menu (in a preview, when the ChangeSet
 * does not set it).
 */
export async function hollwareMenu(
  options: HollwareMenuOptions,
  name: string,
  changeset?: ChangesetPreview,
): Promise<SiteMenu | undefined> {
  const answer = await scopedReader(options, changeset).getMenu(options.site, name, {
    locale: options.locale,
    ...(options.contentVersion === undefined ? {} : { contentVersion: options.contentVersion }),
  })
  return answer.outcome === 'ok' ? answer : undefined
}

/**
 * The sections of the body of an entry of the collection of `options`, by its id, split at its
 * headings, for a table of contents: their ids name them to `getLiveEntry`'s `sections`.
 * `undefined` when the entry is not published (in a preview, when the preview does not show it).
 */
export function hollwareOutline(
  options: HollwareLoaderOptions,
  id: string,
  changeset?: ChangesetPreview,
): Promise<readonly PageSection[] | undefined> {
  return createSource(options, changeset).outline(id)
}
