import {
  candidateReader,
  createClient,
  createHollware,
  HollwareClientError,
  type HollwarePreviewReader,
  type CollectionNavigation,
  type ContentVersionAlternate,
  type EntryBlock,
  type HollwareReader,
  type GetEntryOptions,
  type PageAncestor,
  type PageImage,
  type PageSection,
} from '@hollware/client'

/** What names the collection to read: one collection of a site, in one locale. */
export interface SourceOptions {
  /** The key of the site in the Hollware config. */
  readonly site: string
  /** The collection to read, such as `blog`. */
  readonly collection: string
  /** The locale to read: an entry's id is its slug in this locale. */
  readonly locale: string
  /** The version of the content to read, by its key or an alias; stable when absent. */
  readonly contentVersion?: string
  /**
   * When the locale has none, the entries of the locales it falls back to, as the site's
   * `localeFallbacks` say; `false` reads the locale alone. On by default.
   */
  readonly fallback?: boolean
  /**
   * Also the id Hollware keeps for each block of an entry's body, so that `HollwareContent.astro`
   * renders each block with `data-hw-block`, its id.
   */
  readonly blocks?: boolean
}

/** Where to read from: a reader (a service binding is one), or a Hollware URL and a read token. */
export type ReaderOptions =
  | {
      /**
       * A service binding to the `Hollware` entrypoint, or a function that gives it: a live
       * collection reads at request time, when the binding exists, so it passes
       * `() => env.HOLLWARE`.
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

/** The preview of a ChangeSet a visitor is in: what `hollwarePreview` puts on `Astro.locals`. */
export interface ChangesetPreview {
  readonly session: string
  readonly origin: string
}

/** The binding of previews of ChangeSets, for a live collection that reads them. */
export interface PreviewOptions {
  /**
   * A service binding to the `HollwarePreview` entrypoint, or a function that gives it
   * (`() => hollwarePreviewBinding(env.HOLLWARE_PREVIEW)`): with it, a filter with `changeset`
   * reads the candidate of the ChangeSet of that preview.
   */
  readonly preview?: HollwarePreviewReader | (() => HollwarePreviewReader)
}

/** A published entry as the content layer takes it. */
export interface SourceEntry {
  /**
   * Astro's id: the slug, or in a nested collection the slugs of its ancestors and its own joined
   * by `/`, for a `[...path]` route. Unique within the locale.
   */
  readonly id: string
  /** In a nested collection, the slug of its parent; `null` at the root and in a flat one. */
  readonly parent: string | null
  /** In a nested collection, its ancestors from the root down: only an entry read alone has them. */
  readonly ancestors?: readonly PageAncestor[]
  /** The frontmatter of the entry. */
  readonly data: Record<string, unknown>
  /** The HTML Hollware renders from the Markdown: only an entry read alone has it. */
  readonly html?: string
  /** The Comark document, for `HollwareContent.astro`: only an entry read alone has it. */
  readonly document?: unknown
  /** With `blocks`, each block of its body with the id Hollware keeps for it: only an entry read alone has them. */
  readonly blocks?: readonly EntryBlock[]
  /** The images its frontmatter names, by URL, with their size, alt and `srcset`. */
  readonly images?: Readonly<Record<string, PageImage>>
  /** When the entry last changed, as an ISO date. */
  readonly updatedAt: string
  /** In a collection with versions, the same page in its other public versions: only an entry read alone has them. */
  readonly alternates?: readonly ContentVersionAlternate[]
  /** In a collection with versions, whether search engines may index its version. */
  readonly indexing?: 'index' | 'noindex'
  /** The locale of the loader, when it has no such entry and this one is of a locale it falls back to. */
  readonly fallbackFor?: string
}

/** The same entry in another locale. */
export interface Translation {
  readonly locale: string
  readonly slug: string
  /** Its public path, for an hreflang link; `null` when the collection has no route there. */
  readonly path: string | null
}

/** What a read of one entry narrows to: some fields of its frontmatter, some sections of its body. */
export type EntryParts = Pick<GetEntryOptions, 'fields' | 'sections'>

/** What a listing narrows to. */
export interface ListOptions {
  readonly tag?: string
  /** The most entries to return; all of them when not set. */
  readonly limit?: number
}

export interface Source {
  list(options?: ListOptions): Promise<SourceEntry[]>
  /**
   * The entry with this id (its slug, or the path of slugs of a nested entry: the last slug names
   * it) and its HTML, or `undefined` when it is not published. Its `id` is where it is now, so a
   * page asked for an older path redirects to it. With `parts`, its data, HTML and document hold
   * those fields and sections alone.
   */
  get(id: string, parts?: EntryParts): Promise<SourceEntry | undefined>
  /** The sections of the body of the entry with this id, or `undefined` when it is not published. */
  outline(id: string): Promise<readonly PageSection[] | undefined>
  translations(group: string): Promise<Translation[]>
  /** The published entries of the locale, grouped and ordered as the collection's navigation says. */
  navigation(): Promise<CollectionNavigation>
}

const PAGE = 100

function readerOf(options: ReaderOptions): HollwareReader {
  if ('reader' in options) {
    return typeof options.reader === 'function' ? options.reader() : options.reader
  }
  return createClient({ url: options.url, token: options.token, fetch: options.fetch })
}

export function scopedReader(
  options: Pick<SourceOptions, 'site'> & ReaderOptions & PreviewOptions,
  changeset: ChangesetPreview | undefined,
): HollwareReader {
  const { preview } = options
  if (changeset === undefined || preview === undefined) return readerOf(options)
  return candidateReader(typeof preview === 'function' ? preview() : preview, {
    site: options.site,
    ...changeset,
  })
}

function slugOf(id: string): string {
  return (
    id
      .split('/')
      .filter((segment) => segment !== '')
      .at(-1) ?? id
  )
}

export function createSource(
  options: SourceOptions & ReaderOptions & PreviewOptions,
  changeset?: ChangesetPreview,
): Source {
  const { site, collection, locale } = options
  const version =
    options.contentVersion === undefined ? {} : { contentVersion: options.contentVersion }
  const reading = {
    ...version,
    ...(options.fallback === undefined ? {} : { fallback: options.fallback }),
  }
  const reader = () => scopedReader(options, changeset)
  return {
    async list(listOptions = {}) {
      const listing = reader()
      const found: SourceEntry[] = []
      let cursor: string | undefined
      do {
        const remaining = listOptions.limit === undefined ? PAGE : listOptions.limit - found.length
        if (remaining <= 0) break
        const page = await listing.listEntries(site, collection, {
          ...reading,
          locale,
          tag: listOptions.tag,
          limit: Math.min(PAGE, remaining),
          cursor,
        })
        for (const entry of page.entries) {
          found.push({
            id: entry.slugPath,
            parent: entry.parent,
            data: entry.frontmatter,
            updatedAt: entry.updatedAt,
            ...(entry.images === undefined ? {} : { images: entry.images }),
          })
        }
        cursor = page.nextCursor ?? undefined
      } while (cursor !== undefined)
      return found
    },
    async get(id, parts = {}) {
      const answer = await reader().getEntry(site, collection, slugOf(id), locale, {
        ...reading,
        formats: ['html', 'document'],
        ...(options.blocks === true ? { blocks: true } : {}),
        ...(parts.fields === undefined ? {} : { fields: parts.fields }),
        ...(parts.sections === undefined ? {} : { sections: parts.sections }),
      })
      if (answer.outcome === 'not_found' || answer.entry === undefined) return undefined
      return {
        id: answer.entry.slugPath,
        parent: answer.entry.parent,
        ...(answer.ancestors === undefined ? {} : { ancestors: answer.ancestors }),
        data: answer.entry.frontmatter,
        html: answer.entry.html ?? '',
        updatedAt: answer.entry.updatedAt,
        ...(answer.entry.document === undefined ? {} : { document: answer.entry.document }),
        ...(options.blocks === true && answer.blocks !== undefined
          ? { blocks: answer.blocks }
          : {}),
        ...(answer.entry.images === undefined ? {} : { images: answer.entry.images }),
        ...(answer.alternates === undefined ? {} : { alternates: answer.alternates }),
        ...(answer.indexing === undefined ? {} : { indexing: answer.indexing }),
        ...(answer.fallbackFor === undefined ? {} : { fallbackFor: answer.fallbackFor }),
      }
    },
    async outline(id) {
      const answer = await createHollware({ site, reader: reader() }).getEntry(
        collection,
        locale,
        slugOf(id),
        { ...reading, outline: true },
      )
      return answer?.sections
    },
    async translations(group) {
      const answer = await reader().getTranslations(site, collection, group, version)
      return (answer.entries ?? []).map((entry) => ({
        locale: entry.locale,
        slug: entry.slug,
        path: entry.path ?? null,
      }))
    },
    async navigation() {
      const answer = await reader().getNavigation(site, collection, { ...reading, locale })
      return {
        collection: answer.collection,
        ...(answer.contentVersion === undefined ? {} : { contentVersion: answer.contentVersion }),
        locale: answer.locale,
        groups: answer.groups,
      }
    },
  }
}

export function asError(error: unknown): Error {
  if (error instanceof HollwareClientError) {
    return new Error(`Hollware answered ${error.status} (${error.code}): ${error.message}`, {
      cause: error,
    })
  }
  return error instanceof Error ? error : new Error(String(error))
}
