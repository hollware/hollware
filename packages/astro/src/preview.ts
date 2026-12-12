import { PREVIEW_QUERY_PARAM } from '@hollware/core'
import {
  changesetPreviewResponse,
  embeddedPreviewSession,
  isPreviewTicket,
  clearedSessionCookie,
  previewSessionOf,
  type HollwarePreviewReader,
  clearedPreviewCookie,
  embeddedPreviewToken,
  exchangeHeaders,
  exchangePreviewLink,
  isPreviewRefusal,
  isSecureRequest,
  previewTokenFromCookie,
} from '@hollware/client'
import type { MiddlewareHandler } from 'astro'
import type { ChangesetPreview } from './source.ts'

/**
 * What `hollwarePreview()` puts on `Astro.locals`. Declare it in the site's `src/env.d.ts`:
 *
 * ```ts
 * import type { HollwarePreviewLocals } from '@hollware/astro'
 * declare global {
 *   namespace App {
 *     interface Locals extends HollwarePreviewLocals {}
 *   }
 * }
 * ```
 */
export interface HollwarePreviewLocals {
  /** The preview token of the visitor's cookie: pass it to `getLiveEntry('blog', { id, preview })`. */
  hollwarePreview: string | undefined
  /** Set by `refusePreview`: the response clears the cookie. */
  hollwarePreviewRefused: boolean
  /**
   * The preview of a ChangeSet the visitor is in, from its cookie: pass it as `changeset` to
   * `getLiveEntry` and `getLiveCollection`.
   */
  hollwareChangeset: ChangesetPreview | undefined
}

/** What `hollwarePreview` needs to open the preview links of ChangeSets. */
export interface HollwarePreviewOptions {
  readonly site: string
  /** `() => hollwarePreviewBinding(env.HOLLWARE_PREVIEW)`. */
  readonly preview: HollwarePreviewReader | (() => HollwarePreviewReader)
}

/**
 * The middleware of previews, for `src/middleware.ts`: `export const onRequest =
 * hollwarePreview({ site, preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW) })`, or
 * `sequence(hollwarePreview(...), ...)`.
 *
 * - With `options`, the link of a preview of a ChangeSet (`?hollware-preview=hw_pvt_…`) is
 *   answered by `changesetPreviewResponse`: a page that POSTs it back, then the session in the
 *   cookie `__Host-hollware-changeset`. A request with that cookie puts the preview on
 *   `Astro.locals.hollwareChangeset`, its response is `private, no-store`, and a page that gets
 *   a refusal calls `refusePreview` to clear the cookie.
 * - A GET with `?hollware-preview=<token>` (the link of the admin's "Open the draft in a new tab") is
 *   answered `303` to the same URL without the parameter, with the token in the `hollware_preview`
 *   cookie (HttpOnly, SameSite=Lax, an hour, Secure but on http://localhost and
 *   http://127.0.0.1), `no-store` and `Referrer-Policy: no-referrer`. The token is not checked:
 *   Hollware does, when the page reads. A value not shaped like a token sets no cookie.
 * - Any later request puts the cookie's token on `Astro.locals.hollwarePreview`, and its response
 *   is `no-store`.
 * - A GET with `?hollware-preview=<token>&hollware-embed=1` (the admin's live preview, in a frame)
 *   is rendered in place: the token goes on `Astro.locals.hollwarePreview` for that request only,
 *   no cookie is set, and the response is `no-store` with `Referrer-Policy: no-referrer`.
 * - A page that gets a refusal from Hollware calls `refusePreview(Astro.locals, error)`: when
 *   the token expired or is not valid, the response clears the cookie. A token for another entry
 *   is no refusal: Hollware answers that entry published.
 */
export function hollwarePreview(options?: HollwarePreviewOptions): MiddlewareHandler {
  return async (context, next) => {
    const { request, url, locals } = context
    if (options !== undefined && isPreviewTicket(url.searchParams.get(PREVIEW_QUERY_PARAM))) {
      const { preview } = options
      const opened = await changesetPreviewResponse(request, {
        site: options.site,
        preview: typeof preview === 'function' ? preview() : preview,
      })
      if (opened !== null) return opened
    }
    const session = options === undefined ? undefined : previewSessionOf(request)
    if (request.method === 'GET' || request.method === 'HEAD') {
      const exchange = exchangePreviewLink(url)
      if (exchange !== undefined) {
        return new Response(null, { status: 303, headers: exchangeHeaders(exchange, url) })
      }
    }
    const embedded = embeddedPreviewToken(url)
    const token = embedded ?? previewTokenFromCookie(request.headers.get('cookie'))
    const slot: HollwarePreviewLocals = Object.assign(locals, {
      hollwarePreview: token,
      hollwarePreviewRefused: false,
      hollwareChangeset: session === undefined ? undefined : { session, origin: url.origin },
    })
    const response = await next()
    if (session !== undefined) {
      const answer = new Response(response.body, response)
      answer.headers.set('cache-control', 'private, no-store')
      if (embeddedPreviewSession(url) !== undefined) {
        answer.headers.set('referrer-policy', 'no-referrer')
      }
      if (slot.hollwarePreviewRefused) {
        answer.headers.append('set-cookie', clearedSessionCookie(url))
      }
      return answer
    }
    if (token === undefined) return response
    const answer = previewResponse(
      response,
      slot.hollwarePreviewRefused && embedded === undefined,
      url,
    )
    if (embedded !== undefined) answer.headers.set('referrer-policy', 'no-referrer')
    return answer
  }
}

export function previewResponse(page: Response, refused: boolean, url: URL): Response {
  const answer = new Response(page.body, page)
  answer.headers.set('cache-control', 'no-store')
  if (refused) {
    answer.headers.append('set-cookie', clearedPreviewCookie({ secure: isSecureRequest(url) }))
  }
  return answer
}

/**
 * Tells the middleware that Hollware refused the page's token, when `error` (the `error` of
 * `getLiveEntry`) says it expired or is not valid, so the response clears the cookie.
 */
export function refusePreview(locals: HollwarePreviewLocals, error: unknown): void {
  if (isPreviewRefusal(error)) locals.hollwarePreviewRefused = true
}
