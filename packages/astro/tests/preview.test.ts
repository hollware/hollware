import { describe, expect, it } from 'vite-plus/test'

import { hollwarePreview } from '../src/preview.ts'

const SESSION = 'hw_pvs_AAAA.BBBB'

const absent = () => {
  throw new Error('Hollware: the Worker has no service binding HOLLWARE_PREVIEW')
}

async function through(url: string, page: Response, cookie?: string) {
  const locals: Record<string, unknown> = {}
  const request = new Request(url, cookie === undefined ? {} : { headers: { cookie } })
  const context = { request, url: new URL(url), locals }
  const answer: Response = await Reflect.apply(
    hollwarePreview({ site: 'blog', preview: absent }),
    undefined,
    [context, () => Promise.resolve(page)],
  )
  return { answer, locals }
}

describe('hollwarePreview', () => {
  it('serves a page outside a preview as it is, without reaching for the binding', async () => {
    const { answer, locals } = await through(
      'https://blog.example/blog/',
      new Response('page', { headers: { 'cache-control': 'public, max-age=60' } }),
    )

    expect([
      answer.status,
      await answer.text(),
      answer.headers.get('cache-control'),
      locals['hollwareChangeset'],
    ]).toEqual([200, 'page', 'public, max-age=60', undefined])
  })

  it('keeps no page of a preview, even one whose headers cannot change', async () => {
    const { answer, locals } = await through(
      'https://blog.example/blog/hola/',
      Response.redirect('https://blog.example/blog/', 302),
      `__Host-hollware-changeset=${SESSION}`,
    )

    expect([answer.status, answer.headers.get('cache-control')]).toEqual([302, 'private, no-store'])
    expect(answer.headers.get('referrer-policy')).toBeNull()
    expect(locals['hollwareChangeset']).toEqual({
      session: SESSION,
      origin: 'https://blog.example',
    })
  })

  it('reads the session of the frame of the admin from its URL, and leaks no referrer', async () => {
    const { answer, locals } = await through(
      `https://blog.example/?hollware-embed=1&hollware-session=${SESSION}`,
      new Response('page'),
    )

    expect(answer.headers.get('referrer-policy')).toBe('no-referrer')
    expect(answer.headers.get('set-cookie')).toBeNull()
    expect(locals['hollwareChangeset']).toEqual({
      session: SESSION,
      origin: 'https://blog.example',
    })
  })
})
