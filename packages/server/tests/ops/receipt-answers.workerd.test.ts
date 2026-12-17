import { newId, OPERATIONS, type Scope } from '@hollware/core'
import { expect, it } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { actorOf } from '../../src/ops/actor.ts'
import { newHelp } from './help.ts'
import { agent } from './support.ts'
import { START } from './world.ts'

const RECORDED = OPERATIONS.filter((spec) => 'idempotencyKey' in spec.input.shape)

const ANSWER = { outcome: 'done', grant: { intent: 'Translate the guides' } }

async function receiptsOf(label: string) {
  const world = await newHelp(label)
  const site = world.tenant.key
  const as = (userId: string, tokenId: string, scopes: readonly Scope[]): Principal => ({
    kind: 'token',
    userId,
    tokenId,
    site,
    scopes,
  })
  const ran = as('usr_ran', 'tok_ran', ['content:read'])
  const actor = actorOf(world.context({ principal: ran }))
  for (const spec of RECORDED) {
    await world.plain.settleOperation(site, {
      id: newId('opn'),
      key: spec.name,
      name: spec.name,
      argsHash: 'v1:input',
      actor,
      identity: { run: null, parent: null, onBehalfOf: null, agent: null, claims: [] },
      at: START,
      state: 'succeeded',
      outcome: 'done',
      result: ANSWER,
      resultHash: 'v1:answer',
    })
  }
  const readBy = async (principal: Principal, name: string) => {
    const { operation } = await agent(world.context({ principal, receipts: true })).getOperation({
      key: name,
    })
    return { name, answer: operation?.answer, withheld: operation?.withheld }
  }
  return { as, ran, readBy }
}

const shown = (name: string) => ({ name, answer: ANSWER, withheld: undefined })
const withheld = (name: string) => ({ name, answer: null, withheld: true })

it('shows the answer of every receipt to who ran it and to an owner', async () => {
  const { as, ran, readBy } = await receiptsOf('receipt-answer-own')
  const owner = as('usr_owner', 'tok_owner', ['content:read', 'site:owner'])

  for (const { name } of RECORDED) {
    expect(await readBy(ran, name)).toEqual(shown(name))
    expect(await readBy(owner, name)).toEqual(shown(name))
  }
})

it('shows it to another person with the scopes of the operation, but that of a grant to none', async () => {
  const { as, readBy } = await receiptsOf('receipt-answer-scopes')
  const kept: string[] = []

  for (const { name, scopes } of RECORDED) {
    const read = await readBy(as('usr_other', 'tok_other', ['content:read', ...scopes]), name)
    if (read.withheld === true) kept.push(name)
    else if (!scopes.includes('site:owner')) expect(read).toEqual(shown(name))
  }

  expect(kept).toEqual(['revoke_grant'])
})

it('keeps it back from a person without them, whoever else they are', async () => {
  const { as, readBy } = await receiptsOf('receipt-answer-none')
  const reader = as('usr_other', 'tok_other', ['content:read'])
  const open = RECORDED.filter(
    ({ name, scopes }) =>
      name !== 'revoke_grant' && scopes.every((scope) => scope === 'content:read'),
  ).map(({ name }) => name)

  for (const { name } of RECORDED) {
    expect(await readBy(reader, name)).toEqual(open.includes(name) ? shown(name) : withheld(name))
  }
  expect(open).toEqual(['cancel_operation', 'preview_changeset', 'preview_entry'])
})

it('keeps it back from a person with some of its scopes, and shows it to one whose scope holds the others', async () => {
  const { as, readBy } = await receiptsOf('receipt-answer-some')
  const { name, scopes } = OPERATIONS.find((spec) => spec.name === 'port_change') ?? {
    name: '',
    scopes: [],
  }
  const reads = []
  for (const held of [...scopes.map((scope) => [scope]), ['content:write' as const]]) {
    reads.push(await readBy(as('usr_other', 'tok_other', ['content:read', ...held]), name))
  }

  expect(scopes).toHaveLength(2)
  expect(reads).toEqual([withheld(name), withheld(name), shown(name)])
})

it('shows an agent with the grant of one review only what it ran itself', async () => {
  const { as, readBy } = await receiptsOf('receipt-answer-bound')
  const bound = (tokenId: string): Principal => ({
    kind: 'token',
    userId: 'usr_ran',
    tokenId,
    site: 'any',
    scopes: ['content:read', 'review:comment'],
    agent: { name: 'reviewer', review: 'rvw_a' },
  })

  expect(await readBy(bound('tok_bound'), 'comment_review')).toEqual(withheld('comment_review'))
  expect(await readBy(bound('tok_ran'), 'comment_review')).toEqual(shown('comment_review'))
  expect(
    await readBy(
      as('usr_other', 'tok_other', ['content:read', 'review:comment']),
      'comment_review',
    ),
  ).toEqual(shown('comment_review'))
})
