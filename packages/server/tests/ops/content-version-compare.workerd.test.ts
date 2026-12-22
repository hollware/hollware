import { HollwareError, OPERATIONS, siteDefinitionData } from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Principal } from '../../src/auth/types.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { invoke } from '../../src/ops/invoke.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { siteDb } from '../../src/site/content.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { jobStep } from '../../src/site/jobs.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql, storeOf } from '../support/store.ts'
import { agent, warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const NOW = new Date('2026-12-14T12:00:00.000Z')

const CREATE = OPERATIONS.find((operation) => operation.name === 'create_content_version')

const DEFINITION = siteDefinitionData.parse({
  url: 'https://docs.example',
  locales: ['en', 'es'],
  defaultLocale: 'en',
  collections: {
    docs: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/docs/:slug/', es: '/es/docs/:slug/' },
    },
    pages: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/pages/:slug/', es: '/es/pages/:slug/' },
    },
  },
})

const page = (title: string, sections: readonly string[]) =>
  `---\ntitle: ${title}\n---\n\nThe page ${title}.\n${sections
    .map((name) => `\n## ${name}\n\nAbout ${name.toLowerCase()}.\n`)
    .join('')}`

const BODY = ['Setup', 'Usage', 'Limits', 'Notes']

const codeOf = (error: unknown) => (error instanceof HollwareError ? error.code : error)

async function setUp() {
  const key = `compare-${crypto.randomUUID().slice(0, 8)}`
  const seeded = await seedSite(env.DB, key)
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(DEFINITION), key)
    .run()
  const registry = createSiteRegistry({ now: () => NOW, log: () => undefined })
  await registry.refresh(env.DB)
  const store = storeOf(env.DB, { now: () => NOW })
  const token: Principal = {
    kind: 'token',
    userId: seeded.userId,
    tokenId: seeded.tokenId,
    site: key,
    scopes: ['schema:admin', 'content:read', 'content:write', 'content:publish'],
  }
  const context = (receipts = false): OperationContext => {
    const site = registry.sites.get(key)
    if (site === undefined) throw new Error(`no site ${key}`)
    return {
      site,
      principal: token,
      view: 'head',
      store,
      clock: { now: () => NOW },
      client: { name: 'test-agent' },
      requestId: 'req',
      receipts,
      structure: {
        store: createStructureStore(
          env.DB,
          () => NOW,
          (site) => siteDb(env, site),
        ),
        changed: () => registry.refresh(env.DB, { force: true }),
      },
    }
  }
  const sql = siteSql(key)
  const rows = async (query: string, ...params: unknown[]) =>
    (
      await sql
        .prepare(query)
        .bind(...params)
        .all()
    ).results
  const writer = () => agent(context())
  const publish = async (collection: string, locale: string, slug: string, markdown: string) => {
    const created = await writer().createDraft({ collection, locale, slug, markdown })
    const published = await writer().publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    return created.entry?.id ?? ''
  }
  const entryOf = async (collection: string, locale: string, slug: string) => {
    const [row] = await rows(
      'SELECT id, version FROM entries WHERE site_id = ?1 AND collection = ?2 AND locale = ?3 AND slug = ?4',
      key,
      collection,
      locale,
      slug,
    )
    return { id: String(row?.['id']), version: Number(row?.['version']) }
  }
  const rewrite = async (slug: string, markdown: string, live: boolean) => {
    const entry = await entryOf('docs@2', 'en', slug)
    const saved = await writer().updateDraft({ ...entry, markdown })
    if (saved.outcome !== 'saved') throw new Error(JSON.stringify(saved))
    if (!live) return
    const published = await writer().publish({
      id: entry.id,
      version: saved.entry?.version ?? 0,
    })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
  }
  await handlers.enable_content_versions(
    { collection: 'docs', key: '1.x', urlStrategy: 'clean' },
    context(),
  )
  const ids = {
    guide: await publish('docs', 'en', 'guide', page('Guide', BODY)),
    same: await publish('docs', 'en', 'same', page('Same', BODY)),
    swap: await publish('docs', 'en', 'swap', page('Swap', BODY)),
    typo: await publish('docs', 'en', 'typo', page('Typo', BODY)),
    retitled: await publish('docs', 'en', 'retitled', page('Retitled', BODY)),
    mismo: await publish('docs', 'es', 'mismo', page('Mismo', BODY)),
    draft: (
      await writer().createDraft({
        collection: 'docs',
        locale: 'en',
        slug: 'draft',
        markdown: page('Draft', BODY),
      })
    ).entry?.id,
  }
  if (CREATE === undefined) throw new Error('no create_content_version')
  await invoke(
    handlers,
    CREATE,
    CREATE.input.parse({ collection: 'docs', key: '2.x', mode: 'published' }),
    context(true),
  )
  const stub = env.SITES.get(env.SITES.idFromName(key))
  while (
    (await runInDurableObject(stub, (_: SiteStore, state) =>
      jobStep(state.storage, env.DB, NOW),
    )) !== null
  );
  await registry.refresh(env.DB, { force: true })
  await rewrite('guide', page('Guide 2', ['Setup', 'Usage', 'Upgrade', 'Limits', 'Notes']), true)
  await rewrite('swap', page('Swap', ['Usage', 'Setup', 'Limits', 'Notes']), true)
  await rewrite('typo', page('Typo', BODY).replace('About usage.', 'About its usage.'), true)
  await rewrite(
    'retitled',
    page('Retitled', BODY).replace('title: Retitled', 'title: Renamed'),
    true,
  )
  await rewrite('same', page('Same', ['Setup', 'Limits', 'Notes']), false)
  const added = await publish('docs@2', 'en', 'added', page('Added', BODY))
  const removed = await publish('docs', 'en', 'removed', page('Removed', BODY))
  const sections = async (collection: string, slug: string) =>
    Object.fromEntries(
      (
        await rows(
          `SELECT s.heading, s.section_id FROM revision_sections s
            JOIN entries e ON e.site_id = s.site_id AND e.head_rev = s.revision_id
            WHERE e.site_id = ?1 AND e.collection = ?2 AND e.slug = ?3`,
          key,
          collection,
          slug,
        )
      ).map((row) => [String(row['heading']), String(row['section_id'])]),
    )
  const copies = Object.fromEntries(
    (
      await rows(
        "SELECT slug, id FROM entries WHERE site_id = ?1 AND collection = 'docs@2' ORDER BY slug",
        key,
      )
    ).map((row) => [String(row['slug']), String(row['id'])]),
  )
  return { key, context, writer, rows, ids, added, removed, copies, sections }
}

type World = Awaited<ReturnType<typeof setUp>>

let shared: Promise<World> | undefined
const world = () => (shared ??= setUp())

const compare = async (input: Parameters<ReturnType<typeof agent>['compareContentVersions']>[0]) =>
  (await world()).writer().compareContentVersions(input)

describe('compare_content_versions', () => {
  it('lists the pages of one version only, the changed ones with their sections and fields, and the identical ones', async () => {
    const { ids, copies, added, removed, sections } = await world()
    const guide = await sections('docs@2', 'guide')
    const swap = await sections('docs@2', 'swap')
    const typo = await sections('docs@2', 'typo')

    const answer = await compare({ collection: 'docs', from: '1.x', to: '2.x', locale: 'en' })

    expect(answer).toEqual({
      outcome: 'ok',
      onlyIn: {
        from: [
          {
            pageKey: removed,
            locale: 'en',
            id: removed,
            slug: 'removed',
            path: '/docs/removed/',
          },
        ],
        to: [
          {
            pageKey: added,
            locale: 'en',
            id: added,
            slug: 'added',
            path: '/docs/2.x/added/',
          },
        ],
      },
      changed: [
        {
          pageKey: ids.guide,
          locale: 'en',
          from: { id: ids.guide, slug: 'guide', path: '/docs/guide/' },
          to: { id: copies['guide'], slug: 'guide', path: '/docs/2.x/guide/' },
          sections: [
            { id: guide['null'], heading: null, change: 'changed' },
            { id: guide['Upgrade'], heading: 'Upgrade', change: 'added' },
          ],
          fields: ['title'],
        },
        {
          pageKey: ids.swap,
          locale: 'en',
          from: { id: ids.swap, slug: 'swap', path: '/docs/swap/' },
          to: { id: copies['swap'], slug: 'swap', path: '/docs/2.x/swap/' },
          sections: [
            { id: swap['Usage'], heading: 'Usage', change: 'moved' },
            { id: swap['Setup'], heading: 'Setup', change: 'moved' },
          ],
          fields: [],
        },
        {
          pageKey: ids.typo,
          locale: 'en',
          from: { id: ids.typo, slug: 'typo', path: '/docs/typo/' },
          to: { id: copies['typo'], slug: 'typo', path: '/docs/2.x/typo/' },
          sections: [{ id: typo['Usage'], heading: 'Usage', change: 'changed' }],
          fields: [],
        },
        {
          pageKey: ids.retitled,
          locale: 'en',
          from: { id: ids.retitled, slug: 'retitled', path: '/docs/retitled/' },
          to: { id: copies['retitled'], slug: 'retitled', path: '/docs/2.x/retitled/' },
          sections: [],
          fields: ['title'],
        },
      ].sort((a, b) => (a.pageKey < b.pageKey ? -1 : 1)),
      identical: [
        {
          pageKey: ids.same,
          locale: 'en',
          from: { id: ids.same, slug: 'same', path: '/docs/same/' },
          to: { id: copies['same'], slug: 'same', path: '/docs/2.x/same/' },
        },
      ],
      nextCursor: null,
    })
  })

  it('compares the latest revision of each entry with view head, drafts included', async () => {
    const { ids, copies, sections } = await world()
    const same = await sections('docs', 'same')

    const answer = await compare({
      collection: 'docs',
      from: 'stable',
      to: '2.x',
      view: 'head',
      only: 'changed',
      locale: 'en',
    })

    expect(answer.changed.find((one) => one.pageKey === ids.same)).toEqual({
      pageKey: ids.same,
      locale: 'en',
      from: { id: ids.same, slug: 'same', path: '/docs/same/' },
      to: { id: copies['same'], slug: 'same', path: '/docs/2.x/same/' },
      sections: [{ id: same['Usage'], heading: 'Usage', change: 'removed' }],
      fields: [],
    })
    expect(answer.onlyIn).toEqual({ from: [], to: [] })
    expect(answer.identical).toEqual([])
  })

  it('leaves out the pages of other locales when one is named', async () => {
    const { ids, copies } = await world()

    const answer = await compare({ collection: 'docs', from: '1.x', to: '2.x', locale: 'es' })

    expect(answer).toEqual({
      outcome: 'ok',
      onlyIn: { from: [], to: [] },
      changed: [],
      identical: [
        {
          pageKey: ids.mismo,
          locale: 'es',
          from: { id: ids.mismo, slug: 'mismo', path: '/es/docs/mismo/' },
          to: { id: copies['mismo'], slug: 'mismo', path: '/es/docs/2.x/mismo/' },
        },
      ],
      nextCursor: null,
    })
  })

  it('pages by pageKey, each page after the last, and refuses the cursor of another pair', async () => {
    const whole = await compare({ collection: 'docs', from: '1.x', to: '2.x' })
    const keys = (answer: typeof whole) =>
      [...answer.onlyIn.from, ...answer.onlyIn.to, ...answer.changed, ...answer.identical]
        .map((one) => `${one.pageKey}:${one.locale}`)
        .sort()

    const first = await compare({ collection: 'docs', from: '1.x', to: '2.x', limit: 4 })
    const second = await compare({
      collection: 'docs',
      from: '1.x',
      to: '2.x',
      limit: 4,
      cursor: first.nextCursor ?? '',
    })
    const other = await compare({
      collection: 'docs',
      from: '2.x',
      to: '1.x',
      limit: 4,
      cursor: first.nextCursor ?? '',
    }).catch(codeOf)

    expect(keys(whole)).toHaveLength(8)
    expect([...keys(first), ...keys(second)]).toEqual(keys(whole))
    expect(keys(first)).toEqual(keys(whole).slice(0, 4))
    expect(second.nextCursor).toBeNull()
    expect(other).toBe('invalid_input')
  })

  it('answers only the list asked for', async () => {
    const { ids, copies } = await world()

    const answer = await compare({ collection: 'docs', from: '1.x', to: '2.x', only: 'identical' })

    expect(answer.identical.map((one) => one.to.id)).toEqual(
      [
        { key: ids.same, id: copies['same'] },
        { key: ids.mismo, id: copies['mismo'] },
      ]
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .map((one) => one.id),
    )
    expect([answer.onlyIn, answer.changed]).toEqual([{ from: [], to: [] }, []])
  })

  it('refuses a version the collection does not have, a collection without versions and one the site lacks', async () => {
    const answers = await Promise.all([
      compare({ collection: 'docs', from: '1.x', to: '9.x' }).catch(codeOf),
      compare({ collection: 'pages', from: '1.x', to: '2.x' }).catch(codeOf),
      compare({ collection: 'notes', from: '1.x', to: '2.x' }).catch(codeOf),
    ])

    expect(answers).toEqual([
      'unknown_content_version',
      'unknown_content_version',
      'unknown_collection',
    ])
  })

  it('takes a page the cron has not sectioned yet as identical by its Markdown only', async () => {
    const { key, rows, ids, copies } = await world()
    const unsectioned = (entry: string | undefined) =>
      rows(
        `UPDATE revisions SET schema_version = NULL, field_hashes = NULL
          WHERE site_id = ?1 AND id = (SELECT published_rev FROM entries WHERE site_id = ?1 AND id = ?2)`,
        key,
        entry,
      )
    await unsectioned(copies['same'])
    await unsectioned(ids.retitled)
    await unsectioned(copies['retitled'])

    const answers = await Promise.all(
      (['identical', 'changed'] as const).map((only) =>
        compare({ collection: 'docs', from: '1.x', to: '2.x', locale: 'en', only }),
      ),
    )

    expect(answers[0]?.identical.map((one) => [one.pageKey, one.to.id])).toEqual([
      [ids.same, copies['same']],
    ])
    expect(answers[1]?.changed.find((one) => one.pageKey === ids.retitled)).toEqual({
      pageKey: ids.retitled,
      locale: 'en',
      from: { id: ids.retitled, slug: 'retitled', path: '/docs/retitled/' },
      to: { id: copies['retitled'], slug: 'retitled', path: '/docs/2.x/retitled/' },
      sections: [],
      fields: [],
    })
  })
})
