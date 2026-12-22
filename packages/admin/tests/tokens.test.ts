import { describe, expect, it } from 'vite-plus/test'
import {
  chooseScope,
  grantedBy,
  refusalOf,
  scopeGroups,
  scopesFor,
  tokenRequest,
  tokenState,
} from '../app/lib/tokens.ts'
import { en } from '../app/i18n/en.ts'
import { es } from '../app/i18n/es.ts'

const PERSONAL = {
  label: 'Agent',
  read: false,
  scopes: ['content:read', 'content:write'],
  days: undefined,
  never: false,
}

describe('the request that makes a token', () => {
  it('leaves the days to the server for a personal token, which then expires after 90', () => {
    expect(tokenRequest(PERSONAL)).toEqual({
      label: 'Agent',
      scopes: ['content:read', 'content:write'],
    })
  })

  it('asks for the days given, and for no expiry only when the person ticks it', () => {
    expect(tokenRequest({ ...PERSONAL, days: 30 })).toEqual({
      label: 'Agent',
      scopes: ['content:read', 'content:write'],
      expiresInDays: 30,
    })
    expect(tokenRequest({ ...PERSONAL, days: 30, never: true })).toEqual({
      label: 'Agent',
      scopes: ['content:read', 'content:write'],
      expiresInDays: null,
    })
  })

  it('makes a read token with no scopes of its own, and ignores the tick of no expiry', () => {
    expect(tokenRequest({ ...PERSONAL, label: 'Site', read: true, never: true })).toEqual({
      label: 'Site',
      kind: 'read',
    })
    expect(tokenRequest({ ...PERSONAL, label: 'Site', read: true, days: 7 })).toEqual({
      label: 'Site',
      kind: 'read',
      expiresInDays: 7,
    })
  })

  it('sends no days for a field left empty, at zero or with a fraction', () => {
    for (const days of [undefined, 0, -3, 2.5]) {
      expect(tokenRequest({ ...PERSONAL, days })).not.toHaveProperty('expiresInDays')
    }
  })
})

describe('a token for an agent member', () => {
  it('names the member, keeps only the scopes an agent may hold, and is never a read token', () => {
    expect(
      tokenRequest({
        ...PERSONAL,
        read: true,
        member: 'usr_01M66Q4Y3VA9JW082W47YN3MM0',
        scopes: ['content:read', 'content:write', 'content:publish', 'schema:admin'],
      }),
    ).toEqual({
      label: 'Agent',
      scopes: ['content:read', 'content:write'],
      member: 'usr_01M66Q4Y3VA9JW082W47YN3MM0',
    })
  })

  it('offers an agent the scopes of an author, and a person all fifteen', () => {
    expect([scopesFor('usr_01M66Q4Y3VA9JW082W47YN3MM0'), scopesFor(null).length]).toEqual([
      [
        'content:read',
        'content:write',
        'review:read',
        'review:comment',
        'entries:write',
        'changesets:write',
        'menus:manage',
        'layouts:manage',
        'media:write',
      ],
      15,
    ])
  })

  it('shows the broad scopes first and the fine scopes of one primitive apart', () => {
    expect(scopeGroups(null)).toEqual({
      broad: [
        'content:read',
        'content:write',
        'content:publish',
        'schema:admin',
        'site:owner',
        'review:read',
        'review:comment',
      ],
      fine: [
        'entries:write',
        'changesets:write',
        'menus:manage',
        'layouts:manage',
        'media:write',
        'versions:manage',
        'analytics:manage',
        'webhooks:manage',
      ],
    })
    expect(scopeGroups('usr_01M66Q4Y3VA9JW082W47YN3MM0').fine).toEqual([
      'entries:write',
      'changesets:write',
      'menus:manage',
      'layouts:manage',
      'media:write',
    ])
  })
})

