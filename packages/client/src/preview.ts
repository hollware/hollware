import { PREVIEW_EMBED_PARAM, PREVIEW_QUERY_PARAM } from '@hollware/core'

/** The cookie that holds the token of a preview, on the site's own origin. */
export const PREVIEW_COOKIE = 'hollware_preview'

export const PREVIEW_COOKIE_MAX_AGE = 3600

const TOKEN_SHAPE = /^hw_prv_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

const TICKET_SHAPE = /^hw_pvt_[0-9a-z]{52}$/

export function isPreviewToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_SHAPE.test(value)
}

/**
 * The preview token of a `Cookie` request header, or `undefined`: none, or one that is not shaped
 * like a token.
 */
export function previewTokenFromCookie(header: string | null | undefined): string | undefined {
  if (header === null || header === undefined) return undefined
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at === -1 || part.slice(0, at).trim() !== PREVIEW_COOKIE) continue
    const value = part.slice(at + 1).trim()
    return isPreviewToken(value) ? value : undefined
  }
  return undefined
}

/**
 * The token of a link for the admin's live preview, `?hollware-preview=<token>&hollware-embed=1`,
 * or `undefined`: the page renders in place with it, for that request only, and no cookie is set.
 * A value not shaped like a token is no embedded preview.
 */
export function embeddedPreviewToken(url: URL | string): string | undefined {
  const { searchParams } = typeof url === 'string' ? new URL(url) : url
  if (searchParams.get(PREVIEW_EMBED_PARAM) !== '1') return undefined
  const token = searchParams.get(PREVIEW_QUERY_PARAM)
  return isPreviewToken(token) ? token : undefined
}

/** What to answer a request that carries `?hollware-preview=`. */
export interface PreviewExchange {
  /** The path and query of the same URL without the parameter, other parameters kept in order. */
  readonly location: string
  /** The token, when it is shaped like one; `undefined` when it is not, and no cookie is set. */
  readonly token: string | undefined
}

/**
 * The exchange of a URL that carries `?hollware-preview=<token>`: where to redirect (`303`) and
 * the token to keep in a cookie, or `undefined` when the URL has no such parameter, or embeds the
 * preview (`embeddedPreviewToken`), which renders in place. The token is not checked here: only
 * Hollware can, when the page reads.
 */
export function exchangePreviewLink(
  url: URL | string,
  makeNonce: () => string = nonce,
): PreviewExchange | undefined {
  if (embeddedPreviewToken(url) !== undefined) return undefined
  const { pathname: asked, search } = typeof url === 'string' ? new URL(url) : url
  const pathname = pathOnThisHost(asked)
  const kept: string[] = []
  let found: string | undefined
  let seen = false
  for (const pair of search.slice(1).split('&')) {
    if (pair === '') continue
    const at = pair.indexOf('=')
    const key = at === -1 ? pair : pair.slice(0, at)
    if (safeDecode(key) !== PREVIEW_QUERY_PARAM) {
      kept.push(pair)
      continue
    }
    if (seen) continue
    seen = true
    found = at === -1 ? '' : safeDecode(pair.slice(at + 1))
  }
  if (!seen || TICKET_SHAPE.test(found ?? '')) return undefined
  if (isPreviewToken(found)) kept.push(`${CACHE_BUSTING_PARAM}=${makeNonce()}`)
  return {
    location: kept.length === 0 ? pathname : `${pathname}?${kept.join('&')}`,
    token: isPreviewToken(found) ? found : undefined,
  }
}

const CACHE_BUSTING_PARAM = 'hollware-view'

function pathOnThisHost(path: string): string {
  return `/${path.replace(/^[/\\]+/, '')}`
}

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '))
  } catch {
    return text
  }
}

/**
 * Whether the cookie is `Secure` on a request for this URL: always, but on `http://localhost` and
 * `http://127.0.0.1`, so local development works over plain HTTP.
 */
export function isSecureRequest(url: URL | string): boolean {
  const { protocol, hostname } = typeof url === 'string' ? new URL(url) : url
  return !(protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1'))
}

export function previewCookie(token: string, options: { readonly secure: boolean }): string {
  return cookieLine(token, PREVIEW_COOKIE_MAX_AGE, options.secure)
}

/** The `Set-Cookie` that removes the cookie. */
export function clearedPreviewCookie(options: { readonly secure: boolean }): string {
  return cookieLine('', 0, options.secure)
}

function cookieLine(value: string, maxAge: number, secure: boolean): string {
  return `${PREVIEW_COOKIE}=${value}; Path=/; HttpOnly;${secure ? ' Secure;' : ''} SameSite=Lax; Max-Age=${maxAge}`
}

/** The headers of the redirect that exchanges a preview link: no cache, and no `Referer` to follow. */
export function exchangeHeaders(
  exchange: PreviewExchange,
  url: URL | string,
): Array<[string, string]> {
  const headers: Array<[string, string]> = [
    ['location', exchange.location],
    ['cache-control', 'no-store'],
    ['referrer-policy', 'no-referrer'],
  ]
  if (exchange.token !== undefined) {
    headers.push(['set-cookie', previewCookie(exchange.token, { secure: isSecureRequest(url) })])
  }
  return headers
}

/**
 * Whether an error is Hollware's refusal of a token as expired or invalid, its code
 * `invalid_preview` (over the binding, or over HTTP as a `HollwareClientError`), looking through
 * `cause`. A token for another entry is no refusal: Hollware answers that entry published, and
 * the cookie stays.
 */
export function isPreviewRefusal(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth++) {
    if (Reflect.get(current, 'code') === 'invalid_preview') return true
    current = Reflect.get(current, 'cause')
  }
  return false
}
