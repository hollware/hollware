import { beforeAll, describe, expect, it } from 'vitest'

import { encodeCursor, type CursorPosition } from '../../src/db/cursor.ts'
import { connect } from '../../src/db/d1.ts'
import {
  listEntriesQuery,
  listTranslationsQuery,
  redirectsQuery,
  servedPathsQuery,
} from '../../src/db/reads.ts'
import type { ListQuery } from '../../src/ports.ts'
import { recordStatements, seedOwner, siteKey } from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const ENTRIES = 3 * 3 * 120

async function seedCollections(site: string): Promise<void> {
  await content
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120)
      INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, translation_group,
        status, version, head_rev, published_rev, published_at, published_sort_key, created_at,
        updated_at)
      SELECT c.collection || '_' || l.locale || '_' || n.i || '_' || ?1, ?1, c.collection, l.locale,
        'slug-' || n.i, 'slug-' || n.i, 'group-' || n.i,
        CASE WHEN n.i % 2 = 0 THEN 'published' ELSE 'draft' END, 1, 'rev_' || n.i,
        CASE WHEN n.i % 2 = 0 THEN 'rev_' || n.i END,
        CASE WHEN n.i % 2 = 0 THEN '2026-10-01T00:00:00.000Z' END,
        CASE WHEN n.i % 2 = 0 THEN printf('k%03d', n.i % 40) END,
        '2026-10-01T00:00:00.000Z', printf('2026-10-12T%02d:%02d:00.000Z', n.i % 24, n.i % 60)
      FROM n,
        (SELECT 'blog' AS collection UNION ALL SELECT 'docs' UNION ALL SELECT 'news') c,
        (SELECT 'en' AS locale UNION ALL SELECT 'es' UNION ALL SELECT 'pt') l`,
    )
    .bind(site)
    .run()
}

interface Shape {
  readonly name: string
  readonly query: ListQuery
  readonly after?: CursorPosition
  readonly access: string
}

const HEAD_AFTER = { key: '2026-10-12T10:00:00.000Z', id: 'blog_en_5_x' }
const PUBLISHED_AFTER = { key: 'k020', id: 'blog_en_60_x' }
const CHANGED_SINCE = '2026-10-12T06:00:00.000Z'

const SHAPES: readonly Shape[] = [
  {
    name: 'the head view of a collection',
    query: { collection: 'blog', view: 'head', limit: 20 },
    access: 'SEARCH entries USING INDEX entries_head (site_id=? AND collection=?)',
  },
  {
    name: 'the head view of a collection after a cursor',
    query: { collection: 'blog', view: 'head', limit: 20 },
    after: HEAD_AFTER,
    access:
      'SEARCH entries USING INDEX entries_head (site_id=? AND collection=? AND (updated_at,id)<(?,?))',
  },
  {
    name: 'the head view of a locale',
    query: { collection: 'blog', view: 'head', limit: 20, locale: 'en' },
    access:
      'SEARCH entries USING INDEX entries_head_locale (site_id=? AND collection=? AND locale=?)',
  },
  {
    name: 'the head view of a locale after a cursor',
    query: { collection: 'blog', view: 'head', limit: 20, locale: 'en' },
    after: HEAD_AFTER,
    access:
      'SEARCH entries USING INDEX entries_head_locale (site_id=? AND collection=? AND locale=? AND (updated_at,id)<(?,?))',
  },
  {
    name: 'the head view of a locale, of one status',
    query: { collection: 'blog', view: 'head', limit: 20, locale: 'en', status: 'draft' },
    access:
      'SEARCH entries USING INDEX entries_head_locale (site_id=? AND collection=? AND locale=?)',
  },
  {
    name: 'the head view of a locale, of one tag',
    query: { collection: 'blog', view: 'head', limit: 20, locale: 'en', tag: 'edge' },
    access:
      'SEARCH entries USING INDEX entries_head_locale (site_id=? AND collection=? AND locale=?)',
  },
  {
    name: 'the head view of a collection changed since a time',
    query: { collection: 'blog', view: 'head', limit: 20, changedSince: CHANGED_SINCE },
    access: 'SEARCH entries USING INDEX entries_head (site_id=? AND collection=? AND updated_at>?)',
  },
  {
    name: 'the head view of a locale changed since a time, after a cursor',
    query: {
      collection: 'blog',
      view: 'head',
      limit: 20,
      locale: 'en',
      changedSince: CHANGED_SINCE,
    },
    after: HEAD_AFTER,
    access:
      'SEARCH entries USING INDEX entries_head_locale (site_id=? AND collection=? AND locale=? AND updated_at>? AND (updated_at,id)<(?,?))',
  },
  {
    name: 'the published view of a locale changed since a time',
    query: {
      collection: 'blog',
      view: 'published',
      limit: 20,
      locale: 'en',
      changedSince: CHANGED_SINCE,
    },
    access:
      'SEARCH entries USING INDEX entries_published (site_id=? AND collection=? AND locale=?)',
  },
  {
    name: 'the published view of a locale',
    query: { collection: 'blog', view: 'published', limit: 20, locale: 'en' },
    access:
      'SEARCH entries USING INDEX entries_published (site_id=? AND collection=? AND locale=?)',
  },
  {
    name: 'the published view of a locale after a cursor',
    query: { collection: 'blog', view: 'published', limit: 20, locale: 'en' },
    after: PUBLISHED_AFTER,
    access:
      'SEARCH entries USING INDEX entries_published (site_id=? AND collection=? AND locale=? AND (published_sort_key,id)<(?,?))',
  },
  {
    name: 'the published view of a locale, of one tag',
    query: { collection: 'blog', view: 'published', limit: 20, locale: 'en', tag: 'edge' },
    access:
      'SEARCH entries USING INDEX entries_published (site_id=? AND collection=? AND locale=?)',
  },
]

const TRANSLATIONS_ACCESS = {
  head: 'SEARCH entries USING INDEX entries_translation (site_id=? AND collection=? AND translation_group=?)',
  published:
    'SEARCH entries USING INDEX entries_published_translation (site_id=? AND collection=? AND published_translation_group=?)',
}

async function plan(statement: string, params: readonly unknown[]): Promise<string[]> {
  const { results } = await content
    .prepare(`EXPLAIN QUERY PLAN ${statement}`)
    .bind(...params)
    .all<{ detail: string }>()
  return results.map((row) => row.detail)
}

const readsEntries = (line: string) => /^(SEARCH|SCAN) entries\b/.test(line)

const boundValues = (params: readonly unknown[]): (readonly unknown[])[] => [
  params,
  params.map((value) => (typeof value === 'string' ? '~' : value)),
]

let site = ''

beforeAll(async () => {
  site = siteKey('plans')
  await seedOwner(content, site)
  await seedCollections(site)
})

function describePlans(when: string) {
  describe(`the plan of a listing ${when}`, () => {
    it.each(SHAPES)('reads $name from its index, in order, with no sort', async (shape) => {
      const after = shape.after ?? null
      const { sql, params } = listEntriesQuery(connect(content), site, shape.query, after).toSQL()

      for (const values of boundValues(params)) {
        const lines = await plan(sql, values)

        expect(lines.filter(readsEntries)).toEqual([shape.access])
        expect(lines).not.toContain('USE TEMP B-TREE FOR ORDER BY')
      }
    })

    it.each(['head', 'published'] as const)(
      'reads the translations of a group in the %s view from the key of the group, in order of locale, with no sort',
      async (view) => {
        const { sql, params } = listTranslationsQuery(
          connect(content),
          site,
          'blog',
          'group-5',
          view,
        ).toSQL()

        for (const values of boundValues(params)) {
          const lines = await plan(sql, values)

          expect(lines.filter(readsEntries)).toEqual([TRANSLATIONS_ACCESS[view]])
          expect(lines).not.toContain('USE TEMP B-TREE FOR ORDER BY')
        }
      },
    )
  })
}

describe('the entries these plans are read on', () => {
  it('are 1,080, in three collections of three locales', async () => {
    const count = await content
      .prepare('SELECT count(*) AS n FROM entries WHERE site_id = ?')
      .bind(site)
      .first<number>('n')

    expect(count).toBe(ENTRIES)
  })
})

describe('listEntries and listTranslations', () => {
  it.each(SHAPES)('send the statement whose plan is read for $name', async (shape) => {
    const after = shape.after ?? null
    const { sql } = listEntriesQuery(connect(content), site, shape.query, after).toSQL()
    const { db, prepared } = recordStatements(content)

    await sqlStore(db).listEntries(site, {
      ...shape.query,
      ...(after === null
        ? {}
        : { cursor: encodeCursor(shape.query.view, after, '', shape.query.collection) }),
    })

    expect(prepared).toEqual([sql])
  })

  it.each([
    ['head', 2],
    ['published', 1],
  ] as const)(
    'send the statement whose plan is read for the translations of a group in the %s view',
    async (view, statements) => {
      const { sql } = listTranslationsQuery(connect(content), site, 'blog', 'group-5', view).toSQL()
      const { db, prepared } = recordStatements(content)

      await sqlStore(db).listTranslations(site, 'blog', 'group-5', view)

      expect(prepared).toHaveLength(statements)
      expect(prepared.slice(0, 1)).toEqual([sql])
    },
  )
})

describePlans('before ANALYZE')

describe('ANALYZE', () => {
  beforeAll(async () => {
    await content.prepare('ANALYZE').run()
  })

  it('gives the planner the statistics of the three indexes of the listings', async () => {
    const { results } = await content
      .prepare("SELECT idx FROM sqlite_stat1 WHERE tbl = 'entries' ORDER BY idx")
      .all<{ idx: string }>()

    expect(results.map((row) => row.idx)).toEqual(
      expect.arrayContaining(['entries_head', 'entries_head_locale', 'entries_published']),
    )
  })

  describePlans('after ANALYZE')
})

describe('the redirects a site lists', () => {
  const query = { limit: 40, cursor: null }
  const planOf = (statement: { toSQL(): { sql: string; params: unknown[] } }) => {
    const { sql, params } = statement.toSQL()
    return plan(sql, params)
  }

  beforeAll(async () => {
    await content
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
        INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id,
          created_at, updated_at)
        SELECT printf('rdr_%02d', i), ?1, 'blog', 'en', 'slug-' || i, 'slug-' || i,
          'blog_en_100_' || ?1, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'
        FROM n`,
      )
      .bind(site)
      .run()
  })

  it.each(['published', 'head'] as const)(
    'are read without the items of any ChangeSet in the %s view',
    async (view) => {
      const read = await planOf(redirectsQuery(connect(content), site, { ...query, view }))
      expect(read.filter((detail) => detail.includes('redirects'))).toHaveLength(1)
      expect(read.filter((detail) => detail.includes('changeset_items'))).toEqual([])
    },
  )

  it('say whether a published entry has their path, which a statement reads for 28 of them from its index', async () => {
    const { db, prepared } = recordStatements(content)
    const rows = await sqlStore(db).listRedirects(site, { ...query, view: 'published' })
    const read = await planOf(servedPathsQuery(connect(content), site, 'published', rows.slice(2)))

    expect(rows.map((row) => [row.from, row.served]).slice(0, 4)).toEqual([
      ['slug-30', true],
      ['slug-29', false],
      ['slug-28', true],
      ['slug-27', false],
    ])
    expect([rows.length, prepared.length]).toEqual([30, 3])
    expect(read.filter(readsEntries)).toEqual([
      'SEARCH entries USING INDEX entries_slug_path (site_id=? AND collection=? AND locale=? AND slug_path=?)',
    ])
    expect(read.filter((detail) => detail.includes('changeset_items'))).toEqual([])
  })

  it('are read in one statement in the head view, which shows them all', async () => {
    const { db, prepared } = recordStatements(content)
    const rows = await sqlStore(db).listRedirects(site, { ...query, view: 'head' })

    expect([rows.length, prepared.length]).toEqual([30, 1])
  })
})

