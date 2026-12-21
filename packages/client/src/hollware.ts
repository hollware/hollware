import type {
  ContentVersionAlternate,
  EntryBlock,
  EntryLayout,
  EntryOrder,
  FieldFilter,
} from '@hollware/core'
import { createClient } from './client.ts'
import type { ContentVersionOption, HollwareReader, NavigationGroup, SiteMenu } from './index.ts'
import {
  candidateReader,
  previewSessionOf,
  type HollwarePreviewReader,
} from './changeset-preview.ts'

/** Where to read from: a reader (a service binding is one), or a Hollware URL and a read token. */
export type ReaderOptions =
  | {
      /**
       * A service binding to the `Hollware` entrypoint, or a function that gives it: on Workers a
       * binding exists only while a request runs, so a module-level `createHollware` passes
       * `() => hollwareBinding(env.HOLLWARE)`.
       */
      readonly reader: HollwareReader | (() => HollwareReader)
    }
  | {
      /** The public URL of the Hollware. */
      readonly url: string
      /** A read token (`hw_read_`, from `hollware token create --read`). */
      readonly token: string
      /** `fetch`, when not the global one. */
      readonly fetch?: (request: Request) => Promise<Response>
    }

/** The options of `createHollware`: the key of the site, and where to read it from. */
export type HollwareOptions = ReaderOptions & {
  /** The key of the site in the Hollware config. */
  readonly site: string
  /**
   * A service binding to the `HollwarePreview` entrypoint, or a function that gives it
   * (`() => hollwarePreviewBinding(env.HOLLWARE_PREVIEW)`): with it, `forRequest` reads the
   * candidate of a ChangeSet for a visitor whose cookie holds the session of its preview.
   */
  readonly preview?: HollwarePreviewReader | (() => HollwarePreviewReader)
}

/** What a page needs of an image to lay it out: `<img src={url} srcset={srcset} width height>`. */
export interface PageImage {
  /** In pixels; `null` for an SVG. */
  readonly width: number | null
  readonly height: number | null
  readonly srcset: string | null
  /** What it shows, as it was uploaded: what an `<img>` with no alt of its own says. */
  readonly alt?: string
}

/** The attributes of an `<img>` of an image of the frontmatter: what `<HollwareImage>` renders. */
export interface ImageAttributes {
  readonly src: string
  readonly alt?: string
  readonly srcset?: string
  readonly sizes?: string
  readonly width?: number
  readonly height?: number
}

/**
 * The `<img>` of the image a frontmatter field holds (a cover): its URL, and, from the `images`
 * Hollware gives a site, its alt, its size and the `srcset` of its narrower copies, with a `sizes`
 * that never shows it wider than it is. `null` when the field holds no URL. An image from
 * elsewhere, which Hollware knows nothing of, is its URL alone.
 */
export function imageOf(
  entry:
    | {
        readonly frontmatter?: Readonly<Record<string, unknown>>
        readonly images?: Readonly<Record<string, PageImage>>
      }
    | null
    | undefined,
  field: string,
): ImageAttributes | null {
  const src = entry?.frontmatter?.[field]
  if (typeof src !== 'string' || src === '') return null
  const image = entry?.images?.[src]
  if (image === undefined) return { src }
  return {
    src,
    ...(image.alt === undefined ? {} : { alt: image.alt }),
    ...(image.srcset === null || image.width === null
      ? {}
      : { srcset: image.srcset, sizes: `(min-width: ${image.width}px) ${image.width}px, 100vw` }),
    ...(image.width === null || image.height === null
      ? {}
      : { width: image.width, height: image.height }),
  }
}

