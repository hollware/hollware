import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { describe, expect, it } from 'vitest'

import {
  checkAsserted,
  checkCreated,
  creationOptions,
  requestOptions,
} from '../../src/identity/webauthn.ts'
import {
  base64url,
  cbor,
  decode,
  softAuthenticator,
  type Cbor,
  type SoftAlgorithm,
} from '../support/authenticator.ts'

const ORIGIN = 'https://cms.example.com'
const CHALLENGE = 'bm90LXJhbmRvbS1idXQtbG9uZy1lbm91Z2gtMzItYg'
const EXPECTED = { challenge: CHALLENGE, origin: ORIGIN, rpId: 'cms.example.com' }
const ALGORITHMS: readonly SoftAlgorithm[] = ['ES256', 'EdDSA', 'RS256']

type Authenticator = Awaited<ReturnType<typeof softAuthenticator>>
type Created = Awaited<ReturnType<Authenticator['register']>>
type Asserted = Awaited<ReturnType<Authenticator['authenticate']>>

async function made(algorithm: SoftAlgorithm = 'ES256') {
  const authenticator = await softAuthenticator(ORIGIN, algorithm)
  const created = await authenticator.register({ challenge: CHALLENGE, user: { id: 'dXNy' } })
  const passkey = await checkCreated(created, EXPECTED)
  const asserted = await authenticator.authenticate({ challenge: CHALLENGE })
  return { created, passkey, asserted }
}

async function takes(check: Promise<unknown>): Promise<boolean> {
  return check.then(
    () => true,
    () => false,
  )
}

async function libraryTakes(created: Created): Promise<boolean> {
  return verifyRegistrationResponse({
    response: created,
    expectedChallenge: CHALLENGE,
    expectedOrigin: ORIGIN,
    expectedRPID: EXPECTED.rpId,
  }).then(
    (answer) => answer.verified,
    () => false,
  )
}

function flipped(text: string, at: number): string {
  const bytes = decode(text)
  bytes[at] = (bytes[at] ?? 0) ^ 1
  return base64url(bytes)
}

function withClient<T extends Created | Asserted>(answer: T, change: object): T {
  const client = JSON.parse(new TextDecoder().decode(decode(answer.response.clientDataJSON)))
  const clientDataJSON = base64url(
    new TextEncoder().encode(JSON.stringify({ ...client, ...change })),
  )
  return { ...answer, response: { ...answer.response, clientDataJSON } }
}

function attested(entries: readonly (readonly [string, Cbor])[]): string {
  return base64url(new Uint8Array(cbor(new Map<Cbor, Cbor>(entries))))
}

function authenticatorDataOf(created: Created): Uint8Array {
  return decode(created.response.attestationObject).slice(30)
}

function withData(created: Created, change: (data: Uint8Array) => Uint8Array): Created {
  const attestationObject = attested([
    ['fmt', 'none'],
    ['attStmt', new Map()],
    ['authData', change(authenticatorDataOf(created))],
  ])
  return { ...created, response: { ...created.response, attestationObject } }
}

function flags(value: number) {
  return (data: Uint8Array) => data.map((byte, at) => (at === 32 ? value : byte))
}

