import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { alternatesOf, linkedPages } from '../../src/db/alternates.ts'
import { blockUses } from '../../src/db/blocks.ts'
import { connect, type Db } from '../../src/db/d1.ts'
import { unsentEvents } from '../../src/db/events.ts'
import { menuTargets } from '../../src/db/menus.ts'
import { People } from '../../src/db/people.ts'
import { findSummaries, searchEntries, summariesBySlug } from '../../src/db/reads.ts'
import {
  agentRunsOf,
  reviewCommentsOf,
  reviewItemsOf,
  revisionMarkdown,
} from '../../src/db/reviews.ts'
import { translationStates } from '../../src/db/translations.ts'
import { enqueue } from '../../src/events/run.ts'
import { d1Catalog } from '../../src/media/cloudflare.ts'
import { createSiteRegistry } from '../../src/structure/registry.ts'
import { pagesOf } from '../../src/versions/port.ts'
import { seedSite } from '../support/sites.ts'
import { siteSql } from '../support/store.ts'
import { fixedClock, siteKey } from './support.ts'

const NOW = '2026-12-17T12:00:00.000Z'
const SOON = '2026-12-18T12:00:00.000Z'
const NAMES = Array.from({ length: 1_000 }, (_, at) => `name-${at}`)

const READS: Record<string, (db: Db, site: string) => Promise<unknown>> = {
  alternatesOf: (db, site) =>
    alternatesOf(db, site, { collections: NAMES, locale: 'en', page: { slug: 'intro' } }),
  linkedPages: (db, site) =>
    linkedPages(db, site, {
      collection: 'docs',
      pages: NAMES.map((slugPath) => ({ slugPath, collection: 'docs', locale: 'en' })),
    }),
  blockUses: (db, site) =>
    blockUses(db, site, { names: NAMES, entries: NAMES, limit: 5, changeset: 'chs' }),
  menuTargets: (db, site) =>
    menuTargets(
      db,
      site,
      {
        locale: 'en',
        links: NAMES.map((entry) => ({ entry, collection: entry })),
      },
      'published',
    ),
  findSummaries: (db, site) => findSummaries(db, site, NAMES, 'published'),
  searchEntries: (db, site) =>
    searchEntries(db, site, { text: 'intro', collections: NAMES, locales: NAMES, limit: 5 }),
  summariesBySlug: (db, site) =>
    summariesBySlug(db, site, { collection: 'docs', locale: 'en' }, NAMES, 'head'),
  reviewItemsOf: (db, site) => reviewItemsOf(db, site, NAMES),
  reviewCommentsOf: (db, site) => reviewCommentsOf(db, site, NAMES),
  agentRunsOf: (db, site) => agentRunsOf(db, site, NAMES),
  revisionMarkdown: (db, site) => revisionMarkdown(db, site, NAMES),
  translationStates: (db, site) => translationStates(db, site, NAMES, 'published'),
  pagesOf: (db, site) =>
    pagesOf(db, site, 'chs', { pageKey: 'key', locale: 'en', collections: NAMES }),
  'People.of': async () => new People(connect(env.DB)).of(NAMES),
  'd1Catalog.byIds': (_, site) => d1Catalog(siteSql(site)).byIds(site, NAMES),
}

describe('lists longer than the parameters a statement takes', () => {
  it.each(Object.entries(READS))('%s takes a thousand names', async (_, read) => {
    const site = siteKey('long')
    await seedSite(env.DB, site)

    const found = await read(connect(siteSql(site)), site)

    expect(found instanceof Map ? [...found] : found).toEqual([])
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
    const batches: number[] = []
    const queue = {
      sendBatch: async (messages: Iterable<unknown>) => batches.push([...messages].length),
    }
    const db = connect(sql)

    await enqueue({ queue, db, site, ids, clock: fixedClock(SOON).clock })

    expect(batches).toEqual([100, 100, 50])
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
