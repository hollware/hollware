import { decodePartialCBOR, type CBORType } from '@levischuck/tiny-cbor'

import { base64url } from './secrets.ts'

type Bytes = Uint8Array<ArrayBuffer>

export interface Created {
  readonly id: string
  readonly rawId: string
  readonly type: string
  readonly response: {
    readonly clientDataJSON: string
    readonly attestationObject: string
    readonly transports?: readonly string[]
  }
}

export interface Asserted {
  readonly id: string
  readonly rawId: string
  readonly type: string
  readonly response: {
    readonly clientDataJSON: string
    readonly authenticatorData: string
    readonly signature: string
  }
}

export interface Expected {
  readonly challenge: string
  readonly origin: string
  readonly rpId: string
}

interface AuthenticatorData {
  readonly counter: number
  readonly credential: { readonly id: Bytes; readonly publicKey: Bytes } | null
}

const USER_PRESENT = 0x01
const USER_VERIFIED = 0x04
const BACKUP_ELIGIBLE = 0x08
const BACKED_UP = 0x10
const ATTESTED = 0x40
const EXTENDED = 0x80

const EDDSA = -8
const ES256 = -7
const RS256 = -257

const TIMEOUT_MS = 60_000

function fromBase64url(text: unknown): Bytes {
  if (typeof text !== 'string' || !/^[\w-]+$/.test(text)) throw new Error('not base64url')
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
}

function concat(...parts: readonly Uint8Array[]): Bytes {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}

async function sha256(bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
}

function newChallenge(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

export function creationOptions(input: {
  readonly rpId: string
  readonly rpName: string
  readonly userName: string
  readonly userHandle: Uint8Array
  readonly exclude: readonly string[]
}) {
  return {
    challenge: newChallenge(),
    rp: { name: input.rpName, id: input.rpId },
    user: { id: base64url(input.userHandle), name: input.userName, displayName: '' },
    pubKeyCredParams: [EDDSA, ES256, RS256].map((alg) => ({ alg, type: 'public-key' })),
    timeout: TIMEOUT_MS,
    attestation: 'none',
    excludeCredentials: input.exclude.map((id) => ({ id, type: 'public-key' })),
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'preferred',
    },
    extensions: { credProps: true },
    hints: [],
  }
}

export function requestOptions(rpId: string) {
  return {
    rpId,
    challenge: newChallenge(),
    timeout: TIMEOUT_MS,
    userVerification: 'preferred',
  }
}

function checkClient(
  answer: Created | Asserted,
  type: 'webauthn.create' | 'webauthn.get',
  expected: Expected,
): Bytes {
  if (typeof answer.id !== 'string' || answer.id === '' || answer.id !== answer.rawId) {
    throw new Error('the credential id is not the raw id')
  }
  if (answer.type !== 'public-key') throw new Error('not a public key')
  const bytes = fromBase64url(answer.response.clientDataJSON)
  const client = JSON.parse(new TextDecoder().decode(bytes))
  if (client.type !== type) throw new Error('another ceremony')
  if (client.challenge !== expected.challenge) throw new Error('another challenge')
  if (client.origin !== expected.origin) throw new Error('another origin')
  if (client.crossOrigin === true || client.topOrigin !== undefined) {
    throw new Error('made inside the page of another origin')
  }
  return bytes
}

async function readAuthenticator(bytes: Bytes, rpId: string): Promise<AuthenticatorData> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const site = await sha256(new TextEncoder().encode(rpId))
  if (site.some((byte, at) => byte !== bytes[at])) throw new Error('another relying party')
  const flags = view.getUint8(32)
  if ((flags & USER_PRESENT) === 0) throw new Error('nobody was present')
  if ((flags & USER_VERIFIED) === 0) throw new Error('the person was not verified')
  if ((flags & BACKED_UP) !== 0 && (flags & BACKUP_ELIGIBLE) === 0) {
    throw new Error('backed up and not eligible for it')
  }
  let end = 37
  let credential: AuthenticatorData['credential'] = null
  if ((flags & ATTESTED) !== 0) {
    const keyAt = 55 + view.getUint16(53)
    end = keyAt + decodePartialCBOR(bytes, keyAt)[1]
    credential = { id: bytes.slice(55, keyAt), publicKey: bytes.slice(keyAt, end) }
  }
  if ((flags & EXTENDED) !== 0) end += decodePartialCBOR(bytes, end)[1]
  if (end !== bytes.length) throw new Error('the authenticator data does not end where it says')
  return { counter: view.getUint32(33), credential }
}

