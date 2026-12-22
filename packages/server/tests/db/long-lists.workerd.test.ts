import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { alternatesOf, linkedPages } from '../../src/db/alternates.ts'
import { blockUses } from '../../src/db/block-reads.ts'
import { connect, type Db } from '../../src/db/d1.ts'
import { redirectPlan } from '../../src/db/definitions.ts'
import { unsentEvents } from '../../src/db/events.ts'
import { linksTo } from '../../src/db/links.ts'
import { menuTargets } from '../../src/db/menu-targets.ts'
import { People } from '../../src/db/people.ts'
import { findSummaries, searchEntries, summariesBySlug } from '../../src/db/reads.ts'
import {
  agentRunsOf,
  reviewCommentsOf,
  reviewItemsOf,
  revisionMarkdown,
} from '../../src/db/reviews.ts'
import { translationStates } from '../../src/db/translation-states.ts'
import { listsOf, oneOf } from '../../src/db/lists.ts'
import { entries } from '../../src/db/site-schema.ts'
import { enqueue, type EventMessage } from '../../src/events/run.ts'
import { d1Catalog } from '../../src/media/cloudflare.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { compareEditions } from '../../src/versions/compare.ts'
import { pagesOf } from '../../src/versions/port.ts'
import { createPost, newWorld, publishPost } from '../ops/world.ts'
import { seedSite, type SeededEntry } from '../support/sites.ts'
import { siteSql } from '../support/store.ts'
import { fixedClock, siteKey } from './support.ts'

const NOW = '2026-12-17T12:00:00.000Z'
const SOON = '2026-12-18T12:00:00.000Z'
const refs = (ids: readonly string[]) => ids.map((id) => ({ id, generation: 0 }))
const FILLERS = Array.from({ length: 1_000 }, (_, at) => `name-${at}`)

const last = (...names: readonly string[]) => [...FILLERS, ...names]

interface Seeded {
  readonly db: Db
  readonly site: string
  readonly live: SeededEntry
  readonly translation: SeededEntry
  readonly draft: SeededEntry
  readonly userId: string
}

async function seeded(): Promise<Seeded> {
  const site = siteKey('long')
  const { entries, userId } = await seedSite(env.DB, site)
  const [live, translation, draft] = entries
  if (live === undefined || translation === undefined || draft === undefined) {
    throw new Error('seedSite gives three entries')
  }
  const sql = siteSql(site)
  await sql.batch([
    sql
      .prepare(
        "INSERT INTO reviews (id, site_id, entry_id, revision_id, status, acknowledged, requested_by, created_at, updated_at) VALUES ('rvw', ?1, ?2, ?3, 'pending', '[]', ?4, ?5, ?5)",
      )
      .bind(site, draft.id, draft.revisionId, userId, NOW),
    sql
      .prepare(
        "INSERT INTO review_items (id, site_id, review_id, entry_id, revision_id, action, active, created_at, updated_at) VALUES ('rvi', ?1, 'rvw', ?2, ?3, 'publish', 1, ?4, ?4)",
      )
      .bind(site, draft.id, draft.revisionId, NOW),
    sql
      .prepare(
        "INSERT INTO review_comments (id, site_id, review_id, author_id, body, created_at, updated_at) VALUES ('rvc', ?1, 'rvw', ?2, 'Looks good', ?3, ?3)",
      )
      .bind(site, userId, NOW),
    sql
      .prepare(
        "INSERT INTO review_agent_runs (id, site_id, review_id, agent, status, created_at, updated_at) VALUES ('rar', ?1, 'rvw', 'reviewer', 'queued', ?2, ?2)",
      )
      .bind(site, NOW),
    sql
      .prepare(
        "INSERT INTO assets (id, site_id, sha256, format, bytes, original_format, original_bytes, alt, filename, created_by, created_at, updated_at) VALUES ('ast', ?1, ?2, 'image/webp', 1, 'image/png', 1, 'alt', 'a.png', ?3, ?4, ?4)",
      )
      .bind(site, 'a'.repeat(64), userId, NOW),
    sql
      .prepare(
        "INSERT INTO revision_blocks (id, site_id, revision_id, block_id, name, hash, line, path, position, created_at, updated_at) VALUES ('rbk', ?1, ?2, 'blk_0123456789abcdef', 'pricing', 'hash', 1, '[]', 0, ?3, ?3)",
      )
      .bind(site, live.revisionId, NOW),
    sql
      .prepare(
        "INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, source_locale, created_at, updated_at) SELECT 'rev_translated', site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, 'user', actor_user_id, 'en', created_at, updated_at FROM revisions WHERE id = ?1",
      )
      .bind(translation.revisionId),
  ])
  return { db: connect(sql), site, live, translation, draft, userId }
}