describe('the options of a ceremony', () => {
  it('asks the browser for a passkey as SimpleWebAuthn does', async () => {
    const userHandle = new TextEncoder().encode('usr_1')
    const ours = creationOptions({
      rpId: EXPECTED.rpId,
      rpName: 'Hollware',
      userName: 'usr_1',
      userHandle,
      exclude: ['AQID'],
    })

    expect(ours).toEqual({
      ...(await generateRegistrationOptions({
        rpName: 'Hollware',
        rpID: EXPECTED.rpId,
        userName: 'usr_1',
        userID: userHandle,
        attestationType: 'none',
        supportedAlgorithmIDs: [-8, -7, -257],
        excludeCredentials: [{ id: 'AQID' }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      })),
      challenge: expect.stringMatching(/^[\w-]{43}$/),
    })
    expect(requestOptions(EXPECTED.rpId)).toEqual({
      ...(await generateAuthenticationOptions({
        rpID: EXPECTED.rpId,
        userVerification: 'preferred',
      })),
      challenge: expect.stringMatching(/^[\w-]{43}$/),
    })
  })

  it('never asks twice with one challenge', () => {
    expect(requestOptions(EXPECTED.rpId).challenge).not.toBe(
      requestOptions(EXPECTED.rpId).challenge,
    )
  })
})

describe('a new passkey', () => {
  it.each(ALGORITHMS)('of %s is read as SimpleWebAuthn reads it', async (algorithm) => {
    const { created, passkey } = await made(algorithm)

    const library = await verifyRegistrationResponse({
      response: created,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRPID: EXPECTED.rpId,
    })

    const { credential } = library.registrationInfo ?? {}
    expect(passkey).toEqual({
      credentialId: credential?.id,
      publicKey: base64url(credential?.publicKey ?? new Uint8Array()),
      counter: credential?.counter,
      transports: ['internal'],
    })
  })

  it('is taken whatever its device attests, as nothing here reads an attestation', async () => {
    const { created, passkey } = await made()
    const packed = attested([
      ['fmt', 'packed'],
      ['attStmt', new Map([['sig', new Uint8Array([1])]])],
      ['authData', authenticatorDataOf(created)],
    ])

    expect(
      await checkCreated(
        { ...created, response: { ...created.response, attestationObject: packed } },
        EXPECTED,
      ),
    ).toEqual(passkey)
  })

  it('keeps of its transports only words', async () => {
    const { created } = await made()
    const sent = async (transports: unknown) =>
      (
        await checkCreated(
          JSON.parse(JSON.stringify({ ...created, response: { ...created.response, transports } })),
          EXPECTED,
        )
      ).transports

    expect([await sent('usb'), await sent(['usb', 1]), await sent(undefined)]).toEqual([
      [],
      ['usb'],
      [],
    ])
  })

  it('is refused wherever SimpleWebAuthn refuses it, for any byte changed in its data', async () => {
    const { created } = await made()
    const length = authenticatorDataOf(created).length
    const taken: number[] = []
    for (let at = 0; at < length; at++) {
      const changed = withData(created, (data) =>
        data.map((byte, i) => (i === at ? byte ^ 1 : byte)),
      )
      if (!(await takes(checkCreated(changed, EXPECTED)))) continue
      taken.push(at)
      expect([at, await libraryTakes(changed)]).toEqual([at, true])
    }

    expect(taken).toEqual([33, 34, 35, 36, ...Array.from({ length: 16 }, (_, i) => 37 + i)])
  })

  it.each<[string, (created: Created) => Created]>([
    ['another ceremony', (c) => withClient(c, { type: 'webauthn.get' })],
    ['another challenge', (c) => withClient(c, { challenge: 'AQID' })],
    ['another origin', (c) => withClient(c, { origin: 'https://evil.example.com' })],
    ['the page of another origin', (c) => withClient(c, { crossOrigin: true })],
    ['a page above it', (c) => withClient(c, { topOrigin: ORIGIN })],
    ['an id that is not its raw id', (c) => ({ ...c, rawId: 'AQID' })],
    ['an id its device did not make', (c) => ({ ...c, id: 'AQID', rawId: 'AQID' })],
    ['no id', (c) => ({ ...c, id: '', rawId: '' })],
    ['nobody present', (c) => withData(c, flags(0x44))],
    ['a person not verified', (c) => withData(c, flags(0x41))],
    ['a backup it is not eligible for', (c) => withData(c, flags(0x55))],
    ['no credential', (c) => withData(c, (data) => flags(0x05)(data.slice(0, 37)))],
    ['more data than it declares', (c) => withData(c, (data) => new Uint8Array([...data, 0]))],
    ['extensions it declares and does not send', (c) => withData(c, flags(0xc5))],
    ['data cut short', (c) => withData(c, (data) => data.slice(0, 36))],
    [
      'more than its attestation',
      (c) => ({
        ...c,
        response: {
          ...c.response,
          attestationObject: base64url(
            new Uint8Array([...decode(c.response.attestationObject), 0]),
          ),
        },
      }),
    ],
    ['a key cut short', (c) => withData(c, (data) => data.slice(0, -1))],
  ])('is refused with %s', async (_, change) => {
    const { created } = await made()

    expect(await takes(checkCreated(change(created), EXPECTED))).toBe(false)
  })

  it('is taken with the extensions and the backup it declares', async () => {
    const { created, passkey } = await made()
    const synced = withData(
      created,
      (data) => new Uint8Array([...flags(0xdd)(data), ...cbor(new Map([['credProtect', 2]]))]),
    )

    expect([await checkCreated(synced, EXPECTED), await libraryTakes(synced)]).toEqual([
      passkey,
      true,
    ])
  })

  it.each<[string, Map<Cbor, Cbor>]>([
    [
      'another algorithm',
      new Map<Cbor, Cbor>([
        [1, 2],
        [3, -35],
        [-1, 2],
        [-2, new Uint8Array(48)],
        [-3, new Uint8Array(48)],
      ]),
    ],
    [
      'a point off its curve',
      new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(32).fill(1)],
        [-3, new Uint8Array(32).fill(1)],
      ]),
    ],
    [
      'a curve of another kind',
      new Map<Cbor, Cbor>([
        [1, 1],
        [3, -8],
        [-1, 4],
        [-2, new Uint8Array(32)],
      ]),
    ],
    [
      'a kind that is not of its algorithm',
      new Map<Cbor, Cbor>([
        [1, 1],
        [3, -257],
        [-1, new Uint8Array(256).fill(255)],
        [-2, new Uint8Array([1, 0, 1])],
      ]),
    ],
  ])('is refused with a key of %s', async (_, key) => {
    const { created } = await made()
    const changed = withData(
      created,
      (data) => new Uint8Array([...data.slice(0, 71), ...cbor(key)]),
    )

    expect(await takes(checkCreated(changed, EXPECTED))).toBe(false)
  })
})

