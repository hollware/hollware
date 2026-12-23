import type {
  describeSite,
  EntryOrder,
  FieldFilter,
  getEntry,
  getTranslations,
  HollwareConfig,
  listEntries,
  Navigation,
  ResolvedPath,
  OperationByName,
  OperationName,
  search,
  listRedirects,
  MenuAnswer,
} from '@hollware/core'
import type { WorkerEntrypoint } from 'cloudflare:workers'
import type * as z from 'zod'
import { createHollwareWith } from './compose.ts'
import type { SiteStore } from './site/object.ts'
import type { EventDelivery, EventQueue } from './events/run.ts'
import { readHandlers } from './ops/read-handlers.ts'

export const name = '@hollware/server'

export { type Handlers, type OperationContext, type OperationHandler } from './ops/types.ts'
export type { Principal } from './auth/types.ts'
export { MAX_ROW_BYTES, OPEN_WORLD_TIMEOUT_MS } from './limits.ts'
export type * from './ports.ts'
export type { EventMessage } from './events/run.ts'
export { SiteStore } from './site/object.ts'

/** The bindings and variables of the Worker, as its `cloudflare.config.ts` declares them. */
export interface HollwareEnv {
  /** The D1 database, with the migrations of this package applied. */
  readonly DB: D1Database
  /**
   * The Durable Object namespace of `SiteStore`, which the main module exports: each site keeps its
   * content in an object of its own, named by its id.
   */
  readonly SITES: DurableObjectNamespace<SiteStore>
  /**
   * The public URL of the Worker, such as `https://cms.example.com`. It is the only Host and
   * Origin the Worker answers; without it, every request fails.
   */
  readonly HOLLWARE_PUBLIC_URL: string
  /** Space-separated former public origins whose admin registrations must be carried over from KV. */
  readonly HOLLWARE_PREVIOUS_ADMIN_ORIGINS?: string
  /**
   * The key that seals the secrets Hollware makes for the structure, such as those that sign
   * webhooks: at least 32 characters, which `hollware deploy` makes when it is missing.
   */
  readonly HOLLWARE_SECRET?: string
  /**
   * The KV namespace of the OAuth server: its clients, grants and tokens, all by hash.
   * Personal tokens work without it; OAuth does not.
   */
  readonly OAUTH_KV: KVNamespace
  /**
   * A Workers Rate Limiting binding (`bindings.rateLimit()` in cloudflare.config.ts): with it, the routes anyone
   * may call without a token (sign-in and passkeys, OAuth's token and registration)
   * answer 429 past its limit, per address and route.
   * Without it, nothing is limited.
   */
  readonly HOLLWARE_RATE_LIMIT?: RateLimiter
  /**
   * A Workers Rate Limiting binding for writes: with it, each token, app or agent grant of a
   * site makes as many writes as it allows, and one more answers `rate_limited` (429).
   * Without it, writes are not limited.
   */
  readonly HOLLWARE_WRITE_LIMIT?: RateLimiter
  /** The static assets of the Worker, which hold the admin at `/admin/`; without them, no admin. */
  readonly ASSETS?: Fetcher
  /** The Queue of publication events; without it, the cron trigger delivers them. */
  readonly EVENTS?: EventQueue
  /**
   * Workers AI and a Vectorize index (v0.5): with both, every published entry is embedded and
   * `search` can be semantic; without either, search is full text only.
   */
  readonly AI?: Ai
  /** Generated Worker types name a Vectorize binding `VectorizeIndex`; either works. */
  readonly VECTORIZE?: Vectorize | VectorizeIndex
  /** The embedding model of Workers AI, `@cf/baai/bge-m3` when not set; its index must match it. */
  readonly HOLLWARE_EMBEDDING_MODEL?: string
  /**
   * The images of the sites: the R2 bucket that keeps them and, optionally, the Images
   * binding that converts each once when it arrives. Without the bucket, upload_asset answers
   * unavailable; without the binding, every file is kept as it came.
   */
  readonly MEDIA?: R2Bucket
  readonly IMAGES?: ImagesBinding
  /** The R2 bucket of the daily backups, apart from the images; without it, they go to MEDIA. */
  readonly BACKUPS?: R2Bucket
  /**
   * The agents of @hollware/agents (v0.6), over a service binding to their named entrypoint: the
   * cron trigger of Hollware wakes them every ten minutes, so they need no cron trigger of their
   * own (the free plan has five for the account). Generated Worker types write it as a plain
   * `Service`, as it cannot see the agents' entrypoint, so any binding goes in: one without `run`
   * is not called.
   */
  readonly AGENTS?: object
  /**
   * A `send_email` binding of Cloudflare Email Service: with it and `HOLLWARE_EMAIL_FROM`, an
   * invitation that names an address is mailed to it, and its link is shown to nobody else.
   */
  readonly EMAIL?: SendEmail
  /** The sender of the invitations, an address of a domain onboarded to Email Service. */
  readonly HOLLWARE_EMAIL_FROM?: string
}

