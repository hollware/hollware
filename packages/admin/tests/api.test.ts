import { expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { OPERATIONS } from '@hollware/core'
import { ApiError, createApi, describe, READS } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'

function world(answer: (url: string, method: string) => Response) {
  const sent: { url: string; method: string; authorization: string | null; body: string }[] = []
  const signIns: string[] = []
  let forgotten = false
  let writes = 0
  const auth: Auth = {
    signIn: async (returnTo) => void signIns.push(returnTo),
    switchSite: async (_site, returnTo) => void signIns.push(returnTo),
    complete: async () => '/',
    token: async () => 'access-1',
    forget: () => {
      forgotten = true
    },
    signOut: async () => {
      throw new Error('the api never signs out')
    },
  }
  const api = createApi({
    text: () => en.api,
    fetch: async (input, init) => {
      sent.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        authorization: new Headers(init?.headers).get('authorization'),
        body:
          typeof init?.body === 'string'
            ? init.body
            : init?.body instanceof Blob
              ? `a file of ${init.body.size} bytes`
              : '',
      })
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return answer(url, init?.method ?? 'GET')
    },
    auth,
    here: () => '/admin/reviews',
    written: () => {
      writes++
    },
  })
  return { api, sent, signIns, forgotten: () => forgotten, writes: () => writes }
}

it('calls an operation and an admin route with the token', async () => {
  const w = world(() => Response.json({ outcome: 'ok', reviews: [] }))

  await w.api.call('list_reviews', { status: 'pending' })
  await w.api.admin('tokens')
  await w.api.admin('invitations', { role: 'author' })
  await w.api.adminDelete('agents/usr_1')

  expect(w.sent).toEqual([
    {
      url: '/v1/ops/list_reviews',
      method: 'POST',
      authorization: 'Bearer access-1',
      body: '{"status":"pending"}',
    },
    { url: '/v1/admin/tokens', method: 'GET', authorization: 'Bearer access-1', body: '' },
    {
      url: '/v1/admin/invitations',
      method: 'POST',
      authorization: 'Bearer access-1',
      body: '{"role":"author"}',
    },
    { url: '/v1/admin/agents/usr_1', method: 'DELETE', authorization: 'Bearer access-1', body: '' },
  ])
})

it('fetches a file of the admin with the token, and reads it as it is', async () => {
  const w = world(() => new Response('a,b\r\n1,2\r\n', { headers: { 'content-type': 'text/csv' } }))

  const file = await w.api.file('activity.csv?action=publish')

  expect(await file.text()).toBe('a,b\r\n1,2\r\n')
  expect(w.sent).toEqual([
    {
      url: '/v1/admin/activity.csv?action=publish',
      method: 'GET',
      authorization: 'Bearer access-1',
      body: '',
    },
  ])
})

it('sends the person to sign in again on a 401, back to where they were', async () => {
  const w = world(() => new Response(null, { status: 401 }))

  void w.api.admin('tokens')
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(w.forgotten()).toBe(true)
  expect(w.signIns).toEqual(['/admin/reviews'])
})

it('answers an error in words as an ApiError, with its code and its fix', async () => {
  const w = world(() =>
    Response.json(
      { code: 'forbidden', message: 'Only the admin may do this.', fix: 'Sign in.' },
      { status: 403 },
    ),
  )

  await expect(w.api.admin('tokens')).rejects.toEqual(
    new ApiError('forbidden', 'Only the admin may do this.', 'Sign in.'),
  )
  await expect(w.api.admin('tokens')).rejects.toMatchObject({ code: 'forbidden', fix: 'Sign in.' })
})

const READY = {
  outcome: 'ready',
  upload: {
    id: 'upl_1',
    parts: [
      { part: 1, bytes: 10 },
      { part: 2, bytes: 3 },
    ],
    expiresAt: '2026-10-13T13:00:00.000Z',
  },
  urls: [
    'https://hollware.test/uploads/blog/upl_1/1?token=t',
    'https://hollware.test/uploads/blog/upl_1/2?token=t',
  ],
}

