import { describe, expect, it } from 'vite-plus/test'

import { isPreviewRefusal, isSecureRequest } from '../src/preview.ts'
import { HollwareClientError } from '../src/index.ts'

describe('a request over plain HTTP', () => {
  it('is not secure only on http://localhost and http://127.0.0.1', () => {
    expect(
      [
        'http://localhost:4321/a',
        'http://127.0.0.1/a',
        'https://localhost/a',
        'http://site.test/a',
        'https://site.test/a',
      ].map((url) => isSecureRequest(url)),
    ).toEqual([false, false, true, true, true])
  })
})

describe('a refusal of a preview', () => {
  it('is the code invalid_preview, however the error arrives', () => {
    const http = new HollwareClientError(
      400,
      'invalid_preview',
      'This preview link has expired.',
      null,
    )
    const wrapped = new Error('Hollware answered 400', {
      cause: Object.assign(new Error('This preview link is not valid.'), {
        code: 'invalid_preview',
      }),
    })

    expect([isPreviewRefusal(http), isPreviewRefusal(wrapped)]).toEqual([true, true])
  })

  it('is not another error, a missing secret or no error', () => {
    expect(
      [
        new Error('boom'),
        new Error(
          'This Hollware cannot check preview links: it has no HOLLWARE_SECRET of 32 characters or more.',
        ),
        'This preview link has expired.',
        Object.assign(new Error('This preview link has expired.'), { code: 'invalid_input' }),
        undefined,
      ].map((error) => isPreviewRefusal(error)),
    ).toEqual([false, false, false, false, false])
  })
})
