/**
 * Whether the cookie is `Secure` on a request for this URL: always, but on `http://localhost` and
 * `http://127.0.0.1`, so local development works over plain HTTP.
 */
export function isSecureRequest(url: URL | string): boolean {
  const { protocol, hostname } = typeof url === 'string' ? new URL(url) : url
  return !(protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1'))
}

/**
 * Whether an error is Hollware's refusal of a preview as expired or invalid, its code
 * `invalid_preview` (over the binding, or over HTTP as a `HollwareClientError`), looking through
 * `cause`.
 */
export function isPreviewRefusal(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth++) {
    if (Reflect.get(current, 'code') === 'invalid_preview') return true
    current = Reflect.get(current, 'cause')
  }
  return false
}