export interface PageSummary {
  readonly id: string
  readonly collection: string
  /** In a collection with versions, the version of the content it belongs to. */
  readonly contentVersion?: string
  readonly locale: string
  readonly slug: string
  /** In a nested collection, the slug of its parent; `null` at the root and in a flat one. */
  readonly parent: string | null
  /** The slugs of its ancestors and its own, joined by `/`: what takes the place of `:slug`. */
  readonly slugPath: string
  /**
   * Its public path by the collection's route in its locale (the fixed path of a singleton), for
   * a sitemap or hreflang links; `null` when the collection has no route for that locale.
   */
  readonly path: string | null
  readonly translationGroup: string | null
  readonly frontmatter: Record<string, unknown>
  readonly tags: readonly string[]
  readonly publishedAt: string | null
  readonly updatedAt: string
  /**
   * The images its frontmatter names (a cover), by the URL the frontmatter holds: their size, and
   * the `srcset` of their narrower copies, or `null` when they have none.
   */
  readonly images?: Readonly<Record<string, PageImage>>
}

/** The document of an entry: what `<HollwareContent>` of `@hollware/react` and `@hollware/vue` renders. */
export interface PageDocument {
  readonly nodes: readonly unknown[]
  readonly frontmatter: Record<string, unknown>
  readonly meta: Record<string, unknown>
}

/**
 * An entry for a page. A framework that renders on the server and hydrates in the browser sends
 * what a loader returns to the browser, so the entry holds only what a reader sees: its verdict,
 * its revision and its last publication stay on the server.
 */
export interface PageEntry extends PageSummary {
  readonly document?: PageDocument
}

/** What `getEntry` answers: the entry, and whether it is a preview. */
export interface EntryAnswer {
  readonly entry: PageEntry
  /**
   * `true` when the entry was read in a preview (`forRequest`), so it may be a draft and nothing
   * may keep the page: answer it `Cache-Control: private, no-store` (`previewHeaders` does).
   */
  readonly preview: boolean
  /** With `references`: the published entries each reference field names, in its order. */
  readonly references?: Readonly<Record<string, PageSummary[]>>
  /** In a nested collection, its ancestors from the root down: for breadcrumbs. */
  readonly ancestors?: readonly PageAncestor[]
  /** With `outline`, every section of its body; with `sections`, the ones asked for. */
  readonly sections?: readonly PageSection[]
  /** With `layout`: its recipe, resolved for it; `null` when its collection has none. */
  readonly layout?: EntryLayout | null
  /** With `blocks`: each block of its body, in order, with the id Hollware keeps for it. */
  readonly blocks?: readonly EntryBlock[]
  /** Outside a preview: the release the site publishes now, or `null` before its first. */
  readonly release?: string | null
  /** The version of the schema of its collection when the revision was written. */
  readonly schemaVersion?: string
  /**
   * In a collection with versions, the same page in its other public versions: what a version
   * selector links to.
   */
  readonly alternates?: readonly ContentVersionAlternate[]
  /** In a collection with versions, whether search engines may index the version it is in. */
  readonly indexing?: 'index' | 'noindex'
  /**
   * The locale asked for, when it has no such entry and `entry` is of a locale it falls back to:
   * what a page says to readers before text of another language.
   */
  readonly fallbackFor?: string
}

/** An ancestor of a nested entry, as a breadcrumb links to it. */
export interface PageAncestor {
  readonly slug: string
  readonly title: string
  readonly path: string | null
}

/**
 * What `getPage` answers for a path of the site: the entry it names; the path the entry has now,
 * for a path it had, to answer with a 301; or `not_found`.
 */
export type PageAnswer =
  | ({ readonly outcome: 'ok' } & EntryAnswer)
  | {
      readonly outcome: 'redirect'
      readonly path: string
      /** `false` for a temporary redirect (302), such as to the stable version of the content. */
      readonly permanent?: false
    }
  | {
      readonly outcome: 'not_found'
      /** The version of the content the path names, when it names one. */
      readonly contentVersion?: string
      /** The page at the same path in the other public versions of the content. */
      readonly alternates?: readonly ContentVersionAlternate[]
    }