function kept(signature: string) {
  return {
    id: 'AQID',
    rawId: 'AQID',
    type: 'public-key',
    response: {
      authenticatorData: '1U2Cmab_XksAmOmWvj4Gtwn4TRjhL8aWNU4-gvDBx88FAAAAAQ',
      clientDataJSON:
        'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiYm05MExYSmhibVJ2YlMxaWRYUXRiRzl1WnkxbGJtOTFaMmd0TXpJdFlnIiwib3JpZ2luIjoiaHR0cHM6Ly9jbXMuZXhhbXBsZS5jb20iLCJjcm9zc09yaWdpbiI6ZmFsc2V9',
      signature,
    },
  }
}

describe('a sign-in', () => {
  it.each(ALGORITHMS)('with %s is proved as SimpleWebAuthn proves it', async (algorithm) => {
    const { passkey, asserted } = await made(algorithm)

    const library = await verifyAuthenticationResponse({
      response: asserted,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRPID: EXPECTED.rpId,
      credential: {
        id: passkey.credentialId,
        publicKey: new Uint8Array(decode(passkey.publicKey)),
        counter: 0,
      },
    })

    expect([await checkAsserted(asserted, EXPECTED, passkey), library.verified]).toEqual([
      { counter: 1 },
      true,
    ])
  })

  it.each(ALGORITHMS)('with %s is refused for any byte changed', async (algorithm) => {
    const { passkey, asserted } = await made(algorithm)
    const taken: string[] = []
    for (const field of ['authenticatorData', 'clientDataJSON', 'signature'] as const) {
      for (let at = 0; at < decode(asserted.response[field]).length; at++) {
        const response = { ...asserted.response, [field]: flipped(asserted.response[field], at) }
        if (await takes(checkAsserted({ ...asserted, response }, EXPECTED, passkey))) {
          taken.push(`${field} ${at}`)
        }
      }
    }

    expect(taken).toEqual([])
  })

  it('proves an ECDSA signature whose integers are shorter than the curve', async () => {
    const passkey = {
      publicKey:
        'pQECAyYgASFYIFr4zR2Z0vOeGCqX8L5Q6SnI93LPUbjp-0h0qAeniSJeIlggqsyqB_FOl1QexP2e1YT2DBvQn477jmd7j7u3DJDggy4',
      counter: 0,
    }
    const signature =
      'MEMCH2zbbvOgmzrqlSxs-R0Tv98XfPm63cQRSdLcVDqXXmUCIF1X5HPAMqyzcEmSDfqKxeGJ_3F064gRDGouRf99EMNE'

    const [, length = 0, integer = 0, digits = 0, ...rest] = decode(signature)
    const padded = base64url(new Uint8Array([0x30, length + 1, integer, digits + 1, 0, ...rest]))

    expect(await checkAsserted(kept(signature), EXPECTED, passkey)).toEqual({ counter: 1 })
    expect(await takes(checkAsserted(kept(padded), EXPECTED, passkey))).toBe(false)
  })

  it.each<[string, (asserted: Asserted) => Asserted]>([
    ['a type that is no key', (a) => JSON.parse(JSON.stringify({ ...a, type: 'password' }))],
    [
      'a signature that is not base64url',
      (a) => ({ ...a, response: { ...a.response, signature: `${a.response.signature} ` } }),
    ],
  ])('is refused with %s', async (_, change) => {
    const { passkey, asserted } = await made()

    expect(await takes(checkAsserted(change(asserted), EXPECTED, passkey))).toBe(false)
  })

  it('is refused when its device signed another ceremony', async () => {
    const authenticator = await softAuthenticator(ORIGIN)
    const created = await authenticator.register({ challenge: CHALLENGE, user: { id: 'dXNy' } })
    const passkey = await checkCreated(created, EXPECTED)
    const sign = async (type: string) =>
      takes(
        checkAsserted(
          await authenticator.authenticate({ challenge: CHALLENGE }, ORIGIN, { type }),
          EXPECTED,
          passkey,
        ),
      )

    expect([await sign('webauthn.create'), await sign('webauthn.get')]).toEqual([false, true])
  })

  it('takes an ECDSA signature in the one form DER gives it', async () => {
    const passkey = {
      publicKey:
        'pQECAyYgASFYIAaZj6CNp1bY9O2HBycVWCOyeonFK7W2okCC3XPWRGA1Ilgg5eYza4sBhQyI8PGP3QxrdHVpqJbwxKmMgaVVijKUow8',
      counter: 0,
    }
    const der = [
      ...decode(
        'MEYCIQCJuMh08yUXf3cEQ7QjKxt_TAJngP1Wntv0bg21eI71VgIhALoFKLuml8t7gBQItswLXfAkRB83s_Fyj8UQ7C54Zmk7',
      ),
    ]
    const r = der.slice(4, 37)
    const s = der.slice(39)
    const sent = async (...integers: readonly (readonly number[])[]) => {
      const body = integers.flatMap((digits) => [2, digits.length, ...digits])
      const signature = base64url(new Uint8Array([0x30, body.length, ...body]))
      return takes(checkAsserted(kept(signature), EXPECTED, passkey))
    }

    expect([r.length, s.length, await sent(r, s)]).toEqual([33, 33, true])
    expect({
      negative: await sent(r.slice(1), s),
      padded: await sent([0, ...r], s),
      overlapping: await sent(r, [r.at(-1) ?? 0, ...s.slice(1)]),
      three: await sent(r, s, [1]),
      empty: await sent(r, []),
    }).toEqual({ negative: false, padded: false, overlapping: false, three: false, empty: false })
  })

  it('is refused at the counter it already showed, and taken from a device that counts nothing', async () => {
    const authenticator = await softAuthenticator(ORIGIN)
    const created = await authenticator.register({ challenge: CHALLENGE, user: { id: 'dXNy' } })
    const passkey = await checkCreated(created, EXPECTED)
    const at = async (counter: number, held: number) =>
      takes(
        checkAsserted(
          await authenticator.authenticate({ challenge: CHALLENGE }, ORIGIN, { counter }),
          EXPECTED,
          { ...passkey, counter: held },
        ),
      )

    expect([await at(5, 5), await at(0, 5), await at(6, 5), await at(0, 0)]).toEqual([
      false,
      false,
      true,
      true,
    ])
  })
})
