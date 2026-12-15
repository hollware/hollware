import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { reparseRevisions } from '../../src/derived/reparse.ts'
import { blogPost, warmUpComark } from '../ops/support.ts'
import { newWorld, revisionsOf, type World } from '../ops/world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const AT = '2026-12-15T12:00:00.000Z'
const COVER = 'ast_0123456789abcdef0123456789'
const PHOTO = 'ast_aaaaaaaaaaaaaaaaaaaaaaaaaa'
const PDF = 'ast_ffffffffffffffffffffffffff'

const usesOf = async (world: World, revision: string) =>
  (
    await world.db
      .prepare(
        `SELECT asset_id AS asset, source, json_path AS path, node, kind, alt FROM revision_assets
          WHERE site_id = ?1 AND revision_id = ?2 ORDER BY source DESC, node, json_path`,
      )
      .bind(world.tenant.key, revision)
      .all()
  ).results

describe('the assets each revision names', () => {
  it('records the uses of a draft as it is created and updated, and keeps those of the revision before', async () => {
    const world = await newWorld(env.DB, 'revision-assets')
    const created = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'with-assets',
      markdown: blogPost(
        { translationGroup: 'with-assets', cover: `asset:${COVER}` },
        `\n# With assets\n\n![A harbour](asset:${PHOTO})\n\nRead [the plan](asset:${PDF}).\n`,
      ),
    })
    const entry = created.entry?.id ?? ''
    await world.agent.updateDraft({
      id: entry,
      version: created.entry?.version ?? 0,
      markdown: blogPost(
        { translationGroup: 'with-assets' },
        `\n# With assets\n\n![](asset:${PHOTO})\n`,
      ),
    })

    const [first, second] = await revisionsOf(world.db, entry)

    expect(await usesOf(world, first?.id ?? '')).toEqual([
      {
        asset: COVER,
        source: 'frontmatter',
        path: '$.cover',
        node: null,
        kind: 'field',
        alt: null,
      },
      {
        asset: PHOTO,
        source: 'body',
        path: '$.nodes[1][2][1].src',
        node: 1,
        kind: 'image',
        alt: 'A harbour',
      },
      {
        asset: PDF,
        source: 'body',
        path: '$.nodes[2][3][1].href',
        node: 2,
        kind: 'link',
        alt: null,
      },
    ])
    expect(await usesOf(world, second?.id ?? '')).toEqual([
      {
        asset: PHOTO,
        source: 'body',
        path: '$.nodes[1][2][1].src',
        node: 1,
        kind: 'image',
        alt: null,
      },
    ])
  })

  it('records the uses again when the cron parses a revision again', async () => {
    const world = await newWorld(env.DB, 'revision-assets-reparse')
    const created = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'parsed-again',
      markdown: blogPost({ translationGroup: 'parsed-again' }, `\n![A map](asset:${PHOTO})\n`),
    })
    const [stored] = await revisionsOf(world.db, created.entry?.id ?? '')
    const revision = stored?.id ?? ''
    await world.db
      .prepare("UPDATE revisions SET pipeline_version = '1', document = '{}' WHERE id = ?1")
      .bind(revision)
      .run()
    const aged = await usesOf(world, revision)

    await reparseRevisions(world.db, world.tenant.site, AT, () => {})

    expect(aged).toEqual([])
    expect(await usesOf(world, revision)).toEqual([
      {
        asset: PHOTO,
        source: 'body',
        path: '$.nodes[0][2][1].src',
        node: 0,
        kind: 'image',
        alt: 'A map',
      },
    ])
  })
})