/** The options of `getEntry`. */
export interface GetEntryOptions extends ContentVersionOption {
  /** Also the entries its reference fields name (an author, a series): `answer.references`. */
  readonly references?: boolean
  /** Only these fields of its frontmatter. */
  readonly fields?: readonly string[]
  /**
   * Only these sections of its body, by the ids `outline` gave: the document holds their nodes
   * alone, in the order of the body. An id it has not is an `unknown_section` error.
   */
  readonly sections?: readonly string[]
  /** Its sections in `answer.sections`, and no document. */
  readonly outline?: boolean
  /** Its recipe in `answer.layout`, each slot with the nodes of the document it shows. */
  readonly layout?: boolean
  /** Its blocks in `answer.blocks`, each with the id Hollware keeps for it across revisions. */
  readonly blocks?: boolean
  /**
   * When the locale has none, the entries of the locales it falls back to, as the site's
   * `localeFallbacks` say; `false` reads the locale alone. On by default.
   */
  readonly fallback?: boolean
}

/** A section of the body of an entry, split at its headings. */
export interface PageSection {
  readonly id: string
  /** The text of its heading; `null` for what comes before the first heading. */
  readonly heading: string | null
  /** The level of its heading; 0 for what comes before the first heading. */
  readonly level: number
  /** The id of its heading in the page, what a link names after `#`; `null` with no heading. */
  readonly anchor: string | null
}

/** What a listing narrows to. */
export interface ListEntriesOptions extends ContentVersionOption {
  readonly locale?: string
  readonly tag?: string
  /** The most entries to return, 100 at the most; Hollware's default when not set. */
  readonly limit?: number
  /** The `nextCursor` of the previous page. */
  readonly cursor?: string
  /** Only the entries whose indexed fields match, every condition at once. */
  readonly where?: Readonly<Record<string, FieldFilter>>
  /** An indexed field to order by, in place of the newest first; entries without it are left out. */
  readonly orderBy?: EntryOrder
  /**
   * When the locale has none, the entries of the locales it falls back to, as the site's
   * `localeFallbacks` say; `false` reads the locale alone. On by default.
   */
  readonly fallback?: boolean
}

/** A page of a listing: published entries, newest first unless ordered by a field. */
export interface EntryPage {
  readonly entries: PageSummary[]
  readonly nextCursor: string | null
  /** The locales listed, the one asked for first, when it falls back to others. */
  readonly locales?: readonly string[]
}

/** The same entry in another locale. */
export interface Translation {
  readonly locale: string
  readonly slug: string
  /** Its public path, for an hreflang link; `null` when the collection has no route there. */
  readonly path: string | null
}

/** What a search narrows to; with a `contentVersion` and no collection, each family's version. */
export interface SearchOptions extends ContentVersionOption {
  readonly collection?: string
  readonly locale?: string
  /** The most results, 50 at the most; Hollware's default when not set. */
  readonly limit?: number
  /** `hybrid` when not set; without semantic search in the deployment, the search is full text. */
  readonly mode?: 'fulltext' | 'semantic' | 'hybrid'
  /** Also the section each result matched: what a model reads to answer and cite (RAG). */
  readonly passages?: boolean
  /** The least score a match by meaning must reach, 0 to 1: a question nothing answers finds nothing. */
  readonly minScore?: number
  /**
   * When the locale has none, the entries of the locales it falls back to, as the site's
   * `localeFallbacks` say; `false` reads the locale alone. On by default.
   */
  readonly fallback?: boolean
}

/** What a search finds, best first, and how it searched. */
export interface SearchPage {
  readonly mode: 'fulltext' | 'semantic' | 'hybrid'
  readonly results: {
    readonly entry: PageSummary
    /** The words around the match, the words found between [ and ]. */
    readonly snippet: string
    readonly score: number
    /** With `passages`: the section that matched, its heading, and the URL of the entry. */
    readonly passage?: {
      readonly heading: string | null
      readonly text: string
      readonly url: string | null
    }
  }[]
}

/** What a navigation reads: the locale, the site's default when not set. */
export interface NavigationOptions extends ContentVersionOption {
  readonly locale?: string
  /**
   * When the locale has none, the entries of the locales it falls back to, as the site's
   * `localeFallbacks` say; `false` reads the locale alone. On by default.
   */
  readonly fallback?: boolean
}

