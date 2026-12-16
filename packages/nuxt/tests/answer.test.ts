import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

import { createEvent } from 'h3'
import { describe, expect, it } from 'vite-plus/test'

import { answer, forPage } from '../src/runtime/server/answer.ts'

describe('an entry for a page', () => {
  it('keeps what a reader sees, its version and images included, and nothing of how it was checked', () => {
    const images = { 'https://cms.test/a': { width: 800, height: 600, srcset: null, alt: 'A' } }
    expect(
      forPage({
        id: 'ent_1',
        contentVersion: '2.x',
        slug: 'hello',
        frontmatter: { title: 'Hello', img: 'https://cms.test/a' },
        document: { nodes: [] },
        images,
        verdict: { ok: true },
        revision: 'rev_1',
        lastPublication: null,
      }),
    ).toEqual({
      id: 'ent_1',
      contentVersion: '2.x',
      slug: 'hello',
      frontmatter: { title: 'Hello', img: 'https://cms.test/a' },
      document: { nodes: [] },
      images,
    })
  })
})

describe('a read of what the site does not have', () => {
  it.each([
    ['unknown_section', 'No such section in Hollware'],
    ['unknown_content_version', 'No such version in Hollware'],
  ])('answers 404 to %s over a service binding', async (code, statusMessage) => {
    const request = new IncomingMessage(new Socket())
    const refused = answer(createEvent(request, new ServerResponse(request)), () =>
      Promise.reject(Object.assign(new Error('The collection "docs" has no versions.'), { code })),
    )

    await expect(refused).rejects.toMatchObject({ statusCode: 404, statusMessage })
  })

  it('leaves any other error as it came', async () => {
    const failed = Object.assign(new Error('D1 is down.'), { code: 'internal' })
    const request = new IncomingMessage(new Socket())

    await expect(
      answer(createEvent(request, new ServerResponse(request)), () => Promise.reject(failed)),
    ).rejects.toBe(failed)
  })
})
