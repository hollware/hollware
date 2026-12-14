import { describe, expect, it } from 'vite-plus/test'

import {
  deletable,
  familyOf,
  redirectTargets,
  restorable,
  versionRows,
} from '../app/lib/content-versions.ts'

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
    next: 8,
    aliases: { stable: '2.x', latest: '3.x', next: '3.x' },
    versions: {
      docs: { ...EDITION, key: '1.x', order: 1 },
      'docs@3': { ...EDITION, key: '3.x', order: 3, maintenance: 'prerelease' },
      'docs@5': { ...EDITION, key: '4.x', order: 4, visibility: 'private' },
      'docs@6': { ...EDITION, key: '5.x', order: 5, maintenance: 'archived' },
      'docs@7': { ...EDITION, key: '6.x', order: 6, state: 'preparing' },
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
      ['docs@5', '4.x', []],
      ['docs@6', '5.x', []],
      ['docs@7', '6.x', []],
    ])
    expect(versionRows(VERSIONS, 'pages')).toEqual([])
    expect([familyOf('docs@3'), familyOf('docs')]).toEqual(['docs', 'docs'])
  })

  it('offer every version but the default to delete, toward a ready one readers see', () => {
    const rows = versionRows(VERSIONS, 'docs')

    expect(deletable(rows)).toEqual(['1.x', '3.x', '4.x', '5.x', '6.x'])
    expect(redirectTargets(rows, '1.x')).toEqual(['2.x', '3.x', '5.x'])
  })

  it('offer to restore the ready versions that are not archived', () => {
    expect(restorable(versionRows(VERSIONS, 'docs'))).toEqual(['1.x', '2.x', '3.x', '4.x'])
  })
})