/** The published entries of a collection in a locale, grouped and ordered for a sidebar. */
export interface CollectionNavigation {
  readonly collection: string
  /** In a collection with versions, the version of the content it arranges. */
  readonly contentVersion?: string
  readonly locale: string
  /** The locales arranged, the one asked for first, when it falls back to others. */
  readonly locales?: readonly string[]
  /** In their order; the group named `null`, of entries with no group, comes last. */
  readonly groups: readonly NavigationGroup[]
}

/** What a menu is read in: the locale, the site's default when not set, and the version of the content. */
export interface MenuOptions extends ContentVersionOption {
  readonly locale?: string
}

/** What `describeSite` answers: the site's locales, collections and their rules. */
export type SiteDescription = Awaited<ReturnType<HollwareReader['describeSite']>>['site']

/**
 * The versions of the content of a collection that readers see, in their order, and the aliases
 * that name them (`stable` is the default): what a version selector lists, and what tells an old
 * version's page to show a banner.
 */
export type ContentVersions = NonNullable<SiteDescription['collections'][number]['contentVersions']>

/** The read side of one Hollware site, for any code that turns a `Request` into data. */
export interface Hollware {
  /**
   * The entry in its locale, with its Comark document, or `undefined` when it is not published
   * (in a preview, when the preview does not show it).
   */
  getEntry(
    collection: string,
    locale: string,
    slug: string,
    options?: GetEntryOptions,
  ): Promise<EntryAnswer | undefined>
  /**
   * The entry a path of the site names, by the routes of its collections, with `getEntry`'s
   * options: the one route a site needs for a nested collection, whose paths have any number of
   * slugs. A path the entry had answers `redirect` with the path it has now.
   */
  getPage(path: string, options?: GetEntryOptions): Promise<PageAnswer>
  /** The published entries of a collection, newest first. */
  listEntries(collection: string, options?: ListEntriesOptions): Promise<EntryPage>
  /** The published entries of a translation group of a collection, one per locale. */
  getTranslations(
    collection: string,
    group: string,
    options?: ContentVersionOption,
  ): Promise<Translation[]>
  /**
   * The published entries of a collection, grouped and ordered as its navigation says: by the
   * group field, then the order field, then the title. At most 1,000 of them.
   */
  getNavigation(collection: string, options?: NavigationOptions): Promise<CollectionNavigation>
  /**
   * The menu `name` as a reader of the locale follows it, nested, each link to an entry at the
   * path the entry has now; `undefined` when the site has no such menu (in a preview, when the
   * ChangeSet does not set it). Its `tags` purge it from a cache.
   */
  getMenu(name: string, options?: MenuOptions): Promise<SiteMenu | undefined>
  /** The published entries that match a query, best first: full text, by meaning, or both. */
  search(query: string, options?: SearchOptions): Promise<SearchPage>
  /** The site: its locales, its collections, their routes and their schemas. */
  describeSite(): Promise<SiteDescription>
  /** The public versions of the content of a collection, or `undefined` when it has none. */
  getContentVersions(collection: string): Promise<ContentVersions | undefined>
  /**
   * Where an entry that moved is now, for the slug it had: its slug and path, for a 301 from the
   * old path; `undefined` when nothing moved from there. Read it when `getEntry` finds nothing.
   */
  redirectFor(
    collection: string,
    locale: string,
    slug: string,
    options?: ContentVersionOption,
  ): Promise<{ readonly slug: string; readonly path: string | null } | undefined>
  /**
   * The reads for one request: in the candidate of a ChangeSet when its cookie holds the session
   * of a preview and `preview` gives the binding, each answer `preview: true`, and a session that
   * no longer holds an `invalid_preview` error (`previewHeaders(request, error)` ends it); the
   * published site otherwise.
   */
  forRequest(request: Request): Hollware
}

function versionOf(options: ContentVersionOption): ContentVersionOption {
  return options.contentVersion === undefined ? {} : { contentVersion: options.contentVersion }
}