const READS: Record<string, (seed: Seeded) => Promise<readonly [unknown, unknown]>> = {
  alternatesOf: async ({ db, site, live }) => [
    await alternatesOf(db, site, {
      collections: last('blog'),
      locale: 'en',
      page: { slug: live.slug },
    }),
    [{ collection: 'blog', slugPath: live.slug }],
  ],
  linkedPages: async ({ db, site, live }) => [
    await linkedPages(db, site, {
      collection: 'blog',
      pages: last(live.slug).map((slugPath) => ({ slugPath, collection: 'blog', locale: 'en' })),
    }),
    [{ collection: 'blog', locale: 'en', slugPath: live.slug, to: live.slug }],
  ],
  blockUses: async ({ db, site, live }) => [
    (
      await blockUses(db, site, {
        names: last('pricing'),
        entries: last(live.id),
        limit: 5,
        changeset: 'chs',
      })
    ).map((use) => use.entryId),
    [live.id],
  ],
  menuTargets: async ({ db, site, live, translation }) => [
    (
      await menuTargets(
        db,
        site,
        {
          locale: 'es',
          links: last(live.id).map((entry) => ({ entry, collection: 'blog' })),
        },
        'published',
      )
    ).map((row) => [row.entry, row.target?.entry.id]),
    [[live.id, translation.id]],
  ],
  findSummaries: async ({ db, site, live }) => [
    (await findSummaries(db, site, last(live.id), 'published')).map((row) => row.entry.id),
    [live.id],
  ],
  summariesBySlug: async ({ db, site, draft }) => [
    (
      await summariesBySlug(
        db,
        site,
        { collection: 'blog', locale: 'en' },
        last(draft.slug),
        'head',
      )
    ).map((row) => row.entry.id),
    [draft.id],
  ],
  reviewItemsOf: async ({ db, site, draft }) => [
    (await reviewItemsOf(db, site, last('rvw'))).get('rvw')?.map((item) => item.entryId),
    [draft.id],
  ],
  reviewCommentsOf: async ({ db, site }) => [
    (await reviewCommentsOf(db, site, last('rvw'))).get('rvw')?.map((comment) => comment.body),
    ['Looks good'],
  ],
  agentRunsOf: async ({ db, site }) => [
    (await agentRunsOf(db, site, last('rvw'))).get('rvw'),
    [{ agent: 'reviewer', status: 'queued' }],
  ],
  revisionMarkdown: async ({ db, site, live }) => [
    [...(await revisionMarkdown(db, site, last(live.revisionId))).keys()],
    [live.revisionId],
  ],
  translationStates: async ({ db, site }) => [
    [...(await translationStates(db, site, last('rev_translated'), 'published')).keys()],
    ['rev_translated'],
  ],
  pagesOf: async ({ db, site, live }) => [
    [
      ...(await pagesOf(db, site, 'chs', {
        pageKey: live.id,
        locale: 'en',
        collections: last('blog'),
      })),
    ],
    [['blog', live.id]],
  ],
  'People.of': async ({ userId }) => [
    [...(await new People(connect(env.DB)).of(last(userId)))],
    [[userId, { name: 'Owner', kind: 'person' }]],
  ],
  'd1Catalog.byIds': async ({ site }) => [
    (await d1Catalog(siteSql(site)).byIds(site, last('ast'))).map((row) => row.id),
    ['ast'],
  ],
}

