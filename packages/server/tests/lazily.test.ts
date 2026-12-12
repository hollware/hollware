import { describe, expect, it } from 'vite-plus/test'

import { lazily } from '../src/lazily.ts'

describe('lazily', () => {
  it('loads once, however many callers ask before it settles', async () => {
    let loads = 0
    const load = lazily(async () => ++loads)

    expect(await Promise.all([load(), load(), load()])).toEqual([1, 1, 1])
    expect(await load()).toBe(1)
  })

  it('loads again after a load that failed, so one failure does not stick to the isolate', async () => {
    let loads = 0
    const load = lazily(async () => {
      loads += 1
      if (loads === 1) throw new Error('the chunk did not load')
      return loads
    })

    await expect(load()).rejects.toThrow('the chunk did not load')
    expect(await load()).toBe(2)
    expect(await load()).toBe(2)
  })
})