it('seeks past the link cursor without sorting the whole collection', async () => {
  const { db, prepared } = recordStatements(content)
  await sqlStore(db).unlinked(site, ['blog'], 'routes', 20, 'blog_en_6_x')
  const lines = await plan(prepared[0] ?? '', [
    site,
    '["blog"]',
    'routes',
    20,
    'pipeline',
    'blog_en_6_x',
  ])
  expect(lines).toContainEqual(expect.stringMatching(/^SEARCH e USING INDEX .* \(id>\?\)/))
  expect(lines).not.toContainEqual(expect.stringContaining('ORDER BY'))
})

it('builds a list of destination paths once when promoting a version', async () => {
  const { db, prepared } = recordStatements(content)
  await sqlStore(db).redirectPlan(site, {
    changeset: 'pending',
    promotions: [{ from: 'docs', to: 'blog' }],
    deletions: [],
    kept: [],
    dropped: [],
  })
  const statement = prepared.find((query) => query.includes('from entries s')) ?? ''
  const lines = await plan(
    statement,
    Array.from(statement.matchAll(/\?/g), () => site),
  )
  expect(lines).toContainEqual(expect.stringMatching(/^LIST SUBQUERY /))
})

it('finds the page that answers each page of a deleted version by the index of its path, in a ChangeSet too', async () => {
  const { db, prepared } = recordStatements(content)
  await sqlStore(db).redirectPlan(site, {
    changeset: 'pending',
    promotions: [],
    deletions: [{ from: 'docs', to: { collection: 'blog' } }],
    kept: [],
    dropped: [],
  })
  const statement = prepared.find((query) => query.includes('from entries as o')) ?? ''
  const lines = await plan(
    statement,
    Array.from(statement.matchAll(/\?/g), () => site),
  )
  expect(lines.filter((line) => line.startsWith('SEARCH n '))).toEqual([
    'SEARCH n USING INDEX entries_page_key (site_id=? AND page_key=? AND locale=? AND collection=?)',
    'SEARCH n USING INDEX entries_slug_path (site_id=? AND collection=? AND locale=? AND slug_path=?)',
  ])
})

it('finds the places of an id from the index of each, scanning only the id and its entry', async () => {
  const { db, prepared } = recordStatements(content)
  await sqlStore(db).placesOf(site, 'blog_en_5_x')
  const statement = prepared[0] ?? ''
  const lines = await plan(
    statement,
    Array.from(statement.matchAll(/\?/g), () => site),
  )
  const entry = 'SEARCH e USING INDEX entries_id_site (id=? AND site_id=?)'
  const open = 'SEARCH c USING COVERING INDEX changesets_list (site_id=? AND status=?)'
  const item =
    'SEARCH i USING INDEX changeset_items_entry (site_id=? AND changeset_id=? AND entry_id=?)'
  expect(lines.filter((line) => /^(SEARCH|SCAN) /.test(line))).toEqual([
    'SCAN CONSTANT ROW',
    'SEARCH revisions USING INDEX revisions_id_site (id=? AND site_id=?)',
    'SCAN ids',
    entry,
    'SCAN ids',
    entry,
    open,
    item,
    'SCAN ids',
    entry,
    open,
    item,
  ])
})
