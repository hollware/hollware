import {
  PREVIEW_COOKIE,
  PREVIEW_EMBED_PARAM,
  PREVIEW_QUERY_PARAM,
  PREVIEW_SESSION_PARAM,
} from '@hollware/core'
import type { HollwareReader } from './index.ts'
import { isPreviewRefusal, isSecureRequest } from './preview.ts'

/** Which preview a read is in: the session a preview link was exchanged for, on its origin. */
export interface PreviewScope {
  readonly site: string
  readonly session: string
  readonly origin: string
}

/** What `redeem` gives: the session the cookie keeps. */
export interface PreviewSession {
  readonly session: string
  readonly expiresAt: string
  /** The ChangeSet it shows, or `null` when it shows the draft of one entry. */
  readonly changeset: string | null
  /** The entry whose draft it shows, or `null` for a ChangeSet. */
  readonly entry: string | null
}

type Scoped<Read> = Read extends (site: string, ...rest: infer Rest) => infer Answer
  ? (preview: PreviewScope, ...rest: Rest) => Answer
  : never

/**
 * A service binding to the `HollwarePreview` entrypoint: the reads of `HollwareReader`, each in
 * the candidate of the ChangeSet a session names, and `redeem`, which exchanges the ticket of a
 * preview link for that session, once.
 */
export type HollwarePreviewReader = {
  readonly [Name in keyof HollwareReader]: Scoped<HollwareReader[Name]>
} & {
  redeem(site: string, ticket: string, origin: string): Promise<PreviewSession>
}

/** The cookie on `http://localhost` and `http://127.0.0.1`, where a `__Host-` cookie cannot be set. */
export const LOCAL_PREVIEW_COOKIE = 'hollware-changeset'

const TICKET_SHAPE = /^hw_pvt_[0-9a-z]{52}$/

const SESSION_SHAPE = /^hw_pvs_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

/** Whether a value is shaped like the ticket of a preview link of a ChangeSet. */
export function isPreviewTicket(value: unknown): value is string {
  return typeof value === 'string' && TICKET_SHAPE.test(value)
}

function isPreviewReader(value: unknown): value is HollwarePreviewReader {
  return typeof value === 'object' && value !== null && 'redeem' in value
}

/**
 * A service binding to the `HollwarePreview` entrypoint as a reader of previews. A binding
 * without `redeem` is not one: the error says what to add.
 */
export function hollwarePreviewBinding(
  binding: unknown,
  name = 'HOLLWARE_PREVIEW',
): HollwarePreviewReader {
  if (isPreviewReader(binding)) return binding
  throw new Error(
    `Hollware: the Worker has no service binding ${name} to the HollwarePreview entrypoint: add it to the env of cloudflare.config.ts as bindings.worker() (to services in a wrangler.jsonc).`,
  )
}

function cookieName(url: URL): string {
  return isSecureRequest(url) ? PREVIEW_COOKIE : LOCAL_PREVIEW_COOKIE
}

function isEmbedded(url: URL): boolean {
  return url.searchParams.get(PREVIEW_EMBED_PARAM) === '1'
}

/**
 * The session of a preview in the admin's frame, `?hollware-session=hw_pvs_…&hollware-embed=1`,
 * or `undefined`: the page renders with it for that request only.
 */
export function embeddedPreviewSession(url: URL | string): string | undefined {
  const at = typeof url === 'string' ? new URL(url) : url
  if (!isEmbedded(at)) return undefined
  const session = at.searchParams.get(PREVIEW_SESSION_PARAM)
  return session !== null && SESSION_SHAPE.test(session) ? session : undefined
}

/**
 * The session of the preview a request is in: the one of the admin's frame in its URL, or the one
 * its cookie holds, or `undefined`.
 */
export function previewSessionOf(request: Request): string | undefined {
  const embedded = embeddedPreviewSession(request.url)
  if (embedded !== undefined) return embedded
  const header = request.headers.get('cookie')
  if (header === null) return undefined
  const name = cookieName(new URL(request.url))
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at === -1 || part.slice(0, at).trim() !== name) continue
    const value = part.slice(at + 1).trim()
    return SESSION_SHAPE.test(value) ? value : undefined
  }
  return undefined
}

