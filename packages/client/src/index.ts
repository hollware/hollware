import type {
  describeSite,
  EntryOrder,
  FieldFilter,
  getEntry,
  getTranslations,
  listEntries,
  listRedirects,
  MenuAnswer,
  Navigation,
  ResolvedPath,
  search,
} from '@hollware/core'
import type * as z from 'zod'
import type { HollwarePreviewReader, PreviewScope } from './changeset-preview.ts'

export {
  flattenNavigation,
  signWebhook,
  trailOf,
  verifyWebhook,
  type ContentVersionAlternate,
  type EntryBlock,
  type EntryLayout,
  type EntryOrder,
  type FieldFilter,
  type LayoutImage,
  type LayoutNode,
  type LayoutSlot,
  type LayoutUnresolvedReason,
  type MenuAnswer,
  type Navigation,
  type NavigationEntry,
  type NavigationGroup,
  type ResolvedPath,
  type SiteMenu,
  type SiteMenuEntry,
  type SiteMenuItem,
  type WebhookCheck,
} from '@hollware/core'
export { blockIdMarker, withBlockIds, type BlockIdContext } from './blocks.ts'
export { isPreviewRefusal, isSecureRequest } from './preview.ts'
export { layoutAttributes, layoutTag, layoutTree, type LayoutTreeNode } from './layout.ts'

export {
  createHollware,
  imageOf,
  type CollectionNavigation,
  type ContentVersions,
  type EntryAnswer,
  type EntryPage,
  type GetEntryOptions,
  type Hollware,
  type HollwareOptions,
  type ImageAttributes,
  type ListEntriesOptions,
  type MenuOptions,
  type NavigationOptions,
  type PageAncestor,
  type PageAnswer,
  type PageDocument,
  type PageEntry,
  type PageImage,
  type PageSection,
  type PageSummary,
  type ReaderOptions,
  type SearchOptions,
  type SearchPage,
  type SiteDescription,
  type Translation,
} from './hollware.ts'
export {
  hollwareAgentBindingClient,
  hollwareAgentClient,
  type AgentClientOptions,
} from './agent.ts'
export {
  verifyAgentEvent,
  type AgentDelivery,
  type AgentGrant,
  type HollwareAgentRpc,
} from '@hollware/core'
export {
  createOpsClient,
  type OperationInput,
  type OperationOutput,
  type OpsBinding,
  type OpsClient,
  type OpsClientOptions,
  type RunOptions,
} from './ops.ts'
export {
  candidateReader,
  changesetPreviewResponse,
  clearedSessionCookie,
  hollwarePreviewBinding,
  isPreviewTicket,
  LOCAL_PREVIEW_COOKIE,
  embeddedPreviewSession,
  previewSessionOf,
  type HollwarePreviewReader,
  type PreviewScope,
  type PreviewSession,
} from './changeset-preview.ts'
export { isPreviewRequest, previewHeaders } from './preview-request.ts'

export const name = '@hollware/client'

type Output<Spec extends { output: z.ZodType }> = z.output<Spec['output']>

export type Format = 'markdown' | 'document' | 'html'

/** How a search is made: by its words, by meaning, or both merged. */
export type SearchMode = 'fulltext' | 'semantic' | 'hybrid'

/** The version of the content a read is of, by its key or an alias; stable when absent. */
export interface ContentVersionOption {
  readonly contentVersion?: string
}

/** What `listEntries` narrows a page to. */
export interface ListOptions extends ContentVersionOption {
  readonly locale?: string
  readonly tag?: string
  readonly limit?: number
  readonly cursor?: string
  /** Only the entries whose indexed fields match, every condition at once. */
  readonly where?: Readonly<Record<string, FieldFilter>>
  /** An indexed field to order by, in place of the newest first; entries without it are left out. */
  readonly orderBy?: EntryOrder
  /**
   * After the entries of the locale, those of the locales it falls back to, each left out when an
   * earlier locale has its translation, with `locales`; `false` lists the locale alone. On by default.
   */
  readonly fallback?: boolean
}

