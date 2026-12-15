import { HollwareError, OPERATIONS, type Scope } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

import type { AuditLine, AuditLog } from '../src/audit/log.ts'
import { authorize, cross, Refusal, type Crossing } from '../src/boundary.ts'
import type { OperationContext } from '../src/ops/types.ts'
import { CLOCK, fakeHandlers, SITE, STORE, tokenPrincipal } from './mcp/support.ts'

const deleteMenu = OPERATIONS.find(
  (operation): operation is Extract<(typeof OPERATIONS)[number], { name: 'delete_menu' }> =>
    operation.name === 'delete_menu',
)!

const INPUT = { changeset: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VC', name: 'main', revision: 3 }

function contextWith(scopes: readonly Scope[]): OperationContext {
  return {
    site: SITE,
    principal: tokenPrincipal(scopes),
    view: 'head',
    store: STORE,
    clock: CLOCK,
    client: null,
    requestId: 'req_boundary',
  }
}

function crossingWith(answer: (input: unknown, context: OperationContext) => Promise<unknown>) {
  const lines: AuditLine[] = []
  const calls: unknown[] = []
  const audit: AuditLog = {
    statement: () => Promise.reject(new Error('the boundary writes lines one by one')),
    write: (_site, line) => {
      lines.push(line)
      return Promise.resolve()
    },
  }
  const { handlers } = fakeHandlers({
    delete_menu: async (input, context) => {
      calls.push({ input, run: context.run })
      return JSON.parse(JSON.stringify(await answer(input, context)))
    },
  })
  const crossing: Crossing = { handlers, audit }
  return { crossing, lines, calls }
}

describe('authorize', () => {
  it('lets through a scope the principal holds by implication, and names each missing one', () => {
    expect(authorize(deleteMenu, { scopes: ['content:write'] })).toEqual({ allowed: true })
    expect(authorize(deleteMenu, { scopes: ['content:read', 'entries:write'] })).toEqual({
      allowed: false,
      missing: ['menus:manage'],
    })
  })
})

describe('the boundary every operation crosses', () => {
  it('refuses a principal without the scope, writes the refusal, and never calls the handler', async () => {
    const { crossing, lines, calls } = crossingWith(() => Promise.resolve({ outcome: 'recorded' }))

    const refused = cross(crossing, deleteMenu, INPUT, contextWith(['entries:write']))

    await expect(refused).rejects.toBeInstanceOf(Refusal)
    await expect(refused).rejects.toMatchObject({
      code: 'insufficient_scope',
      missing: ['menus:manage'],
      message: 'The token lacks a scope this operation requires. Missing: menus:manage.',
    })
    expect(calls).toEqual([])
    expect(lines).toEqual([
      {
        action: 'delete_menu',
        outcome: 'denied',
        errorCode: 'insufficient_scope',
        target: { type: 'site', id: 'playground' },
        detail: null,
      },
    ])
  })

  it('refuses an input its spec refuses before the handler, and writes no line', async () => {
    const { crossing, lines, calls } = crossingWith(() => Promise.resolve({ outcome: 'recorded' }))

    await expect(
      cross(crossing, deleteMenu, { ...INPUT, revision: -1 }, contextWith(['menus:manage'])),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringMatching(/^The input of delete_menu is not valid: revision: /),
    })
    expect([calls, lines]).toEqual([[], []])
  })

  it('hands the handler the parsed input and the declared run, and writes what it answered', async () => {
    const { crossing, lines, calls } = crossingWith(() =>
      Promise.resolve({ outcome: 'recorded', revision: 4, ignored: true }),
    )
    const run = { run: 'nightly', parent: null, onBehalfOf: null }

    const answer = await cross(
      { ...crossing, declared: () => run },
      deleteMenu,
      INPUT,
      contextWith(['menus:manage']),
    )

    expect(answer).toEqual({ outcome: 'recorded', revision: 4 })
    expect(calls).toEqual([{ input: INPUT, run }])
    expect(lines).toEqual([
      {
        action: 'delete_menu',
        outcome: 'ok',
        target: { type: 'site', id: 'playground' },
        detail: { answer: 'recorded', input: { name: 'main' } },
      },
    ])
  })

  it('fails an answer that is not an output of the spec, and writes it as internal', async () => {
    const { crossing, lines } = crossingWith(() => Promise.resolve({ outcome: 'gone' }))

    await expect(cross(crossing, deleteMenu, INPUT, contextWith(['menus:manage']))).rejects.toThrow(
      'delete_menu answered something that is not an output of its spec: outcome: ',
    )
    expect(lines.map((line) => [line.outcome, line.errorCode])).toEqual([['failed', 'internal']])
  })

  it('answers the error of its deadline, written once, while the handler goes on', async () => {
    let finish: (value: unknown) => void = () => {}
    const { crossing, lines } = crossingWith(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const late = new HollwareError('timeout', 'delete_menu did not finish.', 'Read it first.')

    await expect(
      cross(
        { ...crossing, deadline: { ms: 5, error: () => late } },
        deleteMenu,
        INPUT,
        contextWith(['menus:manage']),
      ),
    ).rejects.toBe(late)
    finish({ outcome: 'recorded' })
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(lines.map((line) => [line.outcome, line.errorCode])).toEqual([['failed', 'timeout']])
  })

  it('asks the rate limit of writes for the site and the principal, and refuses a write over it', async () => {
    const { crossing, lines, calls } = crossingWith(() => Promise.resolve({ outcome: 'recorded' }))
    const keys: string[] = []
    const limited = (allowed: boolean): OperationContext => ({
      ...contextWith(['menus:manage', 'content:read']),
      writes: {
        limit: async (key) => {
          keys.push(key)
          return allowed
        },
      },
    })
    const listChangesets = OPERATIONS.find((operation) => operation.name === 'list_changesets')!

    const over = cross(crossing, deleteMenu, INPUT, limited(false))
    await expect(over).rejects.toMatchObject({ code: 'rate_limited' })
    await cross(crossing, listChangesets, {}, limited(false)).catch(() => null)
    await cross(crossing, deleteMenu, INPUT, limited(true))

    expect(keys).toEqual([
      'write:playground:token:usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA:tok_01JAB3XQ8ZK4M6N2P5R7S9T0VB',
      'write:playground:token:usr_01JAB3XQ8ZK4M6N2P5R7S9T0VA:tok_01JAB3XQ8ZK4M6N2P5R7S9T0VB',
    ])
    expect(calls).toHaveLength(1)
    expect(lines[0]).toMatchObject({ outcome: 'failed', errorCode: 'rate_limited' })
  })
})
