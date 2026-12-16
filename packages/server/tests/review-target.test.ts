import { describe, expect, it } from 'vite-plus/test'

import type { Principal } from '../src/auth/types.ts'
import { targetOf } from '../src/ops/review-target.ts'
import type { GrantRecord, GrantTarget } from '../src/ports.ts'

const HASH = 'a'.repeat(64)

const TARGET: GrantTarget = {
  changeset: 'chs_01M9PRVZEPNMS2XMNAQMBC5N60',
  review: 'rev_01M9PRVZEPNMS2XMNAQMBC5N61',
  generation: 3,
  hash: HASH,
  snapshot: 'c'.repeat(64),
}

function under(kind: GrantRecord['kind'], target?: GrantTarget): { principal: Principal } {
  const grant: GrantRecord = {
    id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N62',
    kind,
    agentUserId: 'usr_01M9PRVZEPNMS2XMNAQMBC5N63',
    agent: 'reviewer',
    issuedBy: 'usr_01M9PRVZEPNMS2XMNAQMBC5N64',
    intent: null,
    scopes: ['review:read'],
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

describe('the target of a review grant', () => {
  it('is its target only while it names a ChangeSet, a review, a generation, a hash and a snapshot', () => {
    const malformed: readonly (GrantTarget | undefined)[] = [
      undefined,
      { ...TARGET, changeset: '' },
      { ...TARGET, review: '' },
      { ...TARGET, generation: -1 },
      { ...TARGET, generation: 3.5 },
      { ...TARGET, hash: 'A'.repeat(64) },
      { ...TARGET, hash: HASH.slice(1) },
      { ...TARGET, snapshot: '' },
      { ...TARGET, snapshot: 'C'.repeat(64) },
    ]

    expect([
      targetOf(under('changeset_review', TARGET)),
      ...malformed.map((target) => targetOf(under('changeset_review', target))),
    ]).toEqual([TARGET, ...malformed.map(() => null)])
  })

  it('is null for a grant of another kind, and undefined for a person', () => {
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

    expect([targetOf(under('delegation', TARGET)), targetOf(person)]).toEqual([null, undefined])
  })
})
