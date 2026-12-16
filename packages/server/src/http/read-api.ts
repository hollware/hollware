import { HollwareError, type FieldFilter } from '@hollware/core'
import type { Context, Hono } from 'hono'
import { insufficientScope } from '../auth/index.ts'
import type { Principal } from '../auth/types.ts'
import type { HollwareEnv, HollwarePreviewRpc, HollwareRpc } from '../index.ts'
import type { Proceed } from '../oauth/server.ts'
import { ERROR_STATUSES } from './error-statuses.ts'
import type { GatewayEnv } from './types.ts'

export interface ReadApiOptions {
  readonly read: (env: HollwareEnv) => HollwareRpc
  readonly preview: (env: HollwareEnv) => HollwarePreviewRpc
  readonly protect: (c: Context<GatewayEnv>, proceed: Proceed) => Promise<Response>
  readonly metadataUrl: (c: Context<GatewayEnv>) => string
  readonly corsOrigins: (site: string) => readonly string[]
  readonly anyCorsOrigin: (origin: string) => boolean
}

const INDEX_PATHS: ReadonlySet<string> = new Set(['/v1', '/v1/'])

const REDEEM_PATH = '/v1/preview/redeem'

const PREFLIGHT_MAX_AGE = 600

function readsWholeSite(principal: Principal): boolean {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant === undefined) return true
  return grant.kind !== 'changeset_review' && grant.collections === null && grant.paths === null
}

function crossOriginOf(c: Context<GatewayEnv>): string | null {
  const origin = c.req.header('origin')
  if (origin === undefined) return null
  return origin.toLowerCase() === new URL(c.env.HOLLWARE_PUBLIC_URL).origin ? null : origin
}

function readRoute<Path extends string>(
  handler: (c: Context<GatewayEnv, Path>) => Promise<Response>,
): (c: Context<GatewayEnv, Path>) => Promise<Response> {
  return async (c) => {
    const started = Date.now()
    try {
      const response = await handler(c)
      response.headers.set('server-timing', `read;dur=${Date.now() - started}`)
      return response
    } catch (error) {
      if (!(error instanceof HollwareError)) throw error
      return c.json(
        { code: error.code, message: error.message, fix: error.fix },
        ERROR_STATUSES[error.code],
        sessionOf(c) === undefined ? {} : { 'cache-control': 'private, no-store' },
      )
    }
  }
}

const SESSION_HEADER = 'hollware-preview-session'
const ORIGIN_HEADER = 'hollware-preview-origin'

const sessionOf = (c: Context<GatewayEnv>) => c.req.header(SESSION_HEADER)

function readerOf(c: Context<GatewayEnv>, options: ReadApiOptions): HollwareRpc {
  const session = sessionOf(c)
  if (session === undefined) return options.read(c.env)
  const origin = c.req.header(ORIGIN_HEADER)
  if (origin === undefined) {
    throw new HollwareError(
      'invalid_preview',
      `A read with ${SESSION_HEADER} needs ${ORIGIN_HEADER}, the origin the preview was opened on.`,
      `Send ${ORIGIN_HEADER} with the origin of the page, such as https://example.com.`,
    )
  }
  const preview = options.preview(c.env)
  const scope = (site: string) => ({ site, session, origin })
  return {
    getEntry: (site, ...rest) => preview.getEntry(scope(site), ...rest),
    listEntries: (site, ...rest) => preview.listEntries(scope(site), ...rest),
    getTranslations: (site, ...rest) => preview.getTranslations(scope(site), ...rest),
    getNavigation: (site, ...rest) => preview.getNavigation(scope(site), ...rest),
    resolvePath: (site, ...rest) => preview.resolvePath(scope(site), ...rest),
    getMenu: (site, ...rest) => preview.getMenu(scope(site), ...rest),
    describeSite: (site) => preview.describeSite(scope(site)),
    search: (site, ...rest) => preview.search(scope(site), ...rest),
    listRedirects: (site, ...rest) => preview.listRedirects(scope(site), ...rest),
  }
}

function versionOf(c: Context<GatewayEnv>): { readonly contentVersion?: string } {
  const contentVersion = c.req.query('contentVersion')
  return contentVersion === undefined ? {} : { contentVersion }
}

function fallbackOf(c: Context<GatewayEnv>): { readonly fallback?: boolean } {
  const fallback = c.req.query('fallback')
  return fallback === undefined ? {} : { fallback: fallback !== 'false' }
}

