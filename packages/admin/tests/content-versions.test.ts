import { describe, expect, it } from 'vite-plus/test'

import {
  appendComparison,
  comparable,
  deletable,
  familyOf,
  portCounts,
  portTargets,
  redirectTargets,
  restorable,
  versionEntryPath,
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

  it('carry a change to the other ready versions that are not archived', () => {
    expect(portTargets(versionRows(VERSIONS, 'docs'), '2.x')).toEqual(['1.x', '3.x', '4.x'])
  })

  it('count what a port carried, what waits and the versions it skipped', () => {
    const entry = {
      id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      collection: 'docs',
      locale: 'en',
      slug: 'guide',
      parent: null,
      slugPath: 'guide',
      position: null,
      translationGroup: null,
      status: 'published' as const,
      version: 2,
      frontmatter: {},
      tags: [],
      hasUnpublishedChanges: true,
      publishedAt: null,
      scheduledAt: null,
      deletedAt: null,
      updatedAt: '2026-12-14T12:00:00.000Z',
    }

    expect(
      portCounts({
        outcome: 'ported',
        ported: [entry, entry],
        conflicts: [{ entry, conflicts: [] }],
        unchanged: [],
        missing: ['1.x'],
        archived: ['0.x'],
      }),
    ).toEqual({ ported: 2, waiting: 1, unchanged: 0, missing: ['1.x'], archived: ['0.x'] })
    expect(portCounts({ outcome: 'not_found' })).toEqual({
      ported: 0,
      waiting: 0,
      unchanged: 0,
      missing: [],
      archived: [],
    })
  })

  it('compare the ready versions, and link each page to its entry in its version', () => {
    expect(comparable(versionRows(VERSIONS, 'docs'))).toEqual(['1.x', '2.x', '3.x', '4.x', '5.x'])
    expect(versionEntryPath('docs@3', '3.x', { locale: 'es', slug: 'guia' })).toBe(
      '/entries/docs/es/guia?contentVersion=3.x',
    )
  })

  it('add the next page of a comparison to the lists shown', () => {
    const page = (pageKey: string, nextCursor: string | null) => {
      const side = { id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', slug: pageKey, path: null }
      const at = { pageKey, locale: 'en' }
      return {
        outcome: 'ok' as const,
        onlyIn: { from: [{ ...at, ...side }], to: [] },
        changed: [{ ...at, from: side, to: side, sections: [], fields: ['title'] }],
        identical: [{ ...at, from: side, to: side }],
        nextCursor,
      }
    }

    const both = appendComparison(page('a', 'next'), page('b', null))

    expect([
      both.onlyIn.from.map((one) => one.pageKey),
      both.changed.map((one) => one.pageKey),
      both.identical.map((one) => one.pageKey),
      both.nextCursor,
    ]).toEqual([['a', 'b'], ['a', 'b'], ['a', 'b'], null])
    expect(appendComparison(null, page('c', 'next')).nextCursor).toBe('next')
  })
})
