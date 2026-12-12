import { PREVIEW_QUERY_PARAM } from '@hollware/core'
import {
  changesetPreviewResponse,
  clearedSessionCookie,
  embeddedPreviewSession,
  isPreviewRefusal,
  isPreviewTicket,
  previewSessionOf,
  type HollwarePreviewReader,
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
  /** Set by `refusePreview`: the response ends the preview. */
  hollwarePreviewRefused: boolean
  /**
   * The preview the visitor is in, from its cookie or the URL of the admin's frame: pass it as
   * `changeset` to `getLiveEntry` and `getLiveCollection`.
   */
  hollwareChangeset: ChangesetPreview | undefined
}

/** What `hollwarePreview` needs to open preview links. */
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
 * - The link of a preview (`?hollware-preview=hw_pvt_…`) is answered by
 *   `changesetPreviewResponse`: a page that POSTs it back, then the session in the cookie
 *   `__Host-hollware-changeset`, or, in the admin's frame, in the URL.
 * - A request in a preview puts it on `Astro.locals.hollwareChangeset`, and its response is
 *   `private, no-store`, with no referrer when the session is in the URL.
 * - A page that gets a refusal from Hollware calls `refusePreview(Astro.locals, error)`: the
 *   response ends the preview.
 */
export function hollwarePreview(options: HollwarePreviewOptions): MiddlewareHandler {
  return async (context, next) => {
    const { request, url, locals } = context
    if (isPreviewTicket(url.searchParams.get(PREVIEW_QUERY_PARAM))) {
      const { preview } = options
      const opened = await changesetPreviewResponse(request, {
        site: options.site,
        preview: typeof preview === 'function' ? preview() : preview,
      })
      if (opened !== null) return opened
    }
    const session = previewSessionOf(request)
    const slot: HollwarePreviewLocals = Object.assign(locals, {
      hollwarePreviewRefused: false,
      hollwareChangeset: session === undefined ? undefined : { session, origin: url.origin },
    })
    const response = await next()
    if (session === undefined) return response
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
}

/**
 * Tells the middleware that Hollware refused the page's preview, when `error` (the `error` of
 * `getLiveEntry`) says it expired or is not valid, so the response ends it.
 */
export function refusePreview(locals: HollwarePreviewLocals, error: unknown): void {
  if (isPreviewRefusal(error)) locals.hollwarePreviewRefused = true
}
