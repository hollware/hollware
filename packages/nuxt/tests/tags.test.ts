import { describe, expect, it } from 'vite-plus/test'

import {
  edgeHeaders,
  embedScrollKey,
  entryTags,
  groupTags,
  listTags,
  navigationTags,
  recordTags,
  tagsOf,
} from '../src/runtime/tags.ts'

describe('the tags of a response', () => {
  it('gather what each read showed, once each', () => {
    const event = { context: {} }
    const entry = { id: 'ent_1' }

    recordTags(event, entryTags(entry))
    recordTags(event, listTags('blog', undefined, [entry, { id: 'ent_2' }]))
    recordTags(event, groupTags('blog', 'hola', [entry]))

    expect(tagsOf(event)).toEqual(['entry:ent_1', 'list:blog:*', 'entry:ent_2', 'group:blog:hola'])
    expect(listTags('blog', 'es', [])).toEqual(['list:blog:es'])
  })

  it('tag a navigation with the list of its collection in the locale it answered', () => {
    expect(navigationTags('docs', 'en')).toEqual(['list:docs:en'])
  })

  it('end the list and group tags of a collection with versions with the version served', () => {
    const served = [{ id: 'ent_1', contentVersion: '2.x' }]

    expect([
      ...listTags('docs', 'en', served, 'stable'),
      ...listTags('docs', undefined, [], '1.x'),
      ...groupTags('docs', 'hola', served),
      ...groupTags('docs', 'hola', [], '1.x'),
      ...navigationTags('docs', 'en', '2.x'),
    ]).toEqual([
      'list:docs:en:2.x',
      'entry:ent_1',
      'list:docs:*:1.x',
      'group:docs:hola:2.x',
      'entry:ent_1',
      'group:docs:hola:1.x',
      'list:docs:en:2.x',
    ])
  })

  it('let the edge keep a GET that answered 200 and read Hollware, and nothing else', () => {
    expect(edgeHeaders(['entry:ent_1'], 200, 'GET')).toEqual({
      'cache-tag': 'entry:ent_1',
      'cache-control': 'public, max-age=0',
      'cloudflare-cdn-cache-control': 'max-age=31536000, stale-if-error=31536000',
    })
    expect([
      edgeHeaders(['entry:ent_1'], 404, 'GET'),
      edgeHeaders(['entry:ent_1'], 200, 'POST'),
      edgeHeaders([], 200, 'GET'),
    ]).toEqual([null, null, null])
  })
})

describe('where an embedded preview keeps its scroll', () => {
  it('keys the scroll by the path of a page in the live preview, and keeps none for a visitor', () => {
    expect(embedScrollKey('https://site.test/es/install/?hollware-embed=1')).toBe(
      'hollware-embed-scroll:/es/install/',
    )
    expect(embedScrollKey('https://site.test/es/install/')).toBeNull()
    expect(embedScrollKey('https://site.test/es/install/?hollware-embed=0')).toBeNull()
  })
})