describe('the scopes a person chooses', () => {
  it('takes off the broad scope that holds a fine one chosen, and the fine ones a broad one holds', () => {
    const menus = chooseScope(['content:read', 'content:write'], 'menus:manage', true)
    const versions = chooseScope(['schema:admin', 'menus:manage'], 'versions:manage', true)
    const back = chooseScope([...menus, 'media:write'], 'content:write', true)

    expect({ menus, versions, back }).toEqual({
      menus: ['content:read', 'menus:manage'],
      versions: ['menus:manage', 'versions:manage'],
      back: ['content:read', 'content:write'],
    })
  })

  it('keeps a review scope beside its broad scope, never twice, and takes off only the one unticked', () => {
    expect([
      chooseScope(['content:read', 'content:write'], 'review:comment', true),
      chooseScope(['review:comment', 'menus:manage'], 'content:write', true),
      chooseScope(['content:read'], 'content:read', true),
      chooseScope(['content:read', 'menus:manage'], 'menus:manage', false),
    ]).toEqual([
      ['content:read', 'content:write', 'review:comment'],
      ['review:comment', 'content:write'],
      ['content:read'],
      ['content:read'],
    ])
  })

  it('shows everything the token may do, with what its broad scopes imply', () => {
    expect([
      grantedBy(['content:read', 'content:write']),
      grantedBy(['content:read', 'menus:manage']),
    ]).toEqual([
      [
        'content:read',
        'content:write',
        'review:read',
        'review:comment',
        'entries:write',
        'changesets:write',
        'menus:manage',
        'layouts:manage',
        'media:write',
      ],
      ['content:read', 'review:read', 'menus:manage'],
    ])
  })
})

describe('the end of a token', () => {
  it('ends at the start of the day chosen, before any number of days, and never wins over both', () => {
    expect(tokenRequest({ ...PERSONAL, days: 30, until: '2027-06-30' })).toEqual({
      label: 'Agent',
      scopes: ['content:read', 'content:write'],
      expiresAt: '2027-06-30T00:00:00.000Z',
    })
    expect(tokenRequest({ ...PERSONAL, until: '2027-06-30', never: true }).expiresInDays).toBeNull()
    expect(tokenRequest({ ...PERSONAL, until: '30/06/2027' })).not.toHaveProperty('expiresAt')
  })
})

describe('the state of a token in the list', () => {
  const now = new Date('2026-12-22T00:00:00.000Z')

  it('shows as refused a token the server refuses, until it is revoked', () => {
    expect(tokenState({ revokedAt: null, refused: true }, now)).toBe('refused')
    expect(tokenState({ revokedAt: '2026-12-01T00:00:00.000Z', refused: true }, now)).toBe(
      'revoked',
    )
    expect(tokenState({ revokedAt: null, refused: false }, now)).toBe('live')
    expect(tokenState({ revokedAt: null }, now)).toBe('live')
  })

  it('shows a token by the order of the Worker: revoked, then expired, then refused', () => {
    expect(
      [
        { revokedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-02T00:00:00.000Z' },
        { revokedAt: null, expiresAt: '2026-12-22T00:00:00.000Z', refused: true },
        { revokedAt: null, expiresAt: 'soon', refused: false },
        { revokedAt: null, expiresAt: '2026-12-22T00:00:00.001Z', refused: true },
        { revokedAt: null, expiresAt: null, refused: false },
      ].map((token) => tokenState(token, now)),
    ).toEqual(['revoked', 'expired', 'expired', 'refused', 'live'])
  })
})

describe('the note of a refused token', () => {
  it('says why the server refuses it, by the reason the list answers, and bounds for a list without one', () => {
    expect(
      [
        refusalOf({ refusal: 'role' }),
        refusalOf({ refusal: 'member' }),
        refusalOf({ refusal: null }),
        refusalOf({}),
      ].map((reason) => [en.tokens.refusedNote[reason], es.tokens.refusedNote[reason]]),
    ).toEqual([
      [
        "Hollware refuses this token: its member's role allows none of its scopes. Give the member a role that allows them, or revoke it.",
        'Hollware rechaza este token: el rol de su miembro no permite ninguno de sus permisos. Dale al miembro un rol que los permita, o revócalo.',
      ],
      [
        'Hollware refuses this token: the person or agent it belongs to is no longer a member of the site. Revoke it.',
        'Hollware rechaza este token: la persona o el agente al que pertenece ya no es miembro del sitio. Revócalo.',
      ],
      [
        'Hollware refuses this token: its stored bounds are incomplete. Revoke it and make a new one.',
        'Hollware rechaza este token: los límites que guarda están incompletos. Revócalo y crea uno nuevo.',
      ],
      [
        'Hollware refuses this token: its stored bounds are incomplete. Revoke it and make a new one.',
        'Hollware rechaza este token: los límites que guarda están incompletos. Revócalo y crea uno nuevo.',
      ],
    ])
  })
})
