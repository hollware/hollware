import { assetIdsIn, processMarkdown } from '@hollware/core'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vite-plus/test'

import { CONTENT_FIXTURES } from '../../../tests/fixtures/content.ts'
import { SITE_MIGRATIONS } from '../src/site/migrations.ts'
import { migratedSite } from './support/site-schema.ts'

const AT = '2026-12-15T00:00:00.000Z'
const ONE = 'ast_0123456789abcdef0123456789'
const TWO = 'ast_aaaaaaaaaaaaaaaaaaaaaaaaaa'
const THREE = 'ast_ffffffffffffffffffffffffff'

const OPTIONS = { components: ['callout'], maxMarkdownBytes: 200_000, routes: {} }

function siteWithEntry(db: DatabaseSync): void {
  db.exec(`INSERT INTO sites (id, created_at, updated_at) VALUES ('s', '${AT}', '${AT}')`)
  db.exec(
    `INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev,
      created_at, updated_at) VALUES ('ent_a', 's', 'blog', 'en', 'a', 'draft', 1, 'rev_0', '${AT}', '${AT}')`,
  )
}

function insertRevision(
  db: DatabaseSync,
  id: string,
  frontmatter: unknown,
  document: unknown,
  entry = 'ent_a',
): void {
  db.prepare(
    `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version,
      pipeline_version, word_count, verdict, actor_kind, actor_user_id, created_at, updated_at)
      VALUES (?1, 's', ?2, '', ?3, ?4, '1', '1', 0, '{}', 'user', 'usr_a', ?5, ?5)`,
  ).run(id, entry, JSON.stringify(frontmatter), JSON.stringify(document), AT)
}

const idsInSql = (db: DatabaseSync, revision: string) =>
  db
    .prepare(
      'SELECT DISTINCT asset_id FROM revision_assets WHERE revision_id = ?1 ORDER BY asset_id',
    )
    .all(revision)
    .map((row) => String(row['asset_id']))

const idsInJs = (frontmatter: unknown, nodes: unknown) =>
  [...new Set([...assetIdsIn(frontmatter), ...assetIdsIn(nodes)])].sort()

const MARKDOWN = [
  `---\ntitle: Assets\ncover: asset:${ONE}\n---\n\nText ![A cat](asset:${TWO}) and [the PDF](asset:${THREE}).\n`,
  `---\ntitle: Spaces\ncover: "  asset:${ONE}\\n"\ngallery:\n  - src: "\\tasset:${TWO}"\n  - asset:${THREE}\n---\n\n![]( asset:${TWO} )\n`,
  `---\ntitle: Nested\nhero:\n  image:\n    src: asset:${ONE}\n  links: [asset:${TWO}, "asset:${THREE} x"]\n---\n\n::callout{src="asset:${THREE}"}\nasset:${ONE}\n::\n`,
]

const DOCUMENTS: readonly { readonly frontmatter: unknown; readonly nodes: unknown }[] = [
  {
    frontmatter: {
      a: `\u00a0asset:${ONE}\u2003`,
      b: `\ufeffasset:${TWO}\u3000`,
      c: [`\u2028asset:${THREE}\u2029`],
    },
    nodes: [`asset:${ONE}`, ['p', {}, `\u202fasset:${TWO}\u205f`]],
  },
  {
    frontmatter: {
      upper: `asset:${ONE.toUpperCase()}`,
      short: `asset:${ONE.slice(0, -1)}`,
      long: `asset:${ONE}0`,
      scheme: `Asset:${ONE}`,
      zero: `asset:${ONE}\u200b`,
      [`asset:${TWO}`]: 'a key is no reference',
      number: 12,
    },
    nodes: [
      ['p', {}, `see asset:${ONE}`],
      ['img', { src: `x asset:${TWO}` }],
    ],
  },
  {
    frontmatter: {
      gz: 'asset:ast_0123456789abcdef012345678g',
      gy: 'asset:ast_0123456789abcdef01234567g9',
      gx: 'asset:ast_g123456789abcdef0123456789',
      gw: 'asset:ast_0123456789abcdefg123456789',
      gv: 'asset:ast_01234567z9abcdef0123456789',
    },
    nodes: [],
  },
]