describe('lists longer than the parameters a statement takes', () => {
  it.each(Object.entries(READS))('%s finds the last of a thousand names', async (_, read) => {
    const [found, expected] = await read(await seeded())

    expect(found).toEqual(expected)
  })

  it('searchEntries looks in the last of a thousand collections and locales', async () => {
    const world = await newWorld(env.DB, 'long-search')
    const draft = await createPost(world, { slug: 'harbour', title: 'The harbour at night' })
    await createPost(world, { slug: 'puerto', locale: 'es', group: 'harbour' })
    const { id } = await publishPost(world, draft)
    const hits = await searchEntries(connect(world.db), world.tenant.key, {
      text: 'harbour',
      collections: last('blog'),
      locales: last('en'),
      limit: 5,
    })

    expect(hits.map((hit) => hit.entry.entry.id)).toContain(id)
  })

  it('menuTargets matches each link of a batch with more than a hundred pages that could be its own', async () => {
    const { db, site, live } = await seeded()
    await siteSql(site)
      .prepare(
        `WITH n AS (SELECT value AS at FROM json_each(?4))
         INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, translation_group, published_translation_group, status, version, head_rev, published_rev, published_at, published_sort_key, created_at, updated_at, page_key)
         SELECT 'ent_' || (at / 25) || '_' || (at % 25), ?1, 'c' || (at / 25), 'en', 'page-' || (at % 25), 'page-' || (at % 25), 'group-' || (at % 25), 'group-' || (at % 25), 'published', 1, ?2, ?2, ?3, ?3, ?3, ?3, 'key-' || (at % 25) FROM n`,
      )
      .bind(site, live.revisionId, NOW, JSON.stringify([...Array(125).keys()]))
      .run()
    const links = Array.from({ length: 25 }, (_, at) => ({
      entry: `ent_0_${at}`,
      collection: `c${at % 5}`,
    }))

    const found = await menuTargets(db, site, { locale: 'en', links }, 'published')

    expect(found.map((row) => [row.entry, row.target?.entry.id])).toEqual(
      links.map(({ entry }, at) => [entry, `ent_${at % 5}_${at}`]),
    )
  })

  it('d1Catalog.byIds reads every asset, ninety an answer', async () => {
    const { site, userId } = await seeded()
    const sql = siteSql(site)
    const ids = Array.from({ length: 200 }, (_, at) => `ast_${String(at).padStart(3, '0')}`)
    await sql.batch(
      ids.map((id) =>
        sql
          .prepare(
            "INSERT INTO assets (id, site_id, sha256, format, bytes, original_format, original_bytes, alt, filename, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, 'image/webp', 1, 'image/png', 1, 'alt', 'a.png', ?4, ?5, ?5)",
          )
          .bind(id, site, id.slice(4).padEnd(64, 'b'), userId, NOW),
      ),
    )
    const asked: number[] = []
    const recorded = {
      prepare: (query: string) =>
        new Proxy(sql.prepare(query), {
          get: (statement, name) =>
            name === 'bind'
              ? (...values: unknown[]) => {
                  asked.push(JSON.parse(String(values[1])).length)
                  return statement.bind(...values)
                }
              : Reflect.get(statement, name),
        }),
      batch: sql.batch.bind(sql),
    }

    const rows = await d1Catalog(recorded).byIds(site, ids)

    expect(rows.map((row) => row.id).sort()).toEqual(ids)
    expect(asked).toEqual([90, 90, 20])
  })

  it('compares the sections and fields of the last of a hundred pages that changed', async () => {
    const { db, site, live } = await seeded()
    const sql = siteSql(site)
    const pages = JSON.stringify(
      ['a', 'b'].flatMap((side) =>
        Array.from({ length: 100 }, (_, at) => ({ side, at: String(at).padStart(3, '0') })),
      ),
    )
    const each = 'json_each(?2) AS p WHERE r.site_id = ?1 AND r.id = ?3'
    const name = "(p.value ->> 'side') || '_' || (p.value ->> 'at')"
    await sql.batch([
      sql
        .prepare(
          `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, status, version, head_rev, created_at, updated_at, page_key)
           SELECT 'ent_' || ${name}, ?1, p.value ->> 'side', 'en', p.value ->> 'at', p.value ->> 'at', 'draft', 1, 'rev_' || ${name}, ?3, ?3, p.value ->> 'at' FROM json_each(?2) AS p`,
        )
        .bind(site, pages, NOW),
      sql
        .prepare(
          `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, schema_version, field_hashes, created_at, updated_at)
           SELECT 'rev_' || ${name}, site_id, 'ent_' || ${name}, 'text ' || ${name}, frontmatter, document, comark_version, pipeline_version, 0, verdict, 'user', actor_user_id, 1, json_object('title', ${name}), ?4, ?4 FROM revisions AS r, ${each}`,
        )
        .bind(site, pages, live.revisionId, NOW),
      sql
        .prepare(
          `INSERT INTO revision_sections (id, site_id, revision_id, position, section_id, heading, level, hash, md_start, md_end, node_start, node_end, created_at, updated_at)
           SELECT 'rsc_' || ${name}, ?1, 'rev_' || ${name}, 0, 'intro', NULL, 0, ${name}, 0, 0, 0, 0, ?3, ?3 FROM json_each(?2) AS p`,
        )
        .bind(site, pages, NOW),
    ])

    const { pages: compared } = await compareEditions(db, site, {
      from: 'a',
      to: 'b',
      view: 'head',
      locale: null,
      only: 'changed',
      limit: 100,
      cursor: null,
    })

    expect(
      compared.map(({ from, to }) =>
        [from, to].map((side) => [side?.sections.at(0)?.hash, side?.fields['title']]),
      ),
    ).toEqual(
      Array.from({ length: 100 }, (_, at) =>
        ['a', 'b'].map((side) => {
          const own = `${side}_${String(at).padStart(3, '0')}`
          return [own, own]
        }),
      ),
    )
  })

  it('fills a list to a million bytes, brackets and commas included', () => {
    const lists = (length: number) =>
      listsOf(Array.from({ length: 5 }, (_, at) => String(at).padEnd(length, 'x'))).map(
        (list) => list.length,
      )

    expect([lists(199_997), lists(199_996)]).toEqual([[800_001, 200_001], [999_996]])
  })

  it('takes a list larger than the 2 MiB that SQLite takes in one value', async () => {
    const { db, live, translation } = await seeded()
    const long = Array.from({ length: 70 }, (_, at) => `${at}${'ñ'.repeat(50_000)}`)

    const query = db
      .select({ id: entries.id })
      .from(entries)
      .where(oneOf(entries.id, [live.id, ...long, translation.id]))
    const rows = await query
    const sizes = query.toSQL().params.map((list) => new TextEncoder().encode(String(list)).length)

    expect(sizes.length).toBe(8)
    expect(sizes.filter((size) => size > 2_097_152)).toEqual([])
    expect(rows.map((row) => row.id).sort()).toEqual([live.id, translation.id].sort())
  })

  it('reads the links to the last of keys, of pages and of dropped redirects larger than the 2 MiB that SQLite takes in one value', async () => {
    const { live, draft, site } = await seeded()
    const sql = siteSql(site)
    await sql
      .prepare(
        "INSERT INTO published_links (id, site_id, entry_id, revision_id, routes, target, href, created_at, updated_at) VALUES ('pln_last', ?1, ?2, ?3, 'r', 'blog/en/last', '/blog/last/', ?4, ?4)",
      )
      .bind(site, live.id, live.revisionId, NOW)
      .run()
    await sql.batch([
      sql
        .prepare(
          "INSERT INTO published_links (id, site_id, entry_id, revision_id, routes, target, href, created_at, updated_at) VALUES ('pln_old', ?1, ?2, ?3, 'r', 'blog/en/old', '/blog/old/', ?4, ?4)",
        )
        .bind(site, live.id, live.revisionId, NOW),
      sql
        .prepare(
          "INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at) VALUES ('rdr_old', ?1, 'blog', 'en', 'old', 'old', ?2, ?3, ?3)",
        )
        .bind(site, live.id, NOW),
      sql
        .prepare(
          "INSERT INTO published_links (id, site_id, entry_id, revision_id, routes, target, href, created_at, updated_at) VALUES ('pln_gone', ?1, ?2, ?3, 'r', 'blog/en/gone', '/blog/gone/', ?4, ?4)",
        )
        .bind(site, live.id, live.revisionId, NOW),
      sql
        .prepare(
          "INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at) VALUES ('rdr_gone', ?1, 'blog', 'en', 'gone', 'gone', ?2, ?3, ?3)",
        )
        .bind(site, draft.id, NOW),
    ])
    const long = Array.from({ length: 70 }, (_, at) => `blog/en/${at}${'ñ'.repeat(50_000)}`)
    const bound: unknown[] = []
    const watched = {
      prepare: (query: string) =>
        new Proxy(sql.prepare(query), {
          get: (held, method) => {
            const value: unknown = Reflect.get(held, method)
            if (method !== 'bind') return typeof value === 'function' ? value.bind(held) : value
            return (...params: unknown[]) => {
              bound.push(...params)
              return held.bind(...params)
            }
          },
        }),
      batch: sql.batch.bind(sql),
    }

    const found = await linksTo(watched, site, {
      routes: 'r',
      keys: [...long, 'blog/en/last'],
      to: [...long, live.id],
      dropped: [...long, 'blog/en/slug:gone'],
      after: '',
      limit: 20,
    })

    expect(found).toEqual([
      {
        id: live.id,
        collection: 'blog',
        locale: live.locale,
        hrefs: ['/blog/last/', '/blog/old/', '/blog/gone/'],
      },
    ])
    expect(
      bound.filter((value) => new TextEncoder().encode(String(value)).length > 2_097_152),
    ).toEqual([])
  })

  it('plans the redirects of a promotion past the last of the kept and dropped redirects larger than the 2 MiB that SQLite takes in one value', async () => {
    const { live, translation, site } = await seeded()
    const sql = siteSql(site)
    const long = Array.from({ length: 70 }, (_, at) => `news/en/${at}${'ñ'.repeat(50_000)}`)
    const bound: unknown[] = []
    const watched = connect({
      prepare: (query: string) =>
        new Proxy(sql.prepare(query), {
          get: (held, method) => {
            const value: unknown = Reflect.get(held, method)
            if (method !== 'bind') return typeof value === 'function' ? value.bind(held) : value
            return (...params: unknown[]) => {
              bound.push(...params)
              return held.bind(...params)
            }
          },
        }),
      batch: sql.batch.bind(sql),
    })

    const planned = await redirectPlan(watched, site, {
      changeset: null,
      promotions: [{ from: 'blog', to: 'news' }],
      deletions: [],
      kept: [...long.map((path) => [path, live.id] as const), [`news/en/${live.slug}`, live.id]],
      dropped: [...long, `news/es/path:${translation.slug}`],
    })

    expect(planned?.redirects.map(({ locale, fromPath }) => `${locale}/${fromPath}`)).toEqual([
      `es/${translation.slug}`,
    ])
    expect(
      bound.filter((value) => new TextEncoder().encode(String(value)).length > 2_097_152),
    ).toEqual([])
  })

  it('marks every event it hands to the Queue, a hundred a batch', async () => {
    const site = siteKey('events')
    await seedSite(env.DB, site)
    const sql = siteSql(site)
    const ids = Array.from({ length: 250 }, (_, at) => `evt_${site}_${at}`)
    await sql.batch(
      ids.map((id) =>
        sql
          .prepare(
            "INSERT INTO outbox (id, site_id, kind, payload, created_at, updated_at) VALUES (?1, ?2, 'site.changed', '{}', ?3, ?3)",
          )
          .bind(id, site, NOW),
      ),
    )
    const batches: string[][] = []
    let away = true
    const queue = {
      sendBatch: async (messages: Iterable<{ readonly body: EventMessage }>) => {
        if (batches.length === 1 && away) throw new Error('the Queue is away')
        batches.push(Array.from(messages, ({ body }) => `${body.site} ${body.id}`))
      },
    }
    const db = connect(sql)
    const clock = fixedClock(SOON).clock

    await expect(enqueue({ queue, db, site, events: refs(ids), clock })).rejects.toThrow(
      'the Queue is away',
    )
    const unsent = (await unsentEvents(db, site, SOON, 1_000)).map(({ id }) => id)
    away = false
    const marked = await enqueue({ queue, db, site, events: refs(ids.slice(100)), clock })

    expect(marked).toBe(150)
    expect([...unsent].sort()).toEqual(ids.slice(100).sort())
    expect(batches).toEqual(
      [ids.slice(0, 100), ids.slice(100, 200), ids.slice(200)].map((some) =>
        some.map((id) => `${site} ${id}`),
      ),
    )
    expect(await unsentEvents(db, site, SOON, 1_000)).toEqual([])
  })

  it('serves a deployment of a hundred and one sites from a fresh isolate', async () => {
    const prefix = siteKey('many')
    const definition = JSON.stringify({
      locales: ['en'],
      defaultLocale: 'en',
      collections: { docs: { schema: { type: 'object' }, routes: { en: '/docs/:slug/' } } },
    })
    const keys = Array.from({ length: 101 }, (_, at) => `${prefix}-${at}`)
    await env.DB.batch(
      keys.map((key) =>
        env.DB.prepare(
          'INSERT INTO sites (id, definition, version, created_at, updated_at) VALUES (?1, ?2, 1, ?3, ?3)',
        ).bind(key, definition, NOW),
      ),
    )
    const registry = createSiteRegistry({ now: () => new Date(NOW), log: () => undefined })

    await registry.refresh(env.DB)

    expect(keys.filter((key) => !registry.sites.has(key))).toEqual([])
  })
})
