import { describe, expect, it } from 'vite-plus/test'

import { familyOf, versionRows } from '../app/lib/content-versions.ts'

const EDITION = {
  label: {},
  copiedFrom: null,
  maintenance: 'supported',
  visibility: 'public',
  indexing: null,
  state: 'ready',
} as const

const VERSIONS = {
  docs: {
    urlStrategy: 'clean',
    next: 5,
    aliases: { stable: '2.x', latest: '3.x', next: '3.x' },
    versions: {
      docs: { ...EDITION, key: '1.x', order: 1 },
      'docs@3': { ...EDITION, key: '3.x', order: 3, maintenance: 'prerelease' },
      'docs@2': { ...EDITION, key: '2.x', order: 2 },
      'docs@4': { ...EDITION, key: '0.x', order: 0, state: 'deleted' },
    },
  },
} as const

describe('the versions of a collection in the admin', () => {
  it('are those of its family, by order, each with its aliases, and none deleted', () => {
    expect(versionRows(VERSIONS, 'docs@3').map((row) => [row.name, row.key, row.aliases])).toEqual([
      ['docs', '1.x', []],
      ['docs@2', '2.x', ['stable']],
      ['docs@3', '3.x', ['latest', 'next']],
    ])
    expect(versionRows(VERSIONS, 'pages')).toEqual([])
    expect([familyOf('docs@3'), familyOf('docs')]).toEqual(['docs', 'docs'])
  })
})