type Output<Spec extends { output: z.ZodType }> = z.output<Spec['output']>

/** What `listEntries` narrows a page to. */
export interface ListOptions {
  /** The version of the content, by its key or an alias; stable when absent. */
  readonly contentVersion?: string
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

/** What `getEntry` reads of an entry. */
export interface EntryOptions {
  /** The version of the content, by its key or an alias; stable when absent. */
  readonly contentVersion?: string
  readonly formats?: readonly ('markdown' | 'document' | 'html')[]
  /** Also the published entries closest by meaning. */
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
  /**
   * Also `layout`: the recipe of the entry with what each node binds, its slots as ranges of the
   * document, and with `html` their HTML; `null` when its collection has no layout.
   */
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
 * The read-only RPC surface that sites of the same account call over a service binding. It
 * returns published content only; nothing in it writes.
 */
export interface HollwareRpc {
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
    options?: { readonly contentVersion?: string },
  ): Promise<Output<typeof getTranslations>>
  /**
   * The published entries of a collection in a locale (the site's default when absent), grouped
   * and ordered as the collection's navigation says, for a sidebar: at most 1,000 of them.
   */
  getNavigation(
    site: string,
    collection: string,
    options?: {
      readonly contentVersion?: string
      readonly locale?: string
      /** Also the entries of the locales it falls back to, as `listEntries` lists them. */
      readonly fallback?: boolean
    },
  ): Promise<Navigation>
  /**
   * The published entry a path of the site names, by the routes of its collections: its
   * collection, locale and slug, to read with `getEntry`. A path the entry had (an old slug, or
   * the old place of it or of an ancestor) answers `redirect` with the path it has now.
   */
  resolvePath(site: string, path: string, options?: ResolveOptions): Promise<ResolvedPath>
  /**
   * The menu `name` of the site as a reader of a locale (the site's default when absent) follows
   * it, nested: an item whose page cannot be served there is left out, with the items below it.
   * A link to an entry answers the path the entry has now, in the version it is pinned to, else in
   * `contentVersion` when its collection has it, else in the stable one. `tags` purge it from a cache.
   */
  getMenu(
    site: string,
    name: string,
    options?: { readonly contentVersion?: string; readonly locale?: string },
  ): Promise<MenuAnswer>
  describeSite(site: string): Promise<Output<typeof describeSite>>
  /** The published entries that match `query`, best first: by its words, by meaning, or both. */
  search(
    site: string,
    query: string,
    options?: {
      readonly collection?: string
      /** The version of the content; with no collection, each family's, stable when absent. */
      readonly contentVersion?: string
      readonly locale?: string
      readonly limit?: number
      readonly mode?: 'fulltext' | 'semantic' | 'hybrid'
      /** Also the section each result matched, with its heading and the URL of the entry. */
      readonly passages?: boolean
      /** The least score a match by meaning must reach, 0 to 1. */
      readonly minScore?: number
      /** Also the locales it falls back to, an entry once, in the earliest locale. */
      readonly fallback?: boolean
    },
  ): Promise<Output<typeof search>>
  /** The old paths of entries that moved, and where each goes now: what a site answers with a 301. */
  listRedirects(
    site: string,
    options?: {
      readonly collection?: string
      readonly contentVersion?: string
      readonly locale?: string
      readonly limit?: number
      readonly cursor?: string
    },
  ): Promise<Output<typeof listRedirects>>
}

/** Which preview a read is in: the session a preview link was exchanged for, on its origin. */
export interface PreviewScope {
  readonly site: string
  /** The session (`hw_pvs_…`) that `redeem` gave. */
  readonly session: string
  /** The origin of the page that reads, such as `https://example.com`. */
  readonly origin: string
}

/** What `redeem` gives: the session to keep in the cookie `__Host-hollware-changeset`. */
export interface PreviewSession {
  readonly session: string
  readonly expiresAt: string
  /** The ChangeSet it shows, or `null` when it shows the draft of one entry. */
  readonly changeset: string | null
  /** The entry whose draft it shows, or `null` for a ChangeSet. */
  readonly entry: string | null
}

/**
 * What a site calls over a service binding to the `HollwarePreview` entrypoint: the reads of
 * `HollwareRpc`, each on the site as an open ChangeSet would make it. A session that does not hold
 * (expired, of another site or origin, forged, or of a ChangeSet that changed or closed since) is
 * an `invalid_preview` error, never the published site in its place. search reads what the site
 * publishes.
 */
export interface HollwarePreviewRpc {
  /**
   * Exchanges the ticket of a preview link (`hw_pvt_…`, the `hollware-preview` parameter of its
   * URL) for a session, once: a ticket that was used, expired, or is of another site or origin is
   * an `invalid_preview` error. Call it on a POST, never on the GET that opens the link.
   */
  redeem(site: string, ticket: string, origin: string): Promise<PreviewSession>
  getEntry(
    preview: PreviewScope,
    collection: string,
    slug: string,
    locale: string,
    options?: EntryOptions,
  ): Promise<Output<typeof getEntry>>
  listEntries(
    preview: PreviewScope,
    collection: string,
    options?: ListOptions,
  ): Promise<Output<typeof listEntries>>
  getTranslations(
    preview: PreviewScope,
    collection: string,
    translationGroup: string,
    options?: { readonly contentVersion?: string },
  ): Promise<Output<typeof getTranslations>>
  getNavigation(
    preview: PreviewScope,
    collection: string,
    options?: {
      readonly contentVersion?: string
      readonly locale?: string
      readonly fallback?: boolean
    },
  ): Promise<Navigation>
  resolvePath(preview: PreviewScope, path: string, options?: ResolveOptions): Promise<ResolvedPath>
  getMenu(
    preview: PreviewScope,
    name: string,
    options?: { readonly contentVersion?: string; readonly locale?: string },
  ): Promise<MenuAnswer>
  describeSite(preview: PreviewScope): Promise<Output<typeof describeSite>>
  search(
    preview: PreviewScope,
    query: string,
    options?: {
      readonly collection?: string
      /** The version of the content; with no collection, each family's, stable when absent. */
      readonly contentVersion?: string
      readonly locale?: string
      readonly limit?: number
      readonly mode?: 'fulltext' | 'semantic' | 'hybrid'
      readonly passages?: boolean
      readonly minScore?: number
      readonly fallback?: boolean
    },
  ): Promise<Output<typeof search>>
  listRedirects(
    preview: PreviewScope,
    options?: {
      readonly collection?: string
      readonly contentVersion?: string
      readonly locale?: string
      readonly limit?: number
      readonly cursor?: string
    },
  ): Promise<Output<typeof listRedirects>>
}

/** Who runs an operation over `HollwareOps`, and the run it declares. */
export interface OpsOptions {
  readonly token: string
  readonly run?: string
  readonly parent?: string
  readonly onBehalfOf?: string
  readonly model?: { readonly name: string; readonly version: string }
}

/**
 * What another Worker of the same account calls over a service binding to the `HollwareOps`
 * entrypoint: any operation, or MCP over `fetch`, always as the personal token it passes.
 */
export interface HollwareOpsRpc {
  /**
   * Runs one operation as the personal token (`hw_pat_…`) or the agent grant (`hw_agt_…`) of
   * `options`, on its site. A read token, or a token that is unknown, expired or revoked, is an
   * `unauthorized` error. `run`, `parent` and `onBehalfOf` declare the run the operation is part
   * of, the operation it came from and the person of the site it is for, and `model` the model its
   * client claims, which is recorded and never checked: its receipt keeps them.
   */
  ops<Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
    options: OpsOptions,
  ): Promise<z.output<OperationByName<Name>['output']>>
  /** MCP, as the token of `Authorization: Bearer`, with no check of Host or Origin: the editorial profile at the path `/mcp/editorial`, every operation at any other. */
  fetch(request: Request): Promise<Response>
}

