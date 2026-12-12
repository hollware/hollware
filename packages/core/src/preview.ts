export const PREVIEW_TOKEN_PREFIX = 'hw_prv_'

/** The query parameter a site's page takes the token from. */
export const PREVIEW_QUERY_PARAM = 'hollware-preview'

/**
 * The query parameter, `1`, that asks a site to render a preview link in place for the admin's
 * frame, reading the token for that request only, instead of exchanging it for a cookie.
 */
export const PREVIEW_EMBED_PARAM = 'hollware-embed'

/**
 * The query parameter that carries the session of a preview opened in the admin's frame, where a
 * cookie of the site may not reach: with `hollware-embed=1`, for that request only.
 */
export const PREVIEW_SESSION_PARAM = 'hollware-session'

export const PREVIEW_READY_MESSAGE = 'hollware:preview-ready'

export const PREVIEW_ENTRY_MESSAGE = 'hollware:preview-entry'

export const PREVIEW_TTL_SECONDS = 3600

export const PREVIEW_SECRET_MIN_LENGTH = 32

/** Why a token was not accepted: for the log of the operator, never for the caller. */
export type PreviewRefusal = 'no_secret' | 'malformed' | 'signature' | 'site' | 'expired'

export type PreviewCheck =
  | { readonly ok: true; readonly entryId: string; readonly expiresAt: string }
  | { readonly ok: false; readonly reason: PreviewRefusal }

/** Whether a Worker's secret can sign previews: present and long enough. */
export function canSignPreviews(secret: string | undefined): secret is string {
  return secret !== undefined && secret.length >= PREVIEW_SECRET_MIN_LENGTH
}

const encoder = new TextEncoder()

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
    return Uint8Array.from(binary, (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

async function keyFor(secret: string, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(info) },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  )
}

async function sign(
  secret: string,
  info: string,
  prefix: string,
  claims: Record<string, unknown>,
): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)))
  const mac = await crypto.subtle.sign('HMAC', await keyFor(secret, info), encoder.encode(payload))
  return `${prefix}${payload}.${toBase64Url(new Uint8Array(mac))}`
}

async function verify(
  secret: string,
  info: string,
  prefix: string,
  token: string,
): Promise<Record<string, unknown> | 'malformed' | 'signature'> {
  if (!token.startsWith(prefix)) return 'malformed'
  const parts = token.slice(prefix.length).split('.')
  const [payload, signature] = parts
  if (parts.length !== 2 || payload === undefined || signature === undefined) return 'malformed'
  const mac = fromBase64Url(signature)
  const body = fromBase64Url(payload)
  if (mac === null || body === null) return 'malformed'
  const signed = await crypto.subtle.verify(
    'HMAC',
    await keyFor(secret, info),
    mac,
    encoder.encode(payload),
  )
  if (!signed) return 'signature'
  try {
    const claims: unknown = JSON.parse(new TextDecoder().decode(body))
    return isRecord(claims) ? claims : 'malformed'
  } catch {
    return 'malformed'
  }
}

const entryInfo = (site: string) => `hollware preview\n${site}`

const sessionInfo = (site: string) => `hollware changeset preview\n${site}`