/** Whether a read takes in the locales the locale falls back to; on by default. */
export interface FallbackOption {
  readonly fallback?: boolean
}

/** What `getEntry` reads of an entry. */
export interface EntryOptions extends ContentVersionOption {
  readonly formats?: readonly Format[]
  readonly related?: boolean
  /** Also the published entries the reference rules of the collection name, by field. */
  readonly references?: boolean
  /** Only these fields of the frontmatter; `markdown` is then the body alone. */
  readonly fields?: readonly string[]
  /**
   * Only these sections of the body, by the ids `outline` gave, in the order of the body: an id
   * the revision has not is an `unknown_section` error.
   */
  readonly sections?: readonly string[]
  /** The sections of the body (id, heading, level, anchor and hash) and no body. */
  readonly outline?: boolean
  /** Also `layout`: the recipe of the entry, resolved for it; `null` when its collection has none. */
  readonly layout?: boolean
  /** Also `blocks`: each block of the body, in order, with the id Hollware keeps for it. */
  readonly blocks?: boolean
  /**
   * When the locale has no entry of the slug, the entry of the first locale it falls back to that
   * has one, with `fallbackFor`; `false` reads the locale alone. On by default.
   */
  readonly fallback?: boolean
}

/** How `resolvePath` reads a path. */
export interface ResolveOptions {
  /**
   * When the locale of the path has no entry there, the entry of the first locale it falls back
   * to that has one, with `fallbackFor`; a redirect of the locale comes first. On by default.
   */
  readonly fallback?: boolean
}

/**
 * What a site reads from Hollware: the published content, through the nine read methods. A
 * service binding to a Hollware Worker already has this shape; `createClient` gives the same over
 * HTTP, so a site can move from one transport to the other without changing a call.
 */
export interface HollwareReader {
  getEntry(
    site: string,
    collection: string,
    slug: string,
    locale: string,
    options?: EntryOptions,
  ): Promise<Output<typeof getEntry>>
  listEntries(
    site: string,
    collection: string,
    options?: ListOptions,
  ): Promise<Output<typeof listEntries>>
  getTranslations(
    site: string,
    collection: string,
    translationGroup: string,
    options?: ContentVersionOption,
  ): Promise<Output<typeof getTranslations>>
  /**
   * The published entries of a collection in a locale (the site's default when absent), grouped
   * and ordered as the collection's navigation says, for a sidebar: at most 1,000 of them.
   */
  getNavigation(
    site: string,
    collection: string,
    options?: ContentVersionOption & FallbackOption & { readonly locale?: string },
  ): Promise<Navigation>
  /**
   * The published entry a path of the site names, by the routes of its collections: its
   * collection, locale and slug, to read with `getEntry`. A path the entry had (an old slug, or the
   * old place of it or of an ancestor) answers `redirect` with the path it has now.
   */
  resolvePath(site: string, path: string, options?: ResolveOptions): Promise<ResolvedPath>
  /**
   * The menu `name` as a reader of a locale (the site's default when absent) follows it, nested,
   * each link to an entry at the path the entry has now; `tags` purge it from a cache.
   */
  getMenu(
    site: string,
    name: string,
    options?: ContentVersionOption & { readonly locale?: string },
  ): Promise<MenuAnswer>
  describeSite(site: string): Promise<Output<typeof describeSite>>
  /** The published entries that match `query`, best first: by its words, by meaning, or both. */
  search(
    site: string,
    query: string,
    options?: ContentVersionOption &
      FallbackOption & {
        readonly collection?: string
        readonly locale?: string
        readonly limit?: number
        readonly mode?: SearchMode
        /** Also the section each result matched, with its heading and the URL of the entry. */
        readonly passages?: boolean
        /** The least score a match by meaning must reach, 0 to 1. */
        readonly minScore?: number
      },
  ): Promise<Output<typeof search>>
  /** The old paths of entries that moved, and where each goes now: what a site answers with a 301. */
  listRedirects(
    site: string,
    options?: ContentVersionOption & {
      readonly collection?: string
      readonly locale?: string
      readonly limit?: number
      readonly cursor?: string
    },
  ): Promise<Output<typeof listRedirects>>
}

