import { sha256Hex } from './contracts/hash.ts'

export const PERSONAL_TOKEN_PREFIX = 'hw_pat_'

export const READ_TOKEN_PREFIX = 'hw_read_'

export const AGENT_GRANT_PREFIX = 'hw_agt_'

export const PREVIEW_TICKET_PREFIX = 'hw_pvt_'

/** Minutes an agent's grant lasts, from the delivery that carries it. */
export const AGENT_GRANT_TTL_MINUTES = 60

/** Days until a new personal token expires, unless whoever creates it asks for another expiry. */
export const PERSONAL_TOKEN_TTL_DAYS = 90

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const SECRET_LENGTH = 52
const TOKEN_PATTERN = /^hw_pat_[0-9a-hjkmnp-tv-z]{52}$/
const READ_TOKEN_PATTERN = /^hw_read_[0-9a-hjkmnp-tv-z]{52}$/
const AGENT_GRANT_PATTERN = /^hw_agt_[0-9a-hjkmnp-tv-z]{52}$/
const PREVIEW_TICKET_PATTERN = /^hw_pvt_[0-9a-hjkmnp-tv-z]{52}$/

/**
 * A new personal token. Each of the 52 random bytes gives one character (its low 5 bits, which
 * are uniform because 256 is a multiple of 32). `random` defaults to `crypto.getRandomValues`;
 * tests pass their own bytes.
 */
export function generatePersonalToken(
  random: Uint8Array = crypto.getRandomValues(new Uint8Array(SECRET_LENGTH)),
): string {
  return PERSONAL_TOKEN_PREFIX + secretOf(random, 'a personal token')
}

/** A new read token, made as a personal token is. */
export function generateReadToken(
  random: Uint8Array = crypto.getRandomValues(new Uint8Array(SECRET_LENGTH)),
): string {
  return READ_TOKEN_PREFIX + secretOf(random, 'a read token')
}

/** A new grant of an agent, made as a personal token is. */
export function generateAgentGrant(
  random: Uint8Array = crypto.getRandomValues(new Uint8Array(SECRET_LENGTH)),
): string {
  return AGENT_GRANT_PREFIX + secretOf(random, 'an agent grant')
}

/** A new preview link of a ChangeSet, made as a personal token is, to be opened once. */
export function generatePreviewTicket(
  random: Uint8Array = crypto.getRandomValues(new Uint8Array(SECRET_LENGTH)),
): string {
  return PREVIEW_TICKET_PREFIX + secretOf(random, 'a preview ticket')
}

function secretOf(random: Uint8Array, what: string): string {
  if (random.length !== SECRET_LENGTH) {
    throw new RangeError(`${what} takes ${SECRET_LENGTH} random bytes, got ${random.length}`)
  }
  let secret = ''
  for (const byte of random) secret += ALPHABET.charAt(byte & 31)
  return secret
}

/** Whether a string has the shape of a personal token. It says nothing about whether one exists. */
export function isPersonalToken(value: string): boolean {
  return TOKEN_PATTERN.test(value)
}

/** Whether a string has the shape of a read token. It says nothing about whether one exists. */
export function isReadToken(value: string): boolean {
  return READ_TOKEN_PATTERN.test(value)
}

/** Whether a string has the shape of an agent's grant. It says nothing about whether one exists. */
export function isAgentGrant(value: string): boolean {
  return AGENT_GRANT_PATTERN.test(value)
}

/** Whether a string has the shape of a preview ticket. It says nothing about whether one exists. */
export function isPreviewTicket(value: string): boolean {
  return PREVIEW_TICKET_PATTERN.test(value)
}

/** The SHA-256 of a token, in lowercase hex: what the `tokens` table stores and looks up. */
export function hashPersonalToken(token: string): Promise<string> {
  return sha256Hex(token)
}

/** What a bounded token's `bounds` column holds, read as Hollware checks it. */
export interface StoredTokenBounds {
  readonly bounds: {
    readonly collections: readonly string[] | null
    readonly paths: readonly string[] | null
    readonly changeset: string | null
  }
  readonly scopes: readonly unknown[]
}

const listed = (value: unknown): value is string[] | null =>
  value === null ||
  (Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === 'string'))

/**
 * The bounds and scopes of a bounded token from its `bounds` column and its `kind`, or `null` when
 * Hollware refuses the token for them: a read token, bounds not JSON, a list empty or not of
 * strings, a ChangeSet not a string, no bound at all, or no list of scopes.
 */
export function parseTokenBounds(json: string, kind: string): StoredTokenBounds | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  const { collections = null, paths = null, changeset = null, scopes } = Object(parsed)
  if (!listed(collections) || !listed(paths) || !Array.isArray(scopes)) return null
  if (changeset !== null && typeof changeset !== 'string') return null
  if (kind === 'read' || (collections === null && paths === null && changeset === null)) return null
  return { bounds: { collections, paths, changeset }, scopes }
}
