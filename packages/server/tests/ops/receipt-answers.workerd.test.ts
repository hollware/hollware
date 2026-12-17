import { newId, OPERATIONS, type Scope } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { actorOf } from '../../src/ops/actor.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent } from './support.ts'
import { START } from './world.ts'

const RECORDED: readonly { readonly name: string; readonly scopes: readonly Scope[] }[] = [
  ...OPERATIONS.filter((spec) => 'idempotencyKey' in spec.input.shape),
  { name: 'apply_change', scopes: ['content:read'] },
]

const ANSWER = { outcome: 'done', grant: { intent: 'Translate the guides' } }

async function receiptsOf(label: string, author?: Principal, unknown: readonly string[] = []) {
  const world = await newHelp(label)
  const site = world.tenant.key
  const as = (userId: string, tokenId: string, scopes: readonly Scope[]): Principal => ({
    kind: 'token',
    userId,
    tokenId,
    site,
    scopes,
  })
  const ran = author ?? as('usr_ran', 'tok_ran', ['content:read'])
  const actor = actorOf(world.context({ principal: ran }))
  for (const name of [...RECORDED.map((spec) => spec.name), ...unknown]) {
    await world.plain.settleOperation(site, {
      id: newId('opn'),
      key: name,
      name,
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
  return { as, ran, site, readBy }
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
  expect(open).toEqual(['cancel_operation', 'preview_changeset', 'preview_entry', 'apply_change'])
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
  const { readBy } = await receiptsOf('receipt-answer-bound')
  const bound = (tokenId: string, review: string | null = 'rvw_a'): Principal => ({
    kind: 'token',
    userId: 'usr_ran',
    tokenId,
    site: 'any',
    scopes: ['content:read', 'review:comment'],
    agent: { name: 'reviewer', review },
  })

  expect(await readBy(bound('tok_bound'), 'comment_review')).toEqual(withheld('comment_review'))
  expect(await readBy(bound('tok_ran'), 'comment_review')).toEqual(shown('comment_review'))
  expect(await readBy(bound('tok_bound', null), 'comment_review')).toEqual(shown('comment_review'))
})

it('tells the app that ran it from another app of the same person and from the same app of another', async () => {
  const app = (userId: string, clientId: string): Principal => ({
    kind: 'oauth',
    userId,
    clientId,
    site: 'any',
    scopes: ['content:read'],
  })
  const { readBy } = await receiptsOf('receipt-answer-oauth', app('usr_ran', 'app_a'))

  expect(await readBy(app('usr_ran', 'app_a'), 'revoke_grant')).toEqual(shown('revoke_grant'))
  expect(await readBy(app('usr_ran', 'app_b'), 'revoke_grant')).toEqual(withheld('revoke_grant'))
  expect(await readBy(app('usr_other', 'app_a'), 'revoke_grant')).toEqual(withheld('revoke_grant'))
})

it('keeps back the answer of an operation it does not know from all but who ran it and an owner', async () => {
  const { as, ran, readBy } = await receiptsOf('receipt-answer-unknown', undefined, ['retired'])
  const every = as('usr_other', 'tok_other', ['content:read', 'content:publish', 'schema:admin'])

  expect(await readBy(every, 'retired')).toEqual(withheld('retired'))
  expect(await readBy(ran, 'retired')).toEqual(shown('retired'))
  expect(await readBy(as('usr_owner', 'tok_o', ['site:owner']), 'retired')).toEqual(
    shown('retired'),
  )
})

it('keeps nothing back while there is no answer yet, and the error of one that failed', async () => {
  const { as, ran, site, readBy } = await receiptsOf('receipt-answer-running')
  const name = 'create_content_version'
  await routed(env.DB, site)
    .prepare(
      "UPDATE operations SET state = 'running', outcome = NULL, result = NULL, result_hash = NULL WHERE key = ?1",
    )
    .bind(name)
    .run()

  expect(await readBy(as('usr_other', 'tok_other', ['content:read']), name)).toEqual({
    name,
    answer: null,
    withheld: undefined,
  })
  await routed(env.DB, site)
    .prepare(
      "UPDATE operations SET state = 'failed', outcome = 'error', result = '{\"code\":\"conflict\"}' WHERE key = ?1",
    )
    .bind(name)
    .run()
  expect(await readBy(as('usr_other', 'tok_other', ['content:read']), name)).toEqual(withheld(name))
  expect((await readBy(ran, name)).answer).toEqual({ code: 'conflict' })
})