function readerOf(options: ReaderOptions): HollwareReader {
  if ('reader' in options) {
    return typeof options.reader === 'function' ? options.reader() : options.reader
  }
  return createClient({ url: options.url, token: options.token, fetch: options.fetch })
}

interface SummaryFields {
  readonly id: string
  readonly collection: string
  readonly contentVersion?: string
  readonly locale: string
  readonly slug: string
  readonly parent: string | null
  readonly slugPath: string
  readonly path?: string | null
  readonly translationGroup: string | null
  readonly frontmatter: Record<string, unknown>
  readonly tags: readonly string[]
  readonly publishedAt: string | null
  readonly updatedAt: string
  readonly images?: Readonly<Record<string, PageImage>>
}

function summaryOf(entry: SummaryFields): PageSummary {
  return {
    id: entry.id,
    collection: entry.collection,
    ...(entry.contentVersion === undefined ? {} : { contentVersion: entry.contentVersion }),
    locale: entry.locale,
    slug: entry.slug,
    parent: entry.parent,
    slugPath: entry.slugPath,
    path: entry.path ?? null,
    translationGroup: entry.translationGroup,
    frontmatter: entry.frontmatter,
    tags: entry.tags,
    publishedAt: entry.publishedAt,
    updatedAt: entry.updatedAt,
    ...(entry.images === undefined ? {} : { images: entry.images }),
  }
}

/**
 * The read side of a Hollware site for any app that renders on a server, whatever its framework: a React Router
 * loader, a Next.js Server Component, a TanStack Start server function. It reads published
 * content, through a service binding or over HTTP, and it never runs in the browser: a loader's
 * data goes there, and `PageEntry` holds only what a reader sees.
 *
 * ```ts
 * const hollware = createHollware({ site: 'my-site', reader: () => hollwareBinding(env.HOLLWARE) })
 * const answer = await hollware.forRequest(request).getEntry('blog', 'en', slug)
 * ```
 */
export function createHollware(options: HollwareOptions): Hollware {
  return hollwareOf(options, false)
}

