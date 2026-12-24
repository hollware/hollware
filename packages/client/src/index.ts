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

export {
  createClient,
  createPreviewClient,
  HollwareClientError,
  hollwareBinding,
  type ClientOptions,
  type PreviewClientOptions,
} from './client.ts'
