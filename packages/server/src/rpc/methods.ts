import {
  describeSite as describeSiteSpec,
  getEntry as getEntrySpec,
  getTranslations as getTranslationsSpec,
  HollwareError,
  listEntries as listEntriesSpec,
  listRedirects as listRedirectsSpec,
  menuInput,
  navigationInput,
  resolvePathInput,
  search as searchSpec,
  type ErrorCode,
  type ResolvedSite,
} from '@hollware/core'
import type * as z from 'zod'
import type { Principal } from '../auth/types.ts'
import type { D1Like } from '../db/d1.ts'
import { creationOf, definitionVersionOf } from '../structure/compiling.ts'
import { contentStore, siteDb } from '../site/content.ts'
import type { HollwareEnv, HollwareRpc } from '../index.ts'
import { describeError } from '../mcp/errors.ts'
import { getNavigation } from '../ops/navigation.ts'
import { asReader } from '../ops/readers.ts'
import { resolvePath } from '../ops/resolve.ts'
import type { ReadHandlers } from '../ops/read-handlers.ts'
import type { OperationContext } from '../ops/types.ts'
import type { CandidateView, Clock } from '../ports.ts'
import type { ReadCache } from './read-cache.ts'
import { Transient } from '../ports.ts'

export interface RpcLogEntry {
  readonly kind: 'rpc_error'
  readonly requestId: string
  readonly method: string
  readonly errorCode: ErrorCode | null
  readonly detail: string
}

export interface RpcDeps {
  readonly sites: ReadonlyMap<string, ResolvedSite>
  readonly refresh?: (db: D1Database, options?: { readonly force?: boolean }) => Promise<void>
  readonly isCurrent?: (db: D1Database, content: D1Like, site: string) => Promise<boolean>
  readonly handlers: ReadHandlers
  readonly clock: Clock
  readonly log: (entry: RpcLogEntry) => void
  readonly reads?: {
    readonly cache: ReadCache
    readonly tag: (db: D1Database, content: D1Like, site: string) => Promise<string | undefined>
  }
}

const UNCACHED_METHODS: ReadonlySet<string> = new Set(['search'])

const compilations = new WeakMap<ResolvedSite, string>()

function compilationOf(site: ResolvedSite): string {
  const known = compilations.get(site)
  if (known !== undefined) return known
  const made = crypto.randomUUID()
  compilations.set(site, made)
  return made
}

export type RpcEnv = Pick<
  HollwareEnv,
  'DB' | 'SITES' | 'AI' | 'VECTORIZE' | 'HOLLWARE_SECRET' | 'MEDIA' | 'IMAGES'
> &
  Partial<Pick<HollwareEnv, 'HOLLWARE_PUBLIC_URL'>>

const BINDING_PRINCIPAL: Principal = Object.freeze({
  kind: 'binding',
  scopes: Object.freeze(['content:read'] as const),
} as const)

function changing(): HollwareError {
  return new Transient(
    'unavailable',
    'The site is changing its definition, and this Worker does not have the new one yet.',
    'Try again in a minute.',
  )
}

function unknownSite(site: string, served: Iterable<string>): HollwareError {
  const keys = [...served].map((key) => `"${key}"`).join(', ')
  return new HollwareError(
    'invalid_input',
    `This Hollware serves no site "${site}": it serves ${keys}.`,
    `Pass one of ${keys}, the sites this deployment serves, as the site argument.`,
  )
}

function readOptions(
  options: object | null | undefined,
  allowed: readonly string[],
): Record<string, unknown> {
  if (options === undefined || options === null) return {}
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new HollwareError(
      'invalid_input',
      'The options of the call are not an object.',
      `Pass an object with only these options: ${allowed.join(', ')}, or none.`,
    )
  }
  const entries = Object.entries(options)
  const unknown = entries.map(([key]) => key).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) {
    throw new HollwareError(
      'invalid_input',
      `The call has options that Hollware does not know: ${unknown.join(', ')}.`,
      `Pass only these options: ${allowed.join(', ')}.`,
    )
  }
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined))
}

