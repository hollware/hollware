import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent, type H3Event } from 'h3'
import { describe, expect, it, vi } from 'vite-plus/test'

const page: { event: H3Event | undefined } = { event: undefined }
const errors: ((context: { response: Response }) => void)[] = []

vi.mock('nuxt/app', () => ({
  useRequestEvent: () => page.event,
  useFetch: (
    _path: unknown,
    options: { onResponseError: (context: { response: Response }) => void },
  ) => {
    errors.push(options.onResponseError)
    return {}
  },
}))

const { useHollwareEntry, useHollwarePage } = await import('../src/runtime/composables.ts')

const CLEARED = '__Host-hollware-changeset=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'

function refused(): Response {
  const headers = new Headers()
  headers.append('set-cookie', CLEARED)
  headers.append('set-cookie', 'other=1; Path=/')
  return new Response(null, { status: 404, headers })
}

function newEvent(): H3Event {
  const request = new IncomingMessage(new Socket())
  return createEvent(request, new ServerResponse(request))
}

async function cookiesOf(reads: (() => unknown)[]): Promise<unknown> {
  const event = newEvent()
  page.event = event
  errors.length = 0
  for (const read of reads) await read()
  for (const onError of errors) onError({ response: refused() })
  return event.node.res.getHeader('set-cookie')
}

describe('a page whose preview Hollware refuses', () => {
  it('carries the cookies of a refused read of an entry or a page to the page', async () => {
    expect([
      await cookiesOf([() => useHollwareEntry('blog', 'en', 'hello')]),
      await cookiesOf([() => useHollwarePage('/en/blog/hello/')]),
    ]).toEqual([
      [CLEARED, 'other=1; Path=/'],
      [CLEARED, 'other=1; Path=/'],
    ])
  })

  it('clears the cookie once, however many of its reads were refused', async () => {
    expect(
      await cookiesOf([
        () => useHollwareEntry('blog', 'en', 'hello', { outline: true }),
        () => useHollwareEntry('blog', 'en', 'hello'),
        () => useHollwarePage('/en/blog/hello/'),
      ]),
    ).toEqual([CLEARED, 'other=1; Path=/'])
  })

  it('carries nothing in the browser, where there is no request of the page', async () => {
    page.event = undefined
    errors.length = 0
    await useHollwareEntry('blog', 'en', 'hello')

    expect(() => errors[0]?.({ response: refused() })).not.toThrow()
  })
})
