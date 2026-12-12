import { describe, expect, it } from 'vite-plus/test'

import { isPreviewRequest, previewHeaders } from '../src/index.ts'

const SESSION = 'hw_pvs_AAAA.BBBB'

function get(url: string, cookie?: string) {
  return new Request(url, cookie === undefined ? {} : { headers: { cookie } })
}

describe('a request outside a preview', () => {
  const outside = [
    get('https://site.test/p'),
    get('https://site.test/p', '__Host-hollware-changeset=nonsense'),
    get('https://site.test/p', `hollware-changeset=${SESSION}`),
    get(`https://site.test/p?hollware-session=${SESSION}`),
  ]

  it('is no preview, and its page carries no header of one', () => {
    expect(outside.map((request) => isPreviewRequest(request))).toEqual([
      false,
      false,
      false,
      false,
    ])
    expect(outside.map((request) => [...previewHeaders(request)])).toEqual([[], [], [], []])
  })

  it('is one once its cookie holds a session, or the URL of the frame of the admin does', () => {
    expect(
      [
        get('https://site.test/p', `a=1; __Host-hollware-changeset=${SESSION}`),
        get(`https://site.test/p?hollware-embed=1&hollware-session=${SESSION}`),
      ].map((request) => isPreviewRequest(request)),
    ).toEqual([true, true])
  })
})
