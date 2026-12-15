import { HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { seedToken } from '../auth/support.ts'
import { SITE_KEY, boot, onlyCall } from './support.ts'

describe('GET /v1/site', () => {
  it.each([
    ['unauthorized', 401],
    ['insufficient_scope', 403],
    ['unknown_section', 404],
    ['conflict', 409],
    ['output_too_large', 422],
    ['unavailable', 503],
    ['timeout', 504],
  ] as const)('answers the error %s of a read with %i', async (code, status) => {
    const worker = boot({
      overrides: {
        describe_site: async () => {
          throw new HollwareError(code, 'The read refused.', 'Do what the fix says.')
        },
      },
    })
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })

    const response = await worker.send('/v1/site', { token })

    expect([response.status, Reflect.get(Object(await response.json()), 'code')]).toEqual([
      status,
      code,
    ])
  })
})

describe('GET /v1/:collection', () => {
  it('passes where as JSON and orderBy with its direction, ascending when none is given', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })
    const where = encodeURIComponent(JSON.stringify({ tags: { contains: 'cms' } }))

    await worker.send(`/v1/blog?where=${where}&orderBy=date&direction=desc`, { token })
    const first = onlyCall(worker.seen).input
    worker.seen.length = 0
    await worker.send('/v1/blog?orderBy=date', { token })

    expect([first, onlyCall(worker.seen).input]).toEqual([
      {
        collection: 'blog',
        limit: 20,
        where: { tags: { contains: 'cms' } },
        orderBy: { field: 'date', direction: 'desc' },
      },
      { collection: 'blog', limit: 20, orderBy: { field: 'date', direction: 'asc' } },
    ])
  })

  it('refuses a where that is no JSON and a direction that is neither asc nor desc, calling nothing', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })

    const answers = []
    for (const query of ['where=%7Bprice', 'orderBy=date&direction=up']) {
      const response = await worker.send(`/v1/blog?${query}`, { token })
      const { code, message } = Object(await response.json())
      answers.push([response.status, code, message])
    }

    expect(answers).toEqual([
      [400, 'invalid_input', 'where is not JSON.'],
      [400, 'invalid_input', 'The direction up is not asc or desc.'],
    ])
    expect(worker.seen).toEqual([])
  })
})

describe('fallback over HTTP', () => {
  it('passes fallback=false as false and fallback=true as true to an entry, a list and a search, and none when it is not given', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })

    const fallbacks = []
    for (const path of ['/v1/blog/es/hello-world?', '/v1/blog?', '/v1/search?q=tide&']) {
      for (const query of ['fallback=false', 'fallback=true', '']) {
        worker.seen.length = 0
        await worker.send(`${path}${query}`, { token })
        fallbacks.push(Reflect.get(Object(onlyCall(worker.seen).input), 'fallback'))
      }
    }

    expect(fallbacks).toEqual([
      false,
      true,
      undefined,
      false,
      true,
      undefined,
      false,
      true,
      undefined,
    ])
  })

  it('is a query parameter of the reads that take it in the OpenAPI document', async () => {
    const worker = boot()

    const document = Object(await (await worker.send('/v1/openapi.json')).json())
    const paths: Record<
      string,
      { get?: { operationId: string; parameters?: { name: string }[] } }
    > = document.paths
    const taking = Object.values(paths).flatMap(({ get }) =>
      get?.parameters?.some((parameter) => parameter.name === 'fallback') === true
        ? [get.operationId]
        : [],
    )

    expect(taking).toEqual([
      'resolve_path',
      'search',
      'list_entries',
      'get_navigation',
      'get_entry',
    ])
  })
})

describe('contentVersion over HTTP', () => {
  const PATHS = [
    '/v1/blog?contentVersion=2.x',
    '/v1/blog/navigation?contentVersion=2.x',
    '/v1/blog/translations/group?contentVersion=2.x',
    '/v1/blog/en/hello-world?contentVersion=2.x',
    '/v1/redirects?collection=blog&contentVersion=2.x',
    '/v1/search?q=tide&collection=blog&contentVersion=2.x',
  ]

  it('reaches every read that takes it: a collection without versions refuses it', async () => {
    const worker = boot()
    const { token } = await seedToken(env.DB, SITE_KEY, { read: true })

    const answers = []
    for (const path of PATHS) {
      const response = await worker.send(path, { token })
      answers.push([response.status, Reflect.get(Object(await response.json()), 'code')])
    }

    expect(answers).toEqual(PATHS.map(() => [404, 'unknown_content_version']))
    expect(worker.seen).toEqual([])
  })

  it('is a query parameter of those reads in the OpenAPI document', async () => {
    const worker = boot()

    const document = Object(await (await worker.send('/v1/openapi.json')).json())
    const paths: Record<
      string,
      { get?: { operationId: string; parameters?: { name: string }[] } }
    > = document.paths
    const taking = Object.values(paths).flatMap(({ get }) =>
      get?.parameters?.some((parameter) => parameter.name === 'contentVersion') === true
        ? [get.operationId]
        : [],
    )

    expect(taking).toEqual([
      'get_menu',
      'list_redirects',
      'search',
      'list_entries',
      'get_navigation',
      'get_translations',
      'get_entry',
    ])
  })
})