function mapOf(bytes: Bytes): Map<string | number, CBORType> {
  const [value, length] = decodePartialCBOR(bytes, 0)
  if (!(value instanceof Map) || length !== bytes.length) throw new Error('not one CBOR map')
  return value
}

function bytesOf(map: Map<string | number, CBORType>, key: string | number): Bytes {
  const value = map.get(key)
  if (!(value instanceof Uint8Array)) throw new Error('not bytes')
  return concat(value)
}

async function verifierOf(
  publicKey: Bytes,
): Promise<(signature: Bytes, signed: Bytes) => Promise<boolean>> {
  const cose = mapOf(publicKey)
  const algorithm = cose.get(3)
  const type = cose.get(1)
  if (algorithm === ES256 && type === 2 && cose.get(-1) === 1) {
    const point = concat(new Uint8Array([4]), bytesOf(cose, -2), bytesOf(cose, -3))
    const ecdsa = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }
    const key = await crypto.subtle.importKey('raw', point, ecdsa, false, ['verify'])
    return async (signature, signed) =>
      crypto.subtle.verify(ecdsa, key, rawSignature(signature), signed)
  }
  if (algorithm === EDDSA && type === 1 && cose.get(-1) === 6) {
    const key = await crypto.subtle.importKey('raw', bytesOf(cose, -2), 'Ed25519', false, [
      'verify',
    ])
    return async (signature, signed) => crypto.subtle.verify('Ed25519', key, signature, signed)
  }
  if (algorithm === RS256 && type === 3) {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: base64url(bytesOf(cose, -1)), e: base64url(bytesOf(cose, -2)) },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    return async (signature, signed) =>
      crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed)
  }
  throw new Error('a key Hollware does not take')
}

function rawSignature(der: Bytes): Bytes {
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error('not a DER sequence')
  const raw = new Uint8Array(64)
  let at = 2
  for (const end of [32, 64]) {
    const length = der[at + 1] ?? 0
    const integer = der.slice(at + 2, at + 2 + length)
    const [first = 0x80, second = 0x80] = integer
    if (der[at] !== 2 || first > 0x7f || (first === 0 && second < 0x80)) {
      throw new Error('not a positive DER integer')
    }
    const digits = first === 0 ? integer.slice(1) : integer
    if (digits.length > 32) throw new Error('an integer longer than the curve')
    raw.set(digits, end - digits.length)
    at += 2 + length
  }
  if (at !== der.length) throw new Error('more than two integers')
  return raw
}

export async function checkCreated(
  answer: Created,
  expected: Expected,
): Promise<{
  readonly credentialId: string
  readonly publicKey: string
  readonly counter: number
  readonly transports: readonly string[]
}> {
  checkClient(answer, 'webauthn.create', expected)
  const attestation = mapOf(fromBase64url(answer.response.attestationObject))
  const { credential, counter } = await readAuthenticator(
    bytesOf(attestation, 'authData'),
    expected.rpId,
  )
  if (credential === null || base64url(credential.id) !== answer.id) {
    throw new Error('no credential of this id')
  }
  await verifierOf(credential.publicKey)
  const { transports } = answer.response
  return {
    credentialId: answer.id,
    publicKey: base64url(credential.publicKey),
    counter,
    transports: Array.isArray(transports)
      ? transports.filter((transport) => typeof transport === 'string')
      : [],
  }
}

export async function checkAsserted(
  answer: Asserted,
  expected: Expected,
  passkey: { readonly publicKey: string; readonly counter: number },
): Promise<{ readonly counter: number }> {
  const client = checkClient(answer, 'webauthn.get', expected)
  const data = fromBase64url(answer.response.authenticatorData)
  const { counter } = await readAuthenticator(data, expected.rpId)
  if ((counter > 0 || passkey.counter > 0) && counter <= passkey.counter) {
    throw new Error('the counter went back')
  }
  const verify = await verifierOf(fromBase64url(passkey.publicKey))
  const signed = concat(data, await sha256(client))
  if (!(await verify(fromBase64url(answer.response.signature), signed))) {
    throw new Error('the signature does not verify')
  }
  return { counter }
}
