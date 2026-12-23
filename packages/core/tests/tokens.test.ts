import { describe, expect, it } from 'vite-plus/test'

import { boundedGrant } from '../src/roles.ts'
import {
  generatePersonalToken,
  generatePreviewTicket,
  generateReadToken,
  hashPersonalToken,
  isPersonalToken,
  isPreviewTicket,
  isReadToken,
  parseTokenBounds,
  PERSONAL_TOKEN_PREFIX,
  PERSONAL_TOKEN_TTL_DAYS,
  PREVIEW_TICKET_PREFIX,
  READ_TOKEN_PREFIX,
} from '../src/tokens.ts'

const ZERO_TOKEN = `hw_pat_${'0'.repeat(52)}`

describe('personal tokens', () => {
  it('turns each random byte into one character, from its low 5 bits', () => {
    expect(PERSONAL_TOKEN_PREFIX).toBe('hw_pat_')
    expect(generatePersonalToken(new Uint8Array(52))).toBe(ZERO_TOKEN)
    expect(generatePersonalToken(new Uint8Array(52).fill(255))).toBe(`hw_pat_${'z'.repeat(52)}`)
    expect(generatePersonalToken(new Uint8Array(52).fill(32))).toBe(ZERO_TOKEN)
    const counting = Uint8Array.from({ length: 52 }, (_, index) => index)
    expect(generatePersonalToken(counting)).toBe(
      'hw_pat_0123456789abcdefghjkmnpqrstvwxyz0123456789abcdefghjk',
    )
  })

  it('refuses randomness of any other length', () => {
    expect(() => generatePersonalToken(new Uint8Array(51))).toThrow(
      new RangeError('a personal token takes 52 random bytes, got 51'),
    )
  })

  it('makes a different token each time from fresh randomness', () => {
    const first = generatePersonalToken()
    expect(isPersonalToken(first)).toBe(true)
    expect(generatePersonalToken()).not.toBe(first)
  })

  it('recognizes the shape and nothing else', () => {
    expect(isPersonalToken(ZERO_TOKEN)).toBe(true)
    expect(isPersonalToken(`hw_pat_${'0'.repeat(51)}`)).toBe(false)
    expect(isPersonalToken(`hw_pat_${'0'.repeat(53)}`)).toBe(false)
    expect(isPersonalToken(`hw_tok_${'0'.repeat(52)}`)).toBe(false)
    expect(isPersonalToken(`HW_PAT_${'0'.repeat(52)}`)).toBe(false)
    for (const letter of ['i', 'l', 'o', 'u', 'A']) {
      expect(isPersonalToken(`hw_pat_${letter}${'0'.repeat(51)}`)).toBe(false)
    }
    expect(isPersonalToken(` ${ZERO_TOKEN}`)).toBe(false)
  })

  it('hashes the whole token with SHA-256, in lowercase hex', async () => {
    expect(await hashPersonalToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(await hashPersonalToken(ZERO_TOKEN)).toBe(
      '664e24a041fe85a5429d35fc3e30b28e149f0f9b7a2b7b1b2378e89022b21d07',
    )
  })

  it('expires after 90 days unless asked otherwise', () => {
    expect(PERSONAL_TOKEN_TTL_DAYS).toBe(90)
  })
})

describe('read tokens', () => {
  it('are hw_read_ and the same 52 characters, and neither shape takes the other', () => {
    const counting = Uint8Array.from({ length: 52 }, (_, index) => index)
    const read = generateReadToken(counting)

    expect(READ_TOKEN_PREFIX).toBe('hw_read_')
    expect(read).toBe('hw_read_0123456789abcdefghjkmnpqrstvwxyz0123456789abcdefghjk')
    expect([isReadToken(read), isPersonalToken(read)]).toEqual([true, false])
    expect([isReadToken(ZERO_TOKEN), isReadToken(`hw_read_${'0'.repeat(51)}`)]).toEqual([
      false,
      false,
    ])
    expect(() => generateReadToken(new Uint8Array(53))).toThrow(
      new RangeError('a read token takes 52 random bytes, got 53'),
    )
  })
})

describe('preview tickets', () => {
  it('are hw_pvt_ and the same 52 characters, and no other shape passes for one', () => {
    const ticket = generatePreviewTicket(new Uint8Array(52))

    expect(ticket).toBe(`hw_pvt_${'0'.repeat(52)}`)
    expect(PREVIEW_TICKET_PREFIX).toBe('hw_pvt_')
    expect(
      [
        ticket,
        generatePreviewTicket(),
        `hw_pat_${'0'.repeat(52)}`,
        `hw_pvt_${'0'.repeat(51)}`,
        `hw_pvt_${'0'.repeat(51)}i`,
      ].map(isPreviewTicket),
    ).toEqual([true, true, false, false, false])
  })
})

describe('the stored bounds of a token', () => {
  it('reads the bounds and scopes Hollware checks a bounded token with', () => {
    expect(
      parseTokenBounds(
        '{"collections":["blog"],"paths":["guides/setup"],"changeset":"chs_01JAB3XQ8ZK4M6N2P5R7S9T0VW","scopes":["content:read","nope"]}',
        'personal',
      ),
    ).toEqual({
      bounds: {
        collections: ['blog'],
        paths: ['guides/setup'],
        changeset: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      },
      scopes: ['content:read', 'nope'],
    })
    expect(parseTokenBounds('{"paths":["guides"],"scopes":[]}', 'personal')).toEqual({
      bounds: { collections: null, paths: ['guides'], changeset: null },
      scopes: [],
    })
  })

  it.each([
    ['bounds that are not JSON', 'blog'],
    ['bounds that bound nothing', '{"collections":null,"scopes":["content:read"]}'],
    ['an empty list of collections', '{"collections":[],"scopes":["content:read"]}'],
    ['an empty list of paths', '{"paths":[],"scopes":["content:read"]}'],
    ['a collection that is not text', '{"collections":["blog",1],"scopes":["content:read"]}'],
    ['paths that are not a list', '{"paths":"guides","scopes":["content:read"]}'],
    ['a ChangeSet that is not text', '{"changeset":1,"scopes":["content:read"]}'],
    ['no scopes, as 2.5.0 stored them', '{"collections":["blog"],"paths":null,"changeset":null}'],
    ['scopes that are not a list', '{"collections":["blog"],"scopes":"content:read"}'],
  ])('refuses %s', (_, bounds) => {
    expect(parseTokenBounds(bounds, 'personal')).toBe(null)
  })

  it('refuses any bounds on a read token', () => {
    expect(parseTokenBounds('{"paths":["guides"],"scopes":["content:read"]}', 'read')).toBe(null)
  })
})

describe('boundedGrant', () => {
  const bounds = { collections: ['blog'], paths: null, changeset: null }
  const stored = (scopes: string) => `{"collections":["blog"],"scopes":${scopes}}`

  it('grants the bounded scopes its bounds store, with those they imply, that the role allows', () => {
    expect(boundedGrant(stored('["content:read","content:write"]'), 'personal', 'author')).toEqual({
      bounds,
      scopes: ['content:read', 'content:write', 'entries:write', 'changesets:write'],
    })
    expect(
      boundedGrant(stored('["content:read","content:write"]'), 'personal', 'reviewer'),
    ).toEqual({ bounds, scopes: ['content:read'] })
  })

  it('grants none of a hand-edited row of scopes a bounded token never holds, nor a string that is no scope', () => {
    expect(boundedGrant(stored('["content:publish","schema:admin"]'), 'personal', 'owner')).toBe(
      'bounds',
    )
    expect(
      boundedGrant(
        stored('["publish everything","constructor",7,"entries:write"]'),
        'personal',
        'owner',
      ),
    ).toEqual({ bounds, scopes: ['entries:write'] })
  })

  it('refuses bounds that parseTokenBounds refuses or that store no bounded scope, before the member', () => {
    expect(boundedGrant(stored('["content:read"]'), 'read', 'owner')).toBe('bounds')
    expect(boundedGrant('{"scopes":["content:read"]}', 'personal', null)).toBe('bounds')
    expect(boundedGrant(stored('[]'), 'personal', null)).toBe('bounds')
  })

  it('refuses a token whose user is no member for its member, and one whose member holds no known role for its role', () => {
    expect(boundedGrant(stored('["content:read"]'), 'personal', null)).toBe('member')
    expect(boundedGrant(stored('["content:read"]'), 'personal', 'guest')).toBe('role')
  })

  it('grants a token without bounds nothing of its own, and refuses it for its member when its user is no member and for its role when the role is no role', () => {
    expect(boundedGrant(null, 'personal', 'reviewer')).toBe(null)
    expect(boundedGrant(null, 'read', null)).toBe('member')
    expect(boundedGrant(null, 'personal', 'guest')).toBe('role')
    expect(boundedGrant(null, 'read', 'Owner')).toBe('role')
  })

  it("refuses a token whose member's role allows none of its bounded scopes", () => {
    expect(boundedGrant(stored('["content:write"]'), 'personal', 'reviewer')).toBe('role')
    expect(boundedGrant(stored('["entries:write"]'), 'personal', 'reviewer')).toBe('role')
  })
})