/** The reads of a preview as a `HollwareReader`, so `createHollware` reads the candidate. */
export function candidateReader(
  preview: HollwarePreviewReader,
  scope: PreviewScope,
): HollwareReader {
  return {
    getEntry: (_site, ...rest) => preview.getEntry(scope, ...rest),
    listEntries: (_site, ...rest) => preview.listEntries(scope, ...rest),
    getTranslations: (_site, ...rest) => preview.getTranslations(scope, ...rest),
    getNavigation: (_site, ...rest) => preview.getNavigation(scope, ...rest),
    resolvePath: (_site, ...rest) => preview.resolvePath(scope, ...rest),
    getMenu: (_site, ...rest) => preview.getMenu(scope, ...rest),
    describeSite: () => preview.describeSite(scope),
    search: (_site, ...rest) => preview.search(scope, ...rest),
    listRedirects: (_site, ...rest) => preview.listRedirects(scope, ...rest),
  }
}

function sessionCookie(url: URL, session: string, maxAge: number): string {
  const secure = isSecureRequest(url)
  return `${cookieName(url)}=${session}; Path=/; HttpOnly;${secure ? ' Secure;' : ''} SameSite=Lax; Max-Age=${maxAge}`
}

/** The `Set-Cookie` that ends the preview of a ChangeSet in this browser. */
export function clearedSessionCookie(url: URL | string): string {
  return sessionCookie(typeof url === 'string' ? new URL(url) : url, '', 0)
}

function withoutTicket(url: URL): string {
  const kept = new URLSearchParams(url.search)
  kept.delete(PREVIEW_QUERY_PARAM)
  const query = kept.toString()
  const path = `/${url.pathname.replace(/^[/\\]+/, '')}`
  return query === '' ? path : `${path}?${query}`
}

const CACHE_BUSTING_PARAM = 'hollware-view'

function withNonce(location: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  const nonce = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
  return `${location}${location.includes('?') ? '&' : '?'}${CACHE_BUSTING_PARAM}=${nonce}`
}

const PRIVATE: Array<[string, string]> = [
  ['cache-control', 'private, no-store'],
  ['referrer-policy', 'no-referrer'],
  ['x-robots-tag', 'noindex'],
]

function page(status: number, body: string, headers: Array<[string, string]> = []): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Preview</title></head><body>${body}</body></html>`,
    {
      status,
      headers: [...PRIVATE, ['content-type', 'text/html; charset=utf-8'], ...headers],
    },
  )
}

/**
 * The answer to the link of a preview of a ChangeSet, `?hollware-preview=hw_pvt_…`, or `null`
 * for any other request. A GET answers a page whose form POSTs the link back, so a scanner or a
 * prefetch that only GETs never uses it up. The POST, from the same origin, exchanges the ticket
 * for a session with Hollware, once, and answers `303` to the same URL without it, plus `hollware-view=<random>` so no cache in
 * front of the site holds that URL, with the session in the cookie `__Host-hollware-changeset` until it expires. A link Hollware refuses
 * answers `403` and ends any preview. With `hollware-embed=1`, the link of the admin's frame,
 * the POST needs no origin and sets no cookie: the `303` carries the session in
 * `hollware-session`, for the page in the frame only. Every answer is `private, no-store`, with no
 * referrer.
 */
export async function changesetPreviewResponse(
  request: Request,
  options: { readonly site: string; readonly preview: HollwarePreviewReader },
): Promise<Response | null> {
  const url = new URL(request.url)
  const ticket = url.searchParams.get(PREVIEW_QUERY_PARAM)
  if (!isPreviewTicket(ticket)) return null
  if (request.method === 'GET' || request.method === 'HEAD') {
    return page(
      200,
      '<form method="post"><p>This link opens a preview of the site, once.</p><button type="submit">Open the preview</button></form><script>document.forms[0].submit()</script>',
    )
  }
  if (request.method !== 'POST') return null
  const embedded = isEmbedded(url)
  if (!embedded && request.headers.get('origin') !== url.origin) {
    return page(403, '<p>Open the preview link itself, in the browser that will look at it.</p>')
  }
  try {
    const opened = await options.preview.redeem(options.site, ticket, url.origin)
    if (embedded) {
      const framed = new URL(withoutTicket(url), url)
      framed.searchParams.set(PREVIEW_SESSION_PARAM, opened.session)
      return new Response(null, {
        status: 303,
        headers: [...PRIVATE, ['location', `${framed.pathname}${framed.search}`]],
      })
    }
    const seconds = Math.max(0, Math.floor((Date.parse(opened.expiresAt) - Date.now()) / 1000))
    return new Response(null, {
      status: 303,
      headers: [
        ...PRIVATE,
        ['location', withNonce(withoutTicket(url))],
        ['set-cookie', sessionCookie(url, opened.session, seconds)],
      ],
    })
  } catch (error) {
    if (!isPreviewRefusal(error)) throw error
    return page(403, '<p>This preview link cannot be opened any more: ask for a new one.</p>', [
      ['set-cookie', clearedSessionCookie(url)],
    ])
  }
}