/** A token for one entry of one site, valid for `PREVIEW_TTL_SECONDS` from `now`. */
export async function makePreviewToken(input: {
  readonly secret: string
  readonly site: string
  readonly entryId: string
  readonly now: Date
}): Promise<{ readonly token: string; readonly expiresAt: string }> {
  if (!canSignPreviews(input.secret)) {
    throw new Error(`HOLLWARE_SECRET must be at least ${PREVIEW_SECRET_MIN_LENGTH} characters.`)
  }
  const expires = Math.floor(input.now.getTime() / 1000) + PREVIEW_TTL_SECONDS
  return {
    token: await sign(input.secret, entryInfo(input.site), PREVIEW_TOKEN_PREFIX, {
      s: input.site,
      e: input.entryId,
      x: expires,
    }),
    expiresAt: new Date(expires * 1000).toISOString(),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Checks a token for a site. The signature is verified (in constant time, by `crypto.subtle`)
 * before the payload is parsed, under the key of the site that is asked: a token made for another
 * site fails there. The entry the token names is the caller's to compare with the entry it read.
 */
export async function verifyPreviewToken(input: {
  readonly secret: string | undefined
  readonly site: string
  readonly token: string
  readonly now: Date
}): Promise<PreviewCheck> {
  if (!canSignPreviews(input.secret)) return { ok: false, reason: 'no_secret' }
  const claims = await verify(
    input.secret,
    entryInfo(input.site),
    PREVIEW_TOKEN_PREFIX,
    input.token,
  )
  if (typeof claims === 'string') return { ok: false, reason: claims }
  if (
    typeof claims['s'] !== 'string' ||
    typeof claims['e'] !== 'string' ||
    typeof claims['x'] !== 'number'
  ) {
    return { ok: false, reason: 'malformed' }
  }
  if (claims['s'] !== input.site) return { ok: false, reason: 'site' }
  if (Math.floor(input.now.getTime() / 1000) >= claims['x']) return { ok: false, reason: 'expired' }
  return {
    ok: true,
    entryId: claims['e'],
    expiresAt: new Date(claims['x'] * 1000).toISOString(),
  }
}

export const PREVIEW_SESSION_PREFIX = 'hw_pvs_'

/** The cookie a site keeps the session of a preview in: only over HTTPS, and only for its host. */
export const PREVIEW_COOKIE = '__Host-hollware-changeset'

/** Seconds a preview link of a ChangeSet can wait to be opened, once. */
export const PREVIEW_TICKET_TTL_SECONDS = 900

/** What a preview shows: the candidate of a ChangeSet at one generation, or the draft of one entry. */
export type PreviewTarget =
  | { readonly changeset: string; readonly generation: number }
  | { readonly entry: string }

export type PreviewSessionCheck =
  | {
      readonly ok: true
      readonly target: PreviewTarget
      readonly origin: string
      readonly expiresAt: string
    }
  | { readonly ok: false; readonly reason: PreviewRefusal }

function claimsOf(target: PreviewTarget): Record<string, unknown> {
  return 'entry' in target ? { e: target.entry } : { c: target.changeset, g: target.generation }
}

function targetOf(claims: Record<string, unknown>): PreviewTarget | null {
  const { c: changeset, g: generation, e: entry } = claims
  if (typeof entry === 'string') return { entry }
  if (typeof changeset === 'string' && typeof generation === 'number') {
    return { changeset, generation }
  }
  return null
}

/**
 * The session a preview link is exchanged for: what it shows of one site, on one origin, for
 * `PREVIEW_TTL_SECONDS` from `now`.
 */
export async function makePreviewSession(input: {
  readonly secret: string
  readonly site: string
  readonly target: PreviewTarget
  readonly origin: string
  readonly now: Date
}): Promise<{ readonly session: string; readonly expiresAt: string }> {
  if (!canSignPreviews(input.secret)) {
    throw new Error(`HOLLWARE_SECRET must be at least ${PREVIEW_SECRET_MIN_LENGTH} characters.`)
  }
  const expires = Math.floor(input.now.getTime() / 1000) + PREVIEW_TTL_SECONDS
  return {
    session: await sign(input.secret, sessionInfo(input.site), PREVIEW_SESSION_PREFIX, {
      s: input.site,
      ...claimsOf(input.target),
      o: input.origin,
      x: expires,
    }),
    expiresAt: new Date(expires * 1000).toISOString(),
  }
}

/**
 * Checks the session of a preview for a site, under a key of its own: neither a session of
 * another site nor a preview token of an entry passes. What it shows and the origin it names are
 * the caller's to compare.
 */
export async function verifyPreviewSession(input: {
  readonly secret: string | undefined
  readonly site: string
  readonly session: string
  readonly now: Date
}): Promise<PreviewSessionCheck> {
  if (!canSignPreviews(input.secret)) return { ok: false, reason: 'no_secret' }
  const claims = await verify(
    input.secret,
    sessionInfo(input.site),
    PREVIEW_SESSION_PREFIX,
    input.session,
  )
  if (typeof claims === 'string') return { ok: false, reason: claims }
  const { s: site, o: origin, x: expires } = claims
  const target = targetOf(claims)
  if (
    typeof site !== 'string' ||
    target === null ||
    typeof origin !== 'string' ||
    typeof expires !== 'number'
  ) {
    return { ok: false, reason: 'malformed' }
  }
  if (site !== input.site) return { ok: false, reason: 'site' }
  if (Math.floor(input.now.getTime() / 1000) >= expires) return { ok: false, reason: 'expired' }
  return { ok: true, target, origin, expiresAt: new Date(expires * 1000).toISOString() }
}
