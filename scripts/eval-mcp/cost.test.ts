import { describe, expect, it } from 'vite-plus/test'

import { costOf, pricesOf, projectionOf } from './cost.ts'

const USAGE = { input: 2_000_000, output: 100_000, cacheCreation: 400_000, cacheRead: 1_000_000 }

describe('the cost of a run', () => {
  it('reads the prices of each model per million tokens: input, output, cache write, cache read', () => {
    expect(pricesOf('a=3/15/3.75/0.3, b=1/5/1.25/0.1')).toEqual({
      a: { input: 3, output: 15, cacheCreation: 3.75, cacheRead: 0.3 },
      b: { input: 1, output: 5, cacheCreation: 1.25, cacheRead: 0.1 },
    })
    expect(() => pricesOf('a=3/15/3.75/0.3,a=0/0/0/0')).toThrow('--prices names a twice')
    expect(pricesOf('a=3/15/3.75/0.3')['constructor']).toBeUndefined()
    expect(() => pricesOf('a=1.4005/10/0/0')).toThrow('at most three decimals')
    expect(() => pricesOf('a=3/15')).toThrow(
      '--prices takes model=input/output/cache-write/cache-read in USD per million tokens with at most three decimals, comma-separated',
    )
    expect(() => pricesOf(`a=${'9'.repeat(400)}/1/1/1`)).toThrow(
      '--prices gives a a price that is not a finite number',
    )
  })

  it('prices each kind of token apart: 6 + 1.5 + 1.5 + 0.3 dollars', () => {
    expect(costOf(USAGE, { input: 3, output: 15, cacheCreation: 3.75, cacheRead: 0.3 })).toBe(9.3)
  })

  it('projects what a trial of a pilot cost, its retries included, over the trials planned, and names what it could not measure or price', () => {
    const measured = [
      { pair: 'p1', model: 'a', profile: 'full', usage: USAGE, elapsedMs: 30_000, invalid: null },
      {
        pair: 'p2',
        model: 'a',
        profile: 'full',
        usage: { ...USAGE, input: 0 },
        elapsedMs: 90_000,
        invalid: null,
      },
    ]
    const price = { a: { input: 3, output: 15, cacheCreation: 3.75, cacheRead: 0.3 } }
    expect(projectionOf(measured, [{ model: 'a', profile: 'full', trials: 10 }], price, 2)).toEqual(
      { usd: 63, minutes: 5, unmeasured: [], unpriced: [] },
    )
    expect(
      projectionOf(
        measured,
        [
          { model: 'a', profile: 'full', trials: 10 },
          { model: 'a', profile: 'editorial', trials: 10 },
        ],
        price,
        2,
      ),
    ).toEqual({ usd: null, minutes: null, unmeasured: ['a editorial'], unpriced: [] })
    expect(projectionOf(measured, [{ model: 'a', profile: 'full', trials: 10 }], null, 2)).toEqual({
      usd: null,
      minutes: 5,
      unmeasured: [],
      unpriced: ['a'],
    })
    const retried = measured.map((one, at) => ({
      ...one,
      pair: 'p1',
      invalid: at === 0 ? { stage: 'mcp' } : null,
    }))
    expect(projectionOf(retried, [{ model: 'a', profile: 'full', trials: 10 }], price, 2)).toEqual({
      usd: 126,
      minutes: 10,
      unmeasured: [],
      unpriced: [],
    })
  })

  it('measures nothing from a pair no attempt of which completed', () => {
    const measured = [
      { pair: 'p1', model: 'a', profile: 'full', usage: USAGE, elapsedMs: 60_000, invalid: null },
      {
        pair: 'p2',
        model: 'a',
        profile: 'full',
        usage: { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
        elapsedMs: 10,
        invalid: { stage: 'setup' },
      },
    ]
    const price = { a: { input: 3, output: 15, cacheCreation: 3.75, cacheRead: 0.3 } }
    const plan = [{ model: 'a', profile: 'full', trials: 10 }]

    expect(projectionOf(measured, plan, price, 1)).toEqual({
      usd: 93,
      minutes: 10,
      unmeasured: [],
      unpriced: [],
    })
    expect(
      projectionOf(measured, [...plan, { model: 'a', profile: 'editorial', trials: 0 }], price, 1)
        .unmeasured,
    ).toEqual([])
    expect(projectionOf(measured.slice(1), plan, price, 1)).toEqual({
      usd: null,
      minutes: null,
      unmeasured: ['a full'],
      unpriced: [],
    })
  })
})
