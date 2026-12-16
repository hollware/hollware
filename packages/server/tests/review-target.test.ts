import { HollwareError } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import type { Principal } from '../src/auth/types.ts'
import { readAtTarget, targetOf } from '../src/ops/review-target.ts'
import type { GrantRecord, GrantTarget } from '../src/ports.ts'

const HASH = 'a'.repeat(64)

const TARGET: GrantTarget = {
  changeset: 'chs_01M9PRVZEPNMS2XMNAQMBC5N60',
  review: 'rev_01M9PRVZEPNMS2XMNAQMBC5N61',
  generation: 3,
  hash: HASH,
}

const AT = { changeset: { id: TARGET.changeset, generation: 3 }, hash: HASH }

function under(kind: GrantRecord['kind'], target?: GrantTarget): { principal: Principal } {
  const grant: GrantRecord = {
    id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N62',
    kind,
    agentUserId: 'usr_01M9PRVZEPNMS2XMNAQMBC5N63',
    agent: 'reviewer',
    issuedBy: 'usr_01M9PRVZEPNMS2XMNAQMBC5N64',
    intent: null,
    scopes: ['review:read'],
    collections: null,
    paths: null,
    expiresAt: '2030-01-01T00:00:00.000Z',
    budget: { operations: null, revisions: null, bytes: null },
    issuedAt: '2026-10-13T10:00:00.000Z',
    ...(target === undefined ? {} : { target }),
  }
  return {
    principal: {
      kind: 'token',
      userId: grant.agentUserId,
      tokenId: grant.id,
      site: 'docs',
      scopes: ['review:read'],
      agent: { name: 'reviewer', review: null, grant },
    },
  }
}

const outcomeOf = (context: { principal: Principal }, now: typeof AT): string => {
  try {
    readAtTarget(context, now)
    return 'read'
  } catch (error) {
    if (error instanceof HollwareError) return error.code
    throw error
  }
}

describe('the target of a review grant', () => {
  it('reads the ChangeSet it names at the generation and hash it was issued for', () => {
    expect(outcomeOf(under('changeset_review', TARGET), AT)).toBe('read')
  })

  it('reads no other ChangeSet, even at the same generation and hash', () => {
    expect(
      outcomeOf(under('changeset_review', TARGET), {
        ...AT,
        changeset: { id: 'chs_01M9PRVZEPNMS2XMNAQMBC5N65', generation: 3 },
      }),
    ).toBe('insufficient_scope')
  })

  it('reads its ChangeSet at no other generation, even with the same hash', () => {
    expect(
      outcomeOf(under('changeset_review', TARGET), {
        ...AT,
        changeset: { id: TARGET.changeset, generation: 4 },
      }),
    ).toBe('insufficient_scope')
  })

  it('reads its ChangeSet with no other hash, even at the same generation', () => {
    expect(outcomeOf(under('changeset_review', TARGET), { ...AT, hash: 'b'.repeat(64) })).toBe(
      'insufficient_scope',
    )
  })

  it('reads nothing with a review grant that names no target, or a malformed one', () => {
    const malformed: readonly (GrantTarget | undefined)[] = [
      undefined,
      { ...TARGET, changeset: '' },
      { ...TARGET, review: '' },
      { ...TARGET, generation: -1 },
      { ...TARGET, generation: 3.5 },
      { ...TARGET, hash: 'A'.repeat(64) },
      { ...TARGET, hash: HASH.slice(1) },
    ]

    expect(
      malformed.map((target) => [
        targetOf(under('changeset_review', target)),
        outcomeOf(under('changeset_review', target), AT),
      ]),
    ).toEqual(malformed.map(() => [null, 'insufficient_scope']))
  })

  it('leaves a grant of another kind to its own checks, and a person to none', () => {
    const person: { principal: Principal } = {
      principal: {
        kind: 'oauth',
        userId: 'usr_01M9PRVZEPNMS2XMNAQMBC5N64',
        clientId: 'https://hollware.test/admin/oauth-client.json',
        site: 'docs',
        scopes: ['review:read'],
        person: { signIn: 'google', decideWith: null },
      },
    }

    expect([
      outcomeOf(under('delegation'), AT),
      targetOf(under('delegation')),
      targetOf(person),
      targetOf(under('changeset_review', TARGET)),
    ]).toEqual(['read', null, undefined, TARGET])
  })
})