function parseInput<Schema extends z.ZodType>(schema: Schema, raw: unknown): z.output<Schema> {
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  const problems = parsed.error.issues.map(
    (issue) => `${issue.path.map(String).join('.')}: ${issue.message}`,
  )
  throw new HollwareError(
    'invalid_input',
    `The arguments of the call are not valid. ${problems.join('; ')}.`,
    'Fix the arguments named above and call again. describeSite lists the collections and locales of the site.',
  )
}

export function forCaller(
  deps: Pick<RpcDeps, 'log'>,
  requestId: string,
  method: string,
  error: unknown,
): HollwareError {
  const known = error instanceof HollwareError ? error : null
  if (known === null || known.cause !== undefined) {
    deps.log({
      kind: 'rpc_error',
      requestId,
      method,
      errorCode: known === null ? null : known.code,
      detail: describeError(error),
    })
  }
  if (known === null) {
    return new HollwareError(
      'internal',
      'The operation failed on the server.',
      `Try again. If it keeps failing, give the site operator this request id: ${requestId}.`,
    )
  }
  return new HollwareError(known.code, known.message, known.fix)
}

export async function run<Schema extends z.ZodType, Output>(
  deps: RpcDeps,
  env: RpcEnv,
  method: string,
  site: string,
  schema: Schema,
  build: () => unknown,
  handler: (input: z.output<Schema>, context: OperationContext) => Promise<Output>,
  viewOf: (site: string) => Promise<OperationContext['view']> = () => Promise.resolve('published'),
): Promise<Output> {
  const requestId = crypto.randomUUID()
  const content = siteDb(env, site)
  const reading = UNCACHED_METHODS.has(method) ? undefined : deps.reads?.tag(env.DB, content, site)
  reading?.catch(() => undefined)
  try {
    await deps.refresh?.(env.DB)
  } catch (error) {
    throw forCaller(deps, requestId, method, error)
  }
  if (!deps.sites.has(site)) throw unknownSite(site, deps.sites.keys())
  try {
    const current =
      reading === undefined
        ? deps.isCurrent?.(env.DB, content, site)
        : reading.then((tag) => tag !== undefined)
    if ((await current) === false) {
      await deps.refresh?.(env.DB, { force: true })
      if ((await deps.isCurrent?.(env.DB, content, site)) === false) {
        throw changing()
      }
    }
  } catch (error) {
    throw forCaller(deps, requestId, method, error)
  }
  const served = deps.sites.get(site)
  if (served === undefined) throw unknownSite(site, deps.sites.keys())
  const input = parseInput(schema, build())
  let view: OperationContext['view']
  try {
    view = await viewOf(site)
  } catch (error) {
    throw forCaller(deps, requestId, method, error)
  }
  const answer = async () => {
    const [{ semanticOfEnv }, { mediaOfEnv }] = await Promise.all([
      import('../semantic/cloudflare.ts'),
      import('../media/cloudflare.ts'),
    ])
    const store = contentStore(env)
    const resolved =
      typeof view === 'object' &&
      'changeset' in view &&
      (served.families.size > 0 ||
        method === 'getMenu' ||
        (method === 'getEntry' && Reflect.get(Object(input), 'layout') === true))
        ? await (
            await import('../ops/candidate.ts')
          ).candidateSite({ site: served, store }, view.changeset)
        : served

    const context = asReader({
      site: resolved,
      principal: BINDING_PRINCIPAL,
      view,
      store,
      clock: deps.clock,
      client: null,
      requestId,
      semantic: semanticOfEnv(env),
      media: mediaOfEnv(env, content),
    })
    if (resolved.families.size === 0 && Reflect.get(Object(input), 'contentVersion') === undefined)
      return handler(input, context)
    const versions = await import('../ops/versions.ts')
    const internal = versions.toInternal(context, { name: method, effect: 'read' }, input)
    return versions.toPublic(resolved, await handler(internal as typeof input, context))
  }
  const judged = definitionVersionOf(served)
  const created = creationOf(served)
  const unmoved = async () => {
    if (judged === undefined || method === 'redeem') return
    const held = await content
      .prepare('SELECT version, created_at AS createdAt FROM sites WHERE id = ?1')
      .bind(site)
      .first<{ readonly version: number; readonly createdAt: string }>()
    if (deps.sites.get(site) !== served) throw changing()
    if (held === null) return
    if (held.version > judged || (created !== undefined && held.createdAt !== created)) {
      throw changing()
    }
  }
  const settled = async () => {
    const answered = await answer().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    await unmoved()
    if ('error' in answered) throw answered.error
    return answered.value
  }
  try {
    const tag = view === 'published' ? await reading : undefined
    if (deps.reads === undefined || tag === undefined) return await settled()
    let kept = true
    const value = await deps.reads.cache.remember(
      JSON.stringify([site, compilationOf(served), judged, tag, method, input]),
      () => {
        kept = false
        return settled()
      },
    )
    if (kept) await unmoved()
    return value
  } catch (error) {
    throw forCaller(deps, requestId, method, error)
  }
}

