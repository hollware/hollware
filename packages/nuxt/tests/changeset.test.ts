import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent, type H3Event } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({
    hollware: {
      site: 'blog',
      binding: 'HOLLWARE',
      previewBinding: 'HOLLWARE_PREVIEW',
      url: 'https://cms.example.com',
      token: 'hw_tok_read',
    },
  }),
}))

const { changesetPreviewOf } = await import('../src/runtime/server/changeset.ts')

const SESSION = 'hw_pvs_claims.signature'

function eventAt(url: string): H3Event {
  const request = new IncomingMessage(new Socket())
  const event = createEvent(request, new ServerResponse(request))
  event.context['cloudflare'] = { env: {}, request: new Request(url) }
  return event
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the preview of a Nuxt site that reads Hollware over HTTP', () => {
  it('reads the candidate from the read API with the session and the origin of the page', async () => {
    const sent: Request[] = []
    vi.stubGlobal('fetch', (request: Request) => {
      sent.push(request)
      return Promise.resolve(Response.json({ outcome: 'ok', site: { name: 'blog' } }))
    })
    const reader = changesetPreviewOf(
      eventAt(`https://blog.example.com/posts/hello/?hollware-embed=1&hollware-session=${SESSION}`),
    )

    await reader?.describeSite('blog')

    expect(
      sent.map((request) => [
        request.url,
        request.headers.get('authorization'),
        request.headers.get('hollware-preview-session'),
        request.headers.get('hollware-preview-origin'),
      ]),
    ).toEqual([
      [
        'https://cms.example.com/v1/site',
        'Bearer hw_tok_read',
        SESSION,
        'https://blog.example.com',
      ],
    ])
  })
})