it('asks for the URLs of an upload, PUTs each part to its URL with no token, then completes it', async () => {
  const w = world((url, method) => {
    if (url === '/v1/ops/request_upload') return Response.json(READY)
    if (method === 'PUT') return Response.json({ outcome: 'uploaded', part: 1, etag: 'e' })
    return Response.json({ outcome: 'created' })
  })

  const answer = await w.api.upload(new Blob([new Uint8Array(13)]), {
    filename: 'launch.mp4',
    alt: 'The launch',
  })

  expect(answer).toEqual({ outcome: 'created' })
  expect(
    w.sent.map(({ url, method, authorization, body }) => [method, url, authorization, body]),
  ).toEqual([
    [
      'POST',
      '/v1/ops/request_upload',
      'Bearer access-1',
      '{"filename":"launch.mp4","alt":"The launch","bytes":13}',
    ],
    ['PUT', 'https://hollware.test/uploads/blog/upl_1/1?token=t', null, 'a file of 10 bytes'],
    ['PUT', 'https://hollware.test/uploads/blog/upl_1/2?token=t', null, 'a file of 3 bytes'],
    ['POST', '/v1/ops/complete_upload', 'Bearer access-1', '{"id":"upl_1"}'],
  ])
  expect(w.writes()).toBe(1)
})

it('answers the asset a request for an upload finds, and sends no part', async () => {
  const w = world(() => Response.json({ outcome: 'exists', asset: { id: 'ast_1' } }))

  const answer = await w.api.upload(new Blob(['%PDF-1.7 abc']), { filename: 'a.pdf', alt: 'A' })

  expect(answer).toEqual({ outcome: 'exists', asset: { id: 'ast_1' } })
  expect(w.sent.map(({ url }) => url)).toEqual(['/v1/ops/request_upload'])
})

it('aborts an upload when a part fails, and answers why', async () => {
  const w = world((url, method) => {
    if (url === '/v1/ops/request_upload') return Response.json(READY)
    if (method === 'PUT') {
      return Response.json(
        { outcome: 'refused', problem: { message: 'The part failed.', fix: 'Try again.' } },
        { status: 400 },
      )
    }
    return Response.json({ outcome: 'aborted' })
  })

  await expect(
    w.api.upload(new Blob([new Uint8Array(13)]), { filename: 'a.mp4', alt: 'A' }),
  ).rejects.toEqual(new ApiError('internal', 'The part failed.', 'Try again.'))
  expect(w.sent.map(({ url, method }) => [method, url])).toEqual([
    ['POST', '/v1/ops/request_upload'],
    ['PUT', 'https://hollware.test/uploads/blog/upl_1/1?token=t'],
    ['DELETE', '/v1/uploads/upl_1'],
  ])
  expect(w.writes()).toBe(0)
})

it('tells of every write once it is done, and of no read, so what the admin shows is read again', async () => {
  const w = world(() => Response.json({ outcome: 'ok' }))
  await w.api.call('list_reviews', { status: 'pending' })
  await w.api.admin('tokens')
  await w.api.file('assets/ast_1')
  expect(w.writes()).toBe(0)
  await w.api.call('approve_review', { id: 'rvw_01J0000000000000000000000A' })
  await w.api.admin('tokens/tok_1/revoke', {})
  await w.api.adminDelete('webhooks/whk_1')
  expect(w.writes()).toBe(3)

  const failing = world(() => Response.json({ code: 'conflict' }, { status: 409 }))
  await expect(failing.api.call('publish', { id: 'ent_1', version: 1 })).rejects.toThrow()
  expect(failing.writes()).toBe(0)
})

it('reads only the operations that core says read', () => {
  expect(
    OPERATIONS.filter((operation) => operation.effect === 'read')
      .map((operation) => operation.name)
      .sort(),
  ).toEqual([...READS].sort())
})

it('describes an error of Hollware by its message and fix, and any other by its text', () => {
  expect([
    describe(new ApiError('conflict', 'It moved since you read it.', 'Read it again.')),
    describe(new TypeError('Failed to fetch')),
  ]).toEqual(['It moved since you read it. Read it again.', 'TypeError: Failed to fetch'])
})
