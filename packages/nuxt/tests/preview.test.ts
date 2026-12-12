import { describe, expect, it } from 'vite-plus/test'

import { secondsCacheRules } from '../src/route-rules.ts'
import { markPreviewRequest, withoutPreviewParams } from '../src/runtime/tags.ts'

const SESSION = 'hw_pvs_eyJzIjoicyJ9.c2ln-_9'
const PAGE = new URL('https://site.test/en/')

type Headers = Record<string, string | string[] | undefined>

describe('a request in a preview', () => {
  it('gets a fresh header of its own for Nitro to vary on, and a request outside one gets none', () => {
    const first: Headers = { cookie: `__Host-hollware-changeset=${SESSION}` }
    const second: Headers = { cookie: `__Host-hollware-changeset=${SESSION}` }
    const forged: Headers = { 'x-hollware-preview': 'shared', cookie: 'hollware-changeset=x' }
    const framed: Headers = {}

    for (const headers of [first, second, forged]) markPreviewRequest(headers, PAGE)
    markPreviewRequest(
      framed,
      new URL(`https://site.test/en/?hollware-embed=1&hollware-session=${SESSION}`),
    )

    expect(first['x-hollware-preview']).toMatch(/^[0-9a-f-]{36}$/)
    expect(second['x-hollware-preview']).not.toBe(first['x-hollware-preview'])
    expect(framed['x-hollware-preview']).toMatch(/^[0-9a-f-]{36}$/)
    expect(forged).toEqual({ cookie: 'hollware-changeset=x' })
  })
})

describe('the cache of `hollware.cache: <seconds>`', () => {
  it('keeps pages for that long, varied on the preview header, and never the module routes', () => {
    expect(secondsCacheRules(60)).toEqual({
      '/**': { cache: { swr: true, maxAge: 60, varies: ['x-hollware-preview'] } },
      '/_hollware/**': { swr: false, cache: false },
    })
  })
})

describe('the path of a page rendered for an embedded preview', () => {
  it('keeps its other parameters and loses the ticket and the session, which never reach the payload', () => {
    expect(withoutPreviewParams(`/en/?a=1&hollware-session=${SESSION}&hollware-embed=1`)).toBe(
      '/en/?a=1&hollware-embed=1',
    )
    expect(withoutPreviewParams(`/en/?hollware%2Dpreview=hw_pvt_x`)).toBe('/en/')
    expect(withoutPreviewParams('/en/')).toBe('/en/')
  })
})