describe('the asset references of a revision, in SQL and in JavaScript', () => {
  it('finds the same ids as assetIdsIn in every fixture of the repository and in each edge of the grammar', async () => {
    const db = migratedSite()
    siteWithEntry(db)
    const compared: { readonly sql: string[]; readonly js: string[] }[] = []
    const processed = await Promise.all(
      [...CONTENT_FIXTURES.map((fixture) => fixture.markdown), ...MARKDOWN].map((markdown) =>
        processMarkdown(markdown, OPTIONS),
      ),
    )
    const revisions = [
      ...processed.flatMap((result) =>
        result.ok
          ? [{ frontmatter: result.value.frontmatter, document: result.value.document }]
          : [],
      ),
      ...DOCUMENTS.map(({ frontmatter, nodes }) => ({
        frontmatter,
        document: { frontmatter, meta: {}, nodes },
      })),
    ]
    revisions.forEach(({ frontmatter, document }, at) => {
      const id = `rev_${String(at)}`
      insertRevision(db, id, frontmatter, document)
      compared.push({
        sql: idsInSql(db, id),
        js: idsInJs(frontmatter, Reflect.get(Object(document), 'nodes')),
      })
    })

    expect(compared.map((pair) => pair.sql)).toEqual(compared.map((pair) => pair.js))
    expect(compared.slice(-6).map((pair) => pair.sql)).toEqual([
      [ONE, TWO, THREE],
      [ONE, TWO, THREE],
      [ONE, TWO, THREE],
      [ONE, TWO, THREE],
      [],
      [],
    ])
  })

  it('records where each use is, its kind and its own alt', () => {
    const db = migratedSite()
    siteWithEntry(db)

    insertRevision(
      db,
      'rev_uses',
      { title: 'T', gallery: [{ src: `asset:${ONE}` }] },
      {
        frontmatter: { cover: `asset:${THREE}` },
        meta: {},
        nodes: [
          ['p', {}, 'Intro'],
          [
            'p',
            {},
            ['img', { src: `asset:${ONE}`, alt: 'A cat' }],
            ['img', { src: `asset:${TWO}`, alt: ' ' }],
          ],
          ...Array.from({ length: 9 }, () => ['p', {}, 'More']),
          ['p', {}, ['a', { href: `asset:${THREE}` }, 'The PDF']],
          ['callout', { src: `asset:${TWO}` }, `asset:${ONE}`],
        ],
      },
    )

    expect(
      db
        .prepare(
          'SELECT asset_id, source, json_path, node, kind, alt FROM revision_assets ORDER BY source DESC, node, json_path',
        )
        .all(),
    ).toEqual([
      {
        asset_id: ONE,
        source: 'frontmatter',
        json_path: '$.gallery[0].src',
        node: null,
        kind: 'field',
        alt: null,
      },
      {
        asset_id: ONE,
        source: 'body',
        json_path: '$.nodes[1][2][1].src',
        node: 1,
        kind: 'image',
        alt: 'A cat',
      },
      {
        asset_id: TWO,
        source: 'body',
        json_path: '$.nodes[1][3][1].src',
        node: 1,
        kind: 'image',
        alt: null,
      },
      {
        asset_id: THREE,
        source: 'body',
        json_path: '$.nodes[11][2][1].href',
        node: 11,
        kind: 'link',
        alt: null,
      },
      {
        asset_id: TWO,
        source: 'body',
        json_path: '$.nodes[12][1].src',
        node: 12,
        kind: 'field',
        alt: null,
      },
      {
        asset_id: ONE,
        source: 'body',
        json_path: '$.nodes[12][2]',
        node: 12,
        kind: 'field',
        alt: null,
      },
    ])
  })

  it('takes the uses of a document and a frontmatter written again, and only those', () => {
    const db = migratedSite()
    siteWithEntry(db)
    insertRevision(
      db,
      'rev_again',
      { cover: `asset:${ONE}` },
      { nodes: [['img', { src: `asset:${TWO}` }]] },
    )

    db.prepare("UPDATE revisions SET document = ?1 WHERE id = 'rev_again'").run(
      JSON.stringify({ nodes: [['a', { href: `asset:${THREE}` }, 'PDF']] }),
    )

    expect(
      db.prepare('SELECT asset_id, kind FROM revision_assets ORDER BY asset_id').all(),
    ).toEqual([
      { asset_id: ONE, kind: 'field' },
      { asset_id: THREE, kind: 'link' },
    ])
  })
})

it('finds the uses of the head and published revisions and of the revisions of ChangeSet items, at version 25 of a site', () => {
  const db = migratedSite(24)
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec(`INSERT INTO sites (id, created_at, updated_at) VALUES ('s', '${AT}', '${AT}')`)
  db.exec(
    `INSERT INTO entries (id, site_id, collection, locale, slug, status, version, head_rev,
      published_rev, published_at, published_sort_key, created_at, updated_at)
      VALUES ('ent_a', 's', 'blog', 'en', 'a', 'published', 3, 'rev_head', 'rev_live', '${AT}', '${AT}', '${AT}', '${AT}')`,
  )
  for (const [id, asset] of [
    ['rev_old', ONE],
    ['rev_live', TWO],
    ['rev_head', THREE],
    ['rev_item', ONE],
  ] as const) {
    insertRevision(db, id, { cover: `asset:${asset}` }, { nodes: [] })
  }
  db.exec(
    `INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at)
      VALUES ('chs_a', 's', 'A', 'open', 'user', 'usr_a', '${AT}', '${AT}')`,
  )
  db.exec(
    `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, revision_id, version, created_at, updated_at)
      VALUES ('csi_a', 's', 'chs_a', 'ent_a', 'rev_item', 3, '${AT}', '${AT}')`,
  )

  for (const statement of SITE_MIGRATIONS[24] ?? []) db.exec(statement)

  expect(
    db
      .prepare(
        'SELECT revision_id, asset_id, json_path, created_at FROM revision_assets ORDER BY revision_id',
      )
      .all(),
  ).toEqual([
    { revision_id: 'rev_head', asset_id: THREE, json_path: '$.cover', created_at: AT },
    { revision_id: 'rev_item', asset_id: ONE, json_path: '$.cover', created_at: AT },
    { revision_id: 'rev_live', asset_id: TWO, json_path: '$.cover', created_at: AT },
  ])
  expect(db.prepare('SELECT id FROM revision_assets').get()).toEqual({
    id: expect.stringMatching(/^ras_[0-9A-F]{26}$/),
  })
})
