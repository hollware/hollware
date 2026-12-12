import {
  clearedSessionCookie,
  embeddedPreviewSession,
  previewSessionOf,
} from './changeset-preview.ts'
import { isPreviewRefusal } from './preview.ts'

/** Whether the request is in a preview: its cookie, or the URL of the admin's frame, holds a session. */
export function isPreviewRequest(request: Request): boolean {
  return previewSessionOf(request) !== undefined
}

/**
 * The headers a page of a visitor who previews must carry: `Cache-Control: private, no-store`
 * whatever Hollware answered, `Referrer-Policy: no-referrer` when the session is in the URL (the
 * admin's frame), and the `Set-Cookie` that ends the preview when `error` is a refusal. Outside a
 * preview it is empty, so a published page is cached as usual. Merge it into the headers of the
 * response (a `Headers` is what `data()`, `Response` and `NextResponse` take).
 */
export function previewHeaders(request: Request, error?: unknown): Headers {
  const headers = new Headers()
  if (!isPreviewRequest(request)) return headers
  headers.set('cache-control', 'private, no-store')
  if (embeddedPreviewSession(request.url) !== undefined) {
    headers.set('referrer-policy', 'no-referrer')
  }
  if (isPreviewRefusal(error)) headers.append('set-cookie', clearedSessionCookie(request.url))
  return headers
}