export type ClientOptions =
  | { readonly binding: HollwareReader }
  | {
      readonly url: string
      readonly token: string
      /** `fetch`, when not the global one. */
      readonly fetch?: (request: Request) => Promise<Response>
    }

/** An answer of the HTTP read API that is no result: its code, message and fix. */
export class HollwareClientError extends Error {
  readonly status: number
  readonly code: string
  readonly fix: string | null

  constructor(status: number, code: string, message: string, fix: string | null) {
    super(message)
    this.name = 'HollwareClientError'
    this.status = status
    this.code = code
    this.fix = fix
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Shape = Readonly<Record<string, Readonly<Record<string, 'array' | 'object' | 'string'>>>>

const SHAPES = {
  getEntry: { ok: { entry: 'object' }, not_found: {} },
  listEntries: { ok: { entries: 'array' } },
  getTranslations: { ok: { entries: 'array' }, not_found: {} },
  getNavigation: { ok: { collection: 'string', locale: 'string', groups: 'array' } },
  resolvePath: {
    ok: { collection: 'string', locale: 'string', slug: 'string', path: 'string' },
    redirect: { collection: 'string', locale: 'string', slug: 'string', path: 'string' },
    not_found: {},
  },
  getMenu: {
    ok: { name: 'string', locale: 'string', items: 'array', tags: 'array' },
    not_found: {},
  },
  describeSite: { ok: { site: 'object' } },
  search: { ok: { results: 'array' } },
  listRedirects: { ok: { redirects: 'array' } },
} as const satisfies Readonly<Record<keyof HollwareReader, Shape>>

function fits(body: Record<string, unknown>, shape: Shape): boolean {
  const fields = shape[String(body['outcome'])]
  if (fields === undefined) return false
  return Object.entries(fields).every(([key, kind]) => {
    const value = body[key]
    return kind === 'array'
      ? Array.isArray(value)
      : kind === 'object'
        ? isRecord(value)
        : typeof value === kind
  })
}

function fallbackOf(fallback: boolean | undefined): string | undefined {
  return fallback === undefined ? undefined : String(fallback)
}

function httpReader(
  url: string,
  token: string,
  send: (request: Request) => Promise<Response>,
  scope: Readonly<Record<string, string>> = {},
) {
  const base = withoutTrailingSlashes(url)
  async function get(
    path: string,
    shape: Shape,
    query: Record<string, string | undefined> = {},
  ): Promise<unknown> {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, value)
    }
    const search = params.toString()
    const response = await send(
      new Request(`${base}/v1/${path}${search === '' ? '' : `?${search}`}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...scope,
        },
      }),
    )
    const body: unknown = await response.json().catch(() => null)
    if (response.status === 200 || response.status === 404) {
      if (isRecord(body) && typeof body['outcome'] === 'string') {
        if (fits(body, shape)) return body
        throw new HollwareClientError(
          response.status,
          'invalid_response',
          `Hollware answered ${path} with a body this client does not know.`,
          'Use a version of @hollware/client that matches the version of the Hollware it reads.',
        )
      }
    }
    const field = (key: string) =>
      isRecord(body) && typeof body[key] === 'string' ? body[key] : null
    throw new HollwareClientError(
      response.status,
      field('code') ?? 'http_error',
      field('message') ?? `Hollware answered ${response.status}`,
      field('fix'),
    )
  }
  const segment = encodeURIComponent
  const reader = {
    getEntry: (
      _site: string,
      collection: string,
      slug: string,
      locale: string,
      options?: EntryOptions,
    ) =>
      get(`${segment(collection)}/${segment(locale)}/${segment(slug)}`, SHAPES.getEntry, {
        contentVersion: options?.contentVersion,
        formats: options?.formats?.join(','),
        related: options?.related === true ? 'true' : undefined,
        references: options?.references === true ? 'true' : undefined,
        fields: options?.fields?.join(','),
        sections: options?.sections?.join(','),
        outline: options?.outline === true ? 'true' : undefined,
        layout: options?.layout === true ? 'true' : undefined,
        blocks: options?.blocks === true ? 'true' : undefined,
        fallback: fallbackOf(options?.fallback),
      }),
    listEntries: (_site: string, collection: string, options: ListOptions = {}) =>
      get(segment(collection), SHAPES.listEntries, {
        contentVersion: options.contentVersion,
        locale: options.locale,
        tag: options.tag,
        limit: options.limit === undefined ? undefined : String(options.limit),
        cursor: options.cursor,
        where: options.where === undefined ? undefined : JSON.stringify(options.where),
        orderBy: options.orderBy?.field,
        direction: options.orderBy?.direction,
        fallback: fallbackOf(options.fallback),
      }),
    getTranslations: (
      _site: string,
      collection: string,
      group: string,
      options: ContentVersionOption = {},
    ) =>
      get(`${segment(collection)}/translations/${segment(group)}`, SHAPES.getTranslations, {
        contentVersion: options.contentVersion,
      }),
    getNavigation: (
      _site: string,
      collection: string,
      options: ContentVersionOption & FallbackOption & { locale?: string } = {},
    ) =>
      get(`${segment(collection)}/navigation`, SHAPES.getNavigation, {
        contentVersion: options.contentVersion,
        locale: options.locale,
        fallback: fallbackOf(options.fallback),
      }),
    resolvePath: (_site: string, path: string, options: ResolveOptions = {}) =>
      get('resolve', SHAPES.resolvePath, { path, fallback: fallbackOf(options.fallback) }),
    getMenu: (
      _site: string,
      name: string,
      options: ContentVersionOption & { locale?: string } = {},
    ) =>
      get(`site/menus/${segment(name)}`, SHAPES.getMenu, {
        locale: options.locale,
        contentVersion: options.contentVersion,
      }),
    describeSite: (_site: string) => get('site', SHAPES.describeSite),
    search: (
      _site: string,
      query: string,
      options: ContentVersionOption &
        FallbackOption & {
          collection?: string
          locale?: string
          limit?: number
          mode?: SearchMode
          passages?: boolean
          minScore?: number
        } = {},
    ) =>
      get('search', SHAPES.search, {
        q: query,
        collection: options.collection,
        contentVersion: options.contentVersion,
        locale: options.locale,
        limit: options.limit === undefined ? undefined : String(options.limit),
        mode: options.mode,
        passages: options.passages === true ? 'true' : undefined,
        minScore: options.minScore === undefined ? undefined : String(options.minScore),
        fallback: fallbackOf(options.fallback),
      }),
    listRedirects: (
      _site: string,
      options: ContentVersionOption & {
        collection?: string
        locale?: string
        limit?: number
        cursor?: string
      } = {},
    ) =>
      get('redirects', SHAPES.listRedirects, {
        collection: options.collection,
        contentVersion: options.contentVersion,
        locale: options.locale,
        limit: options.limit === undefined ? undefined : String(options.limit),
        cursor: options.cursor,
      }),
  }
  return reader
}

/**
 * A reader of a Hollware: over a service binding, which needs no network and no token, or over
 * HTTP, through the read API at `<url>/v1`. A token is of one site: the `site` argument of the
 * HTTP reader is that site's key.
 */
export function createClient(options: ClientOptions): HollwareReader {
  if ('binding' in options) return options.binding
  const send = options.fetch ?? ((request: Request) => fetch(request))
  return readerOver(httpReader(options.url, options.token, send))
}

function readerOver(reader: ReturnType<typeof httpReader>): HollwareReader {
  return {
    getEntry: async (...args) => narrow(await reader.getEntry(...args)),
    listEntries: async (...args) => narrow(await reader.listEntries(...args)),
    getTranslations: async (...args) => narrow(await reader.getTranslations(...args)),
    getNavigation: async (...args) => narrow(await reader.getNavigation(...args)),
    resolvePath: async (...args) => narrow(await reader.resolvePath(...args)),
    getMenu: async (...args) => narrow(await reader.getMenu(...args)),
    describeSite: async (...args) => narrow(await reader.describeSite(...args)),
    search: async (...args) => narrow(await reader.search(...args)),
    listRedirects: async (...args) => narrow(await reader.listRedirects(...args)),
  }
}

/** What `createPreviewClient` takes: the url of the Hollware and a read token of the site. */
export interface PreviewClientOptions {
  readonly url: string
  readonly token: string
  /** `fetch`, when not the global one. */
  readonly fetch?: (request: Request) => Promise<Response>
}

/**
 * The reads of previews over the HTTP read API, for a site that reads Hollware over HTTP:
 * `redeem` posts the ticket of a preview link to `/v1/preview/redeem`, and each read sends the
 * session and its origin in `hollware-preview-session` and `hollware-preview-origin`. Give it to
 * `createHollware` as `preview`, as a binding to `HollwarePreview` is given.
 */
export function createPreviewClient(options: PreviewClientOptions): HollwarePreviewReader {
  const send = options.fetch ?? ((request: Request) => fetch(request))
  const over = (scope: PreviewScope) =>
    readerOver(
      httpReader(options.url, options.token, send, {
        'hollware-preview-session': scope.session,
        'hollware-preview-origin': scope.origin,
      }),
    )
  return {
    redeem: async (_site, ticket, origin) => {
      const response = await send(
        new Request(`${withoutTrailingSlashes(options.url)}/v1/preview/redeem`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.token}`,
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ ticket, origin }),
        }),
      )
      const body: unknown = await response.json().catch(() => null)
      const field = (key: string) =>
        isRecord(body) && typeof body[key] === 'string' ? body[key] : null
      const session = field('session')
      const expiresAt = field('expiresAt')
      if (response.status === 200 && session !== null && expiresAt !== null) {
        return { session, expiresAt, changeset: field('changeset'), entry: field('entry') }
      }
      throw new HollwareClientError(
        response.status,
        field('code') ?? 'http_error',
        field('message') ?? `Hollware answered ${response.status}`,
        field('fix'),
      )
    },
    getEntry: (scope, ...rest) => over(scope).getEntry(scope.site, ...rest),
    listEntries: (scope, ...rest) => over(scope).listEntries(scope.site, ...rest),
    getTranslations: (scope, ...rest) => over(scope).getTranslations(scope.site, ...rest),
    getNavigation: (scope, ...rest) => over(scope).getNavigation(scope.site, ...rest),
    resolvePath: (scope, ...rest) => over(scope).resolvePath(scope.site, ...rest),
    getMenu: (scope, ...rest) => over(scope).getMenu(scope.site, ...rest),
    describeSite: (scope) => over(scope).describeSite(scope.site),
    search: (scope, ...rest) => over(scope).search(scope.site, ...rest),
    listRedirects: (scope, ...rest) => over(scope).listRedirects(scope.site, ...rest),
  }
}

function narrow<T>(body: unknown): T {
  return body as T
}

function isReader(value: unknown): value is HollwareReader {
  return typeof value === 'object' && value !== null && 'getEntry' in value
}

/**
 * A service binding to the `Hollware` entrypoint as a reader. `wrangler types` cannot see across
 * Workers, so the binding comes typed as `Service`: this checks it is there, and gives the
 * mistake a name when it is not. `@hollware/astro`, `@hollware/react` and `@hollware/vue` re-export it.
 */
export function hollwareBinding(binding: unknown, name = 'HOLLWARE'): HollwareReader {
  if (isReader(binding)) return binding
  throw new Error(
    `Hollware: the Worker has no service binding ${name} to the Hollware entrypoint: add it to services in wrangler.jsonc.`,
  )
}

function withoutTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end--
  return text.slice(0, end)
}