/**
 * What `createHollware(config)` returns. The user's Worker is
 * `export default { fetch }` and `export class Hollware extends hollware.Hollware {}`.
 */
export interface HollwareWorker {
  /** MCP at `/mcp`, its editorial profile at `/mcp/editorial`, and the other routes of the gateway. */
  readonly fetch: (request: Request, env: HollwareEnv, ctx: ExecutionContext) => Promise<Response>
  /**
   * The consumer of the events Queue and of its dead-letter queue (`triggers.queue()` in
   * cloudflare.config.ts). The events of a queue whose name ends in `-dlq` were given up on: the admin
   * lists them under Webhooks, to send again.
   */
  readonly queue: (
    batch: { readonly queue?: string; readonly messages: readonly EventDelivery[] },
    env: HollwareEnv,
    ctx: ExecutionContext,
  ) => Promise<void>
  /** The cron trigger of the project (`triggers.scheduled()` in cloudflare.config.ts, every minute). */
  readonly scheduled: (
    controller: ScheduledController,
    env: HollwareEnv,
    ctx: ExecutionContext,
  ) => Promise<void>
  /** The RPC entrypoint, for the user's Worker to export under the name `Hollware`. */
  readonly Hollware: new (
    ctx: ExecutionContext,
    env: HollwareEnv,
  ) => WorkerEntrypoint<HollwareEnv> & HollwareRpc
  /**
   * The entrypoint of operations and MCP over a service binding, for the user's Worker to export
   * under the name `HollwareOps`.
   */
  readonly HollwareOps: new (
    ctx: ExecutionContext,
    env: HollwareEnv,
  ) => WorkerEntrypoint<HollwareEnv> & HollwareOpsRpc
  /**
   * The entrypoint of previews of ChangeSets, for the user's Worker to export under the name
   * `HollwarePreview`, and for the sites that preview to bind as `HOLLWARE_PREVIEW`.
   */
  readonly HollwarePreview: new (
    ctx: ExecutionContext,
    env: HollwareEnv,
  ) => WorkerEntrypoint<HollwareEnv> & HollwarePreviewRpc
}

/**
 * Builds the Worker. The sites live in D1; a config of 0.x, when given, is moved there
 * on the first request, for the sites that have no definition yet, and never read again.
 */
export type CreateHollware = (config?: HollwareConfig) => HollwareWorker

/**
 * Builds the Worker from the config: `const hollware = createHollware(config)`, then
 * `export default { fetch: hollware.fetch }` and `export class Hollware extends hollware.Hollware {}`.
 * The config is resolved once, here; a broken one throws its `ConfigError`.
 */
export const createHollware: CreateHollware = (config) =>
  createHollwareWith(config, {
    reads: readHandlers,
    all: () => import('./ops/index.ts').then(({ allHandlers }) => allHandlers()),
  })

/** What a Workers Rate Limiting binding answers: whether one more request for `key` fits. */
export interface RateLimiter {
  limit(options: { readonly key: string }): Promise<{ readonly success: boolean }>
}