function hollwareOf(options: HollwareOptions, candidate: boolean): Hollware {
  const { site } = options
  const hollware: Hollware = {
    forRequest(request) {
      const session = previewSessionOf(request)
      if (session === undefined || options.preview === undefined) return hollware
      const { preview } = options
      const scope = { site, session, origin: new URL(request.url).origin }
      return hollwareOf(
        {
          site,
          reader: () => candidateReader(typeof preview === 'function' ? preview() : preview, scope),
        },
        true,
      )
    },
    async getPage(path, getOptions = {}) {
      const reader = readerOf(options)
      const resolved = await (getOptions.fallback === undefined
        ? reader.resolvePath(site, path)
        : reader.resolvePath(site, path, { fallback: getOptions.fallback }))
      if (resolved.outcome === 'not_found') {
        return {
          outcome: 'not_found',
          ...versionOf(resolved),
          ...(resolved.alternates === undefined ? {} : { alternates: resolved.alternates }),
        }
      }
      if (resolved.outcome === 'redirect') {
        return {
          outcome: 'redirect',
          path: resolved.path,
          ...(resolved.permanent === false ? { permanent: false } : {}),
        }
      }
      const answer = await hollware.getEntry(resolved.collection, resolved.locale, resolved.slug, {
        ...getOptions,
        ...versionOf(resolved),
      })
      if (answer === undefined) return { outcome: 'not_found' }
      return {
        outcome: 'ok',
        ...answer,
        ...(resolved.fallbackFor === undefined ? {} : { fallbackFor: resolved.fallbackFor }),
      }
    },
    async getEntry(collection, locale, slug, getOptions = {}) {
      const answer = await readerOf(options).getEntry(site, collection, slug, locale, {
        ...versionOf(getOptions),
        formats: ['document'],
        ...(getOptions.references === true ? { references: true } : {}),
        ...(getOptions.fields === undefined ? {} : { fields: getOptions.fields }),
        ...(getOptions.sections === undefined ? {} : { sections: getOptions.sections }),
        ...(getOptions.outline === true ? { outline: true } : {}),
        ...(getOptions.layout === true ? { layout: true } : {}),
        ...(getOptions.blocks === true ? { blocks: true } : {}),
        ...(getOptions.fallback === undefined ? {} : { fallback: getOptions.fallback }),
      })
      if (answer.outcome === 'not_found' || answer.entry === undefined) return undefined
      const { document, sections, schemaVersion } = answer.entry
      return {
        entry: {
          ...summaryOf(answer.entry),
          ...(document === undefined ? {} : { document }),
        },
        preview: candidate,
        ...(answer.ancestors === undefined ? {} : { ancestors: answer.ancestors }),
        ...(sections === undefined
          ? {}
          : {
              sections: sections.map(({ id, heading, level, anchor }) => ({
                id,
                heading,
                level,
                anchor,
              })),
            }),
        ...(answer.release === undefined ? {} : { release: answer.release }),
        ...(answer.layout === undefined ? {} : { layout: answer.layout as EntryLayout | null }),
        ...(answer.blocks === undefined ? {} : { blocks: answer.blocks }),
        ...(schemaVersion === undefined ? {} : { schemaVersion }),
        ...(answer.alternates === undefined ? {} : { alternates: answer.alternates }),
        ...(answer.indexing === undefined ? {} : { indexing: answer.indexing }),
        ...(answer.fallbackFor === undefined ? {} : { fallbackFor: answer.fallbackFor }),
        ...(answer.references === undefined
          ? {}
          : {
              references: Object.fromEntries(
                Object.entries(answer.references).map(([field, named]) => [
                  field,
                  named.map(summaryOf),
                ]),
              ),
            }),
      }
    },
    async listEntries(collection, listOptions = {}) {
      const page = await readerOf(options).listEntries(site, collection, listOptions)
      return {
        entries: page.entries.map(summaryOf),
        nextCursor: page.nextCursor,
        ...(page.locales === undefined ? {} : { locales: page.locales }),
      }
    },
    async getTranslations(collection, group, translationOptions = {}) {
      const answer = await readerOf(options).getTranslations(
        site,
        collection,
        group,
        versionOf(translationOptions),
      )
      return (answer.entries ?? []).map((entry) => ({
        locale: entry.locale,
        slug: entry.slug,
        path: entry.path ?? null,
      }))
    },
    async getNavigation(collection, navigationOptions = {}) {
      const answer = await readerOf(options).getNavigation(site, collection, navigationOptions)
      return {
        collection: answer.collection,
        ...versionOf(answer),
        locale: answer.locale,
        ...(answer.locales === undefined ? {} : { locales: answer.locales }),
        groups: answer.groups,
      }
    },
    async getMenu(name, menuOptions = {}) {
      const answer = await readerOf(options).getMenu(site, name, menuOptions)
      return answer.outcome === 'ok' ? answer : undefined
    },
    async search(query, searchOptions = {}) {
      const answer = await readerOf(options).search(site, query, searchOptions)
      return {
        mode: answer.mode,
        results: answer.results.map((result) => ({
          entry: summaryOf(result.entry),
          snippet: result.snippet,
          score: result.score,
          ...(result.passage === undefined ? {} : { passage: result.passage }),
        })),
      }
    },
    async redirectFor(collection, locale, slug, redirectOptions = {}) {
      const reader = readerOf(options)
      let cursor: string | undefined
      do {
        const page = await reader.listRedirects(site, {
          collection,
          ...versionOf(redirectOptions),
          locale,
          limit: 500,
          ...(cursor === undefined ? {} : { cursor }),
        })
        const found = page.redirects.find((redirect) => redirect.from === slug)
        if (found !== undefined) return { slug: found.to, path: found.toPath }
        cursor = page.nextCursor ?? undefined
      } while (cursor !== undefined)
      return undefined
    },
    async describeSite() {
      return (await readerOf(options).describeSite(site)).site
    },
    async getContentVersions(collection) {
      const described = (await readerOf(options).describeSite(site)).site
      return described.collections.find((one) => one.name === collection)?.contentVersions
    },
  }
  return hollware
}