async function etagOf(body: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)),
  )
  const hex = Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0'))
  return `W/"${hex.join('')}"`
}

function matches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false
  return header
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || tag === etag || `W/${tag}` === etag)
}

async function answer(c: Context<GatewayEnv>, value: unknown): Promise<Response> {
  const notFound =
    typeof value === 'object' &&
    value !== null &&
    'outcome' in value &&
    value.outcome === 'not_found'
  const body = JSON.stringify(value)
  if (sessionOf(c) !== undefined) {
    return new Response(body, {
      status: notFound ? 404 : 200,
      headers: { 'cache-control': 'private, no-store', 'content-type': 'application/json' },
    })
  }
  const etag = await etagOf(body)
  const headers = { etag, 'cache-control': 'private, no-cache', 'content-type': 'application/json' }
  if (!notFound && matches(c.req.header('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(body, { status: notFound ? 404 : 200, headers })
}

export function installReadApi(app: Hono<GatewayEnv>, options: ReadApiOptions): void {
  app.use('/v1/*', async (c, next) => {
    if (c.req.path.startsWith('/v1/ops/') || c.req.path.startsWith('/v1/admin/')) return next()
    const crossOrigin = crossOriginOf(c)
    if (c.req.method === 'OPTIONS') {
      const headers = new Headers({ allow: 'GET, HEAD, OPTIONS', vary: 'Origin' })
      if (crossOrigin !== null && options.anyCorsOrigin(crossOrigin)) {
        headers.set('access-control-allow-origin', crossOrigin)
        headers.set('access-control-allow-methods', 'GET, HEAD')
        headers.set('access-control-allow-headers', 'authorization, if-none-match')
        headers.set('access-control-max-age', String(PREFLIGHT_MAX_AGE))
      }
      return new Response(null, { status: 204, headers })
    }
    const redeeming = c.req.path === REDEEM_PATH && c.req.method === 'POST'
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !redeeming) {
      return c.json(
        { code: 'invalid_input', message: 'The read API only reads.', fix: 'Use GET.' },
        405,
        {
          allow: 'GET, HEAD',
        },
      )
    }
    if (c.req.path === '/v1/openapi.json' || INDEX_PATHS.has(c.req.path)) return next()
    const response = await options.protect(c, async (principal) => {
      if (!principal.scopes.includes('content:read')) {
        return insufficientScope(['content:read'], options.metadataUrl(c))
      }
      if (!readsWholeSite(principal)) {
        return c.json(
          {
            code: 'insufficient_scope',
            message:
              'This grant reads only what it was issued for, and the read API answers from the whole site.',
            fix: 'Read over MCP what the grant covers, or read the site with a read token.',
          },
          403,
          { 'cache-control': 'no-store' },
        )
      }
      c.set('site', principal.site)
      if (crossOrigin !== null && !options.corsOrigins(principal.site).includes(crossOrigin)) {
        return c.json(
          {
            code: 'forbidden_origin',
            message: `The site "${principal.site}" does not let pages of ${crossOrigin} read it.`,
            fix: `Add "${crossOrigin}" to the cors.origins of the site (in the admin, Site, or with update_site), or read from a server.`,
          },
          403,
          {
            vary: 'Origin',
            'access-control-allow-origin': new URL(c.env.HOLLWARE_PUBLIC_URL).origin,
          },
        )
      }
      await next()
      const answered = c.res
      if (crossOrigin === null) return answered
      const shared = new Response(answered.body, answered)
      shared.headers.set('access-control-allow-origin', crossOrigin)
      shared.headers.set('access-control-expose-headers', 'etag')
      shared.headers.append('vary', 'Origin')
      return shared
    })
    c.res = response
    return c.res
  })

  app.get('/v1/openapi.json', (c) => c.json(openApiDocument()))
  for (const path of INDEX_PATHS) {
    app.get(path, (c) => {
      const origin = new URL(c.env.HOLLWARE_PUBLIC_URL).origin
      return c.json({ openapi: `${origin}/v1/openapi.json`, site: `${origin}/v1/site` })
    })
  }
  app.post(
    REDEEM_PATH,
    readRoute(async (c) => {
      const sent: unknown = await c.req.json().catch(() => null)
      const ticket = typeof sent === 'object' && sent !== null ? Reflect.get(sent, 'ticket') : null
      const origin = typeof sent === 'object' && sent !== null ? Reflect.get(sent, 'origin') : null
      if (typeof ticket !== 'string' || typeof origin !== 'string') {
        throw new HollwareError(
          'invalid_input',
          'Give the ticket of the preview link and the origin it was opened on.',
          'Send { "ticket": "hw_pvt_…", "origin": "https://example.com" }.',
        )
      }
      const opened = await options.preview(c.env).redeem(c.get('site'), ticket, origin)
      return c.json(opened, 200, { 'cache-control': 'private, no-store' })
    }),
  )
  app.get(
    '/v1/site',
    readRoute(async (c) => answer(c, await readerOf(c, options).describeSite(c.get('site')))),
  )
  app.get(
    '/v1/redirects',
    readRoute(async (c) => {
      const query = c.req.query()
      const limit = query['limit'] === undefined ? undefined : Number(query['limit'])
      return answer(
        c,
        await readerOf(c, options).listRedirects(c.get('site'), {
          ...(query['collection'] === undefined ? {} : { collection: query['collection'] }),
          ...versionOf(c),
          ...(query['locale'] === undefined ? {} : { locale: query['locale'] }),
          ...(limit === undefined ? {} : { limit }),
          ...(query['cursor'] === undefined ? {} : { cursor: query['cursor'] }),
        }),
      )
    }),
  )
  app.get(
    '/v1/resolve',
    readRoute(async (c) =>
      answer(
        c,
        await readerOf(c, options).resolvePath(
          c.get('site'),
          c.req.query('path') ?? '',
          fallbackOf(c),
        ),
      ),
    ),
  )
  app.get(
    '/v1/search',
    readRoute(async (c) => {
      const query = c.req.query()
      const limit = query['limit'] === undefined ? undefined : Number(query['limit'])
      return answer(
        c,
        await readerOf(c, options).search(c.get('site'), query['q'] ?? '', {
          ...(query['collection'] === undefined ? {} : { collection: query['collection'] }),
          ...versionOf(c),
          ...(query['locale'] === undefined ? {} : { locale: query['locale'] }),
          ...(limit === undefined ? {} : { limit }),
          ...(query['mode'] === undefined ? {} : { mode: searchModeOf(query['mode']) }),
          ...(query['passages'] === 'true' ? { passages: true } : {}),
          ...(query['minScore'] === undefined ? {} : { minScore: Number(query['minScore']) }),
          ...fallbackOf(c),
        }),
      )
    }),
  )
  app.get(
    '/v1/site/menus/:name',
    readRoute<'/v1/site/menus/:name'>(async (c) => {
      const locale = c.req.query('locale')
      return answer(
        c,
        await readerOf(c, options).getMenu(c.get('site'), c.req.param('name'), {
          ...versionOf(c),
          ...(locale === undefined ? {} : { locale }),
        }),
      )
    }),
  )
  app.get(
    '/v1/:collection',
    readRoute<'/v1/:collection'>(async (c) => {
      const query = c.req.query()
      const limit = query['limit'] === undefined ? undefined : Number(query['limit'])
      return answer(
        c,
        await readerOf(c, options).listEntries(c.get('site'), c.req.param('collection'), {
          ...versionOf(c),
          ...(query['locale'] === undefined ? {} : { locale: query['locale'] }),
          ...(query['tag'] === undefined ? {} : { tag: query['tag'] }),
          ...(limit === undefined ? {} : { limit }),
          ...(query['cursor'] === undefined ? {} : { cursor: query['cursor'] }),
          ...(query['where'] === undefined ? {} : { where: whereOf(query['where']) }),
          ...(query['orderBy'] === undefined
            ? {}
            : { orderBy: { field: query['orderBy'], direction: directionOf(query['direction']) } }),
          ...fallbackOf(c),
        }),
      )
    }),
  )
  app.get(
    '/v1/:collection/navigation',
    readRoute<'/v1/:collection/navigation'>(async (c) => {
      const locale = c.req.query('locale')
      return answer(
        c,
        await readerOf(c, options).getNavigation(c.get('site'), c.req.param('collection'), {
          ...versionOf(c),
          ...(locale === undefined ? {} : { locale }),
          ...fallbackOf(c),
        }),
      )
    }),
  )
  app.get(
    '/v1/:collection/translations/:group',
    readRoute<'/v1/:collection/translations/:group'>(async (c) =>
      answer(
        c,
        await readerOf(c, options).getTranslations(
          c.get('site'),
          c.req.param('collection'),
          c.req.param('group'),
          versionOf(c),
        ),
      ),
    ),
  )
  app.get(
    '/v1/:collection/:locale/:slug',
    readRoute<'/v1/:collection/:locale/:slug'>(async (c) => {
      const formats = c.req.query('formats')
      const fields = c.req.query('fields')
      const sections = c.req.query('sections')
      const base = {
        ...versionOf(c),
        ...fallbackOf(c),
        ...(c.req.query('related') === 'true' ? { related: true } : {}),
        ...(c.req.query('references') === 'true' ? { references: true } : {}),
        ...(c.req.query('outline') === 'true' ? { outline: true } : {}),
        ...(c.req.query('layout') === 'true' ? { layout: true } : {}),
        ...(c.req.query('blocks') === 'true' ? { blocks: true } : {}),
        ...(fields === undefined ? {} : { fields: fields.split(',') }),
        ...(sections === undefined ? {} : { sections: sections.split(',') }),
      }
      return answer(
        c,
        await readerOf(c, options).getEntry(
          c.get('site'),
          c.req.param('collection'),
          c.req.param('slug'),
          c.req.param('locale'),
          formats === undefined
            ? base
            : {
                ...base,
                formats: formats
                  .split(',')
                  .flatMap((format) =>
                    format === 'markdown' || format === 'document' || format === 'html'
                      ? [format]
                      : [],
                  ),
              },
        ),
      )
    }),
  )
}

function whereOf(value: string): Readonly<Record<string, FieldFilter>> {
  try {
    return JSON.parse(value)
  } catch {
    throw new HollwareError(
      'invalid_input',
      'where is not JSON.',
      'Pass where as a JSON object, URL-encoded: where={"price":{"gte":10}}.',
    )
  }
}

function directionOf(value: string | undefined): 'asc' | 'desc' {
  if (value === undefined || value === 'asc' || value === 'desc') return value ?? 'asc'
  throw new HollwareError(
    'invalid_input',
    `The direction ${value} is not asc or desc.`,
    'Pass direction as asc or desc, or leave it out for asc.',
  )
}

const SEARCH_MODES = ['fulltext', 'semantic', 'hybrid'] as const

function searchModeOf(value: string): (typeof SEARCH_MODES)[number] {
  const mode = SEARCH_MODES.find((known) => known === value)
  if (mode === undefined) {
    throw new HollwareError(
      'invalid_input',
      `The search mode ${value} is not one Hollware knows.`,
      `Pass mode as one of ${SEARCH_MODES.join(', ')}, or leave it out for hybrid.`,
    )
  }
  return mode
}

export function openApiDocument(): object {
  const ok = (description: string) => ({
    description,
    headers: { ETag: { schema: { type: 'string' } } },
    content: { 'application/json': { schema: { type: 'object' } } },
  })
  const common = {
    '304': { description: 'Not modified: the ETag of If-None-Match is current.' },
    '401': {
      description:
        'No token, or one that is unknown, expired or revoked. The challenge names the protected resource metadata.',
    },
    '403': { description: 'The token lacks content:read.' },
  }
  const param = (name: string, location: 'path' | 'query' | 'header', required: boolean) => ({
    name,
    in: location,
    required,
    schema: { type: 'string' },
  })
  const session = [param(SESSION_HEADER, 'header', false), param(ORIGIN_HEADER, 'header', false)]
  return {
    openapi: '3.1.0',
    info: { title: 'Hollware read API', version: '1' },
    components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    security: [{ token: [] }],
    paths: {
      '/v1/site': {
        get: {
          operationId: 'describe_site',
          parameters: session,
          responses: { '200': ok('The site'), ...common },
        },
      },
      '/v1/site/menus/{name}': {
        get: {
          operationId: 'get_menu',
          parameters: [
            param('name', 'path', true),
            param('locale', 'query', false),
            param('contentVersion', 'query', false),
            ...session,
          ],
          responses: {
            '200': ok(
              'The menu as a reader of the locale follows it, nested, with the path of each page it links',
            ),
            '404': { description: 'The site has no such menu' },
            ...common,
          },
        },
      },
      '/v1/preview/redeem': {
        post: {
          operationId: 'redeem_preview',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ticket', 'origin'],
                  properties: { ticket: { type: 'string' }, origin: { type: 'string' } },
                },
              },
            },
          },
          responses: {
            '200': {
              description:
                'The session the ticket of a preview link opens, once: send it with its origin in hollware-preview-session and hollware-preview-origin to read what the preview shows',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
            '400': {
              description:
                'The ticket was opened already, expired, or is of another site or origin',
            },
            ...common,
          },
        },
      },
      '/v1/redirects': {
        get: {
          operationId: 'list_redirects',
          parameters: [
            param('collection', 'query', false),
            param('contentVersion', 'query', false),
            param('locale', 'query', false),
            param('limit', 'query', false),
            param('cursor', 'query', false),
            ...session,
          ],
          responses: {
            '200': ok('The old paths of entries that moved, and where each goes now'),
            ...common,
          },
        },
      },
      '/v1/resolve': {
        get: {
          operationId: 'resolve_path',
          parameters: [param('path', 'query', true), param('fallback', 'query', false), ...session],
          responses: {
            '200': ok(
              'The entry a path of the site names, or where it is now when it moved (redirect)',
            ),
            '404': {
              description:
                'No entry has that path; in a version of the content, alternates names the page in the others',
            },
            ...common,
          },
        },
      },
      '/v1/search': {
        get: {
          operationId: 'search',
          parameters: [
            param('q', 'query', true),
            param('collection', 'query', false),
            param('contentVersion', 'query', false),
            param('locale', 'query', false),
            param('limit', 'query', false),
            param('mode', 'query', false),
            param('passages', 'query', false),
            param('minScore', 'query', false),
            param('fallback', 'query', false),
            ...session,
          ],
          responses: { '200': ok('The published entries that match q, best first'), ...common },
        },
      },
      '/v1/{collection}': {
        get: {
          operationId: 'list_entries',
          parameters: [
            param('collection', 'path', true),
            param('contentVersion', 'query', false),
            param('locale', 'query', false),
            param('tag', 'query', false),
            param('limit', 'query', false),
            param('cursor', 'query', false),
            {
              ...param('where', 'query', false),
              description:
                'A JSON object: by indexed field, the operators every entry must match (eq, ne, in, lt, lte, gt, gte, contains, exists), such as {"price":{"gte":10}}',
            },
            {
              ...param('orderBy', 'query', false),
              description: 'An indexed field to order by; entries without it are left out',
            },
            { ...param('direction', 'query', false), schema: { enum: ['asc', 'desc'] } },
            param('fallback', 'query', false),
            ...session,
          ],
          responses: {
            '200': ok('A page of published entries'),
            '400': { description: 'A where or orderBy on a field the collection does not index' },
            '503': {
              description: 'The index of a field of where or orderBy is still being filled',
            },
            ...common,
          },
        },
      },
      '/v1/{collection}/navigation': {
        get: {
          operationId: 'get_navigation',
          parameters: [
            param('collection', 'path', true),
            param('contentVersion', 'query', false),
            param('locale', 'query', false),
            param('fallback', 'query', false),
            ...session,
          ],
          responses: {
            '200': ok(
              'The published entries of the collection in the locale, grouped and ordered for a sidebar',
            ),
            '422': {
              description: 'The collection has more than 1,000 published entries in the locale',
            },
            ...common,
          },
        },
      },
      '/v1/{collection}/translations/{group}': {
        get: {
          operationId: 'get_translations',
          parameters: [
            param('collection', 'path', true),
            param('group', 'path', true),
            param('contentVersion', 'query', false),
            ...session,
          ],
          responses: {
            '200': ok('The published entries of the group'),
            '404': { description: 'No such group' },
            ...common,
          },
        },
      },
      '/v1/{collection}/{locale}/{slug}': {
        get: {
          operationId: 'get_entry',
          parameters: [
            param('collection', 'path', true),
            param('locale', 'path', true),
            param('slug', 'path', true),
            param('contentVersion', 'query', false),
            param('formats', 'query', false),
            param('related', 'query', false),
            param('references', 'query', false),
            param('fields', 'query', false),
            param('sections', 'query', false),
            param('outline', 'query', false),
            param('layout', 'query', false),
            param('blocks', 'query', false),
            param('fallback', 'query', false),
            ...session,
          ],
          responses: {
            '200': ok('A published entry'),
            '404': {
              description: 'No such published entry, or no such section of it (unknown_section)',
            },
            '503': { description: 'The revision is not split into its sections yet' },
            ...common,
          },
        },
      },
    },
  }
}