export function createRpc(
  deps: RpcDeps,
  env: RpcEnv,
  candidate?: (site: string) => Promise<CandidateView>,
): HollwareRpc {
  return {
    getEntry: (site, collection, slug, locale, options) =>
      run(
        deps,
        env,
        'getEntry',
        site,
        getEntrySpec.input,
        () => ({
          collection,
          locale,
          slug,
          ...readOptions(options, [
            'contentVersion',
            'formats',
            'related',
            'references',
            'fields',
            'sections',
            'outline',
            'layout',
            'blocks',
            'fallback',
          ]),
        }),
        deps.handlers.get_entry,
        candidate,
      ),
    listEntries: (site, collection, options) =>
      run(
        deps,
        env,
        'listEntries',
        site,
        listEntriesSpec.input,
        () => ({
          collection,
          ...readOptions(options, [
            'contentVersion',
            'locale',
            'tag',
            'limit',
            'cursor',
            'where',
            'orderBy',
            'fallback',
          ]),
        }),
        deps.handlers.list_entries,
        candidate,
      ),
    getNavigation: (site, collection, options) =>
      run(
        deps,
        env,
        'getNavigation',
        site,
        navigationInput,
        () => ({ collection, ...readOptions(options, ['contentVersion', 'locale', 'fallback']) }),
        (input, context) => getNavigation(input, context),
        candidate,
      ),
    resolvePath: (site, path, options) =>
      run(
        deps,
        env,
        'resolvePath',
        site,
        resolvePathInput,
        () => ({ path, ...readOptions(options, ['fallback']) }),
        (input, context) => resolvePath(input, context),
        candidate,
      ),
    getMenu: (site, name, options) =>
      run(
        deps,
        env,
        'getMenu',
        site,
        menuInput,
        () => ({ name, ...readOptions(options, ['contentVersion', 'locale']) }),
        async (input, context) => (await import('../ops/menu-read.ts')).readMenu(input, context),
        candidate,
      ),
    getTranslations: (site, collection, translationGroup, options) =>
      run(
        deps,
        env,
        'getTranslations',
        site,
        getTranslationsSpec.input,
        () => ({ collection, translationGroup, ...readOptions(options, ['contentVersion']) }),
        deps.handlers.get_translations,
        candidate,
      ),
    describeSite: (site) =>
      run(
        deps,
        env,
        'describeSite',
        site,
        describeSiteSpec.input,
        () => ({}),
        deps.handlers.describe_site,
        candidate,
      ),
    listRedirects: (site, options) =>
      run(
        deps,
        env,
        'listRedirects',
        site,
        listRedirectsSpec.input,
        () => readOptions(options, ['collection', 'contentVersion', 'locale', 'limit', 'cursor']),
        deps.handlers.list_redirects,
        candidate,
      ),
    search: (site, query, options) =>
      run(
        deps,
        env,
        'search',
        site,
        searchSpec.input,
        () => ({
          query,
          ...readOptions(options, [
            'collection',
            'contentVersion',
            'locale',
            'limit',
            'mode',
            'passages',
            'minScore',
            'fallback',
          ]),
        }),
        deps.handlers.search,
        candidate,
      ),
  }
}
