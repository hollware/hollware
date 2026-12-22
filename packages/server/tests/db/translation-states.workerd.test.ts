import { runInDurableObject } from 'cloudflare:test'
import { expect, it } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import { listTranslations, waitingQuery, waitingTranslations } from '../../src/db/reads.ts'
import { translationStates } from '../../src/db/translation-states.ts'
import type { SiteStore } from '../../src/site/object.ts'
import { env } from 'cloudflare:workers'
import { seedSite } from '../support/sites.ts'
import { siteSql } from '../support/store.ts'
import { siteKey } from './support.ts'

const NOW = '2026-12-17T12:00:00.000Z'

interface Source {
  readonly status: 'published' | 'scheduled' | 'draft'
  readonly group: string
  readonly reserved?: null
  readonly locale?: string
  readonly collection?: string
  readonly publishedGroup?: string
  readonly deleted?: true
  readonly born?: true
  readonly scheduled?: { readonly version?: number; readonly with?: string; readonly size?: number }
  readonly item?: { readonly group?: string; readonly unpublish?: true }
}

async function sourceOf(
  sources: Readonly<Record<string, Source>>,
  inChangeset = true,
  look = async (_db: ReturnType<typeof connect>, _site: string) => {},
) {
  const site = siteKey('states')
  const owner = await seedSite(env.DB, site)
  const sql = siteSql(site)
  const [seed] = owner.entries
  if (seed === undefined) throw new Error('no entry')
  const revision = (id: string, entry: string, group: string | null, base: string | null) =>
    sql
      .prepare(
        `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, translation_group, source_locale, source_revision_id, created_at, updated_at)
          SELECT ?1, site_id, ?2, markdown, frontmatter, document, comark_version, pipeline_version, word_count, verdict, actor_kind, actor_user_id, ?3, ?4, ?5, created_at, updated_at FROM revisions WHERE id = ?6`,
      )
      .bind(id, entry, group, base === null ? null : 'de', base, seed.revisionId)
  const statements = [
    sql
      .prepare(
        "INSERT INTO changesets (id, site_id, title, status, actor_kind, actor_user_id, created_at, updated_at) VALUES ('chs_a', ?1, 'States', 'open', 'user', ?2, ?3, ?3)",
      )
      .bind(site, owner.userId, NOW),
  ]
  const bases: string[] = []
  for (const [name, source] of Object.entries(sources)) {
    const live = source.status === 'published'
    bases.push(`rev_${name}_live`, `rev_${name}_head`, `rev_${name}_item`)
    statements.push(
      sql
        .prepare(
          `INSERT INTO entries (id, site_id, collection, locale, slug, slug_path, page_key, translation_group, published_translation_group, status, version, head_rev, published_rev, published_at, published_sort_key, scheduled_at, deleted_at, changeset_id, created_at, updated_at)
            VALUES (?1, ?2, ?14, ?15, ?3, ?3, ?1, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?9, ?10, ?11, ?12, ?13, ?13)`,
        )
        .bind(
          `ent_${name}`,
          site,
          name,
          source.reserved === null ? null : source.group,
          live ? (source.publishedGroup ?? source.group) : null,
          source.status,
          `rev_${name}_head`,
          live ? `rev_${name}_live` : null,
          live ? NOW : null,
          source.status === 'scheduled' ? NOW : null,
          source.deleted === true ? NOW : null,
          source.born === true ? 'chs_a' : null,
          NOW,
          source.collection ?? 'blog',
          source.locale ?? 'de',
        ),
      revision(`rev_${name}_live`, `ent_${name}`, source.publishedGroup ?? source.group, null),
      revision(`rev_${name}_head`, `ent_${name}`, source.group, null),
      revision(`rev_${name}_item`, `ent_${name}`, source.item?.group ?? source.group, null),
    )
    if (source.status === 'scheduled') {
      statements.push(
        sql
          .prepare(
            `INSERT INTO schedules (id, site_id, entry_id, scheduled_at, version, group_id, group_size, acknowledged, actor_kind, actor_user_id, created_at, updated_at)
              VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '[]', 'user', 'usr_a', ?4, ?4)`,
          )
          .bind(
            `sch_${name}`,
            site,
            `ent_${name}`,
            NOW,
            source.scheduled?.version ?? 1,
            source.scheduled?.with ?? null,
            source.scheduled?.size ?? null,
          ),
      )
    }
    if (source.item !== undefined) {
      statements.push(
        sql
          .prepare(
            `INSERT INTO changeset_items (id, site_id, changeset_id, entry_id, revision_id, version, unpublish, created_at, updated_at)
              VALUES (?1, ?2, 'chs_a', ?3, ?4, 1, ?5, ?6, ?6)`,
          )
          .bind(
            `csi_${name}`,
            site,
            `ent_${name}`,
            source.item.group === undefined ? null : `rev_${name}_item`,
            source.item.unpublish === true ? 1 : 0,
            NOW,
          ),
      )
    }
  }
  bases.push('rev_none')
  for (const base of bases) statements.push(revision(`of_${base}`, seed.id, 'g', base))
  await sql.batch(statements)
  await look(connect(sql), site)
  const states = await translationStates(
    connect(sql),
    site,
    bases.map((base) => `of_${base}`),
    inChangeset ? { changeset: 'chs_a' } : 'published',
  )
  expect(states.size).toBe(bases.length)
  const current = bases.filter((base) => states.get(`of_${base}`)?.outdated === false)
  return current.length === bases.length ? null : current
}

it.each<[string, Readonly<Record<string, Source>>, string | null, string | null]>([
  [
    'what the ChangeSet puts there, before what the site publishes',
    {
      a: { status: 'published', group: 'b', publishedGroup: 'g' },
      z: { status: 'draft', group: 'h', item: { group: 'g' } },
    },
    'rev_a_live',
    'rev_z_item',
  ],
  [
    'what waits for its time, when the only one published leaves the site in the ChangeSet',
    {
      a: { status: 'published', group: 'b', publishedGroup: 'g', item: { unpublish: true } },
      z: { status: 'scheduled', group: 'g' },
    },
    'rev_a_live',
    'rev_z_head',
  ],
  [
    'nothing, when the one the ChangeSet writes leaves the site in it',
    { a: { status: 'published', group: 'g', item: { group: 'g', unpublish: true } } },
    'rev_a_live',
    null,
  ],
  [
    'nothing of one that only a draft holds, nor of one whose draft alone is there',
    {
      a: { status: 'draft', group: 'g' },
      z: { status: 'published', group: 'x', publishedGroup: 'y' },
    },
    null,
    null,
  ],
  [
    'not one whose draft is there and publishes in another group',
    { a: { status: 'published', group: 'g', publishedGroup: 'h' } },
    null,
    null,
  ],
  [
    'what goes live at its time, not one written since it was given a time',
    {
      a: { status: 'scheduled', group: 'g', reserved: null, scheduled: { version: 2 } },
      z: { status: 'scheduled', group: 'g' },
    },
    'rev_z_head',
    'rev_z_head',
  ],
  [
    'not one that goes live with another written since',
    {
      a: { status: 'scheduled', group: 'g', scheduled: { with: 'both', size: 2 } },
      b: { status: 'scheduled', group: 'x', scheduled: { version: 2, with: 'both', size: 2 } },
      c: { status: 'scheduled', group: 'y', scheduled: { version: 2, with: 'other', size: 1 } },
    },
    null,
    null,
  ],
  [
    'one that goes live with another, whatever becomes of the rest',
    {
      a: { status: 'scheduled', group: 'g', scheduled: { with: 'both', size: 2 } },
      b: { status: 'scheduled', group: 'x', scheduled: { with: 'both', size: 2 } },
      c: { status: 'scheduled', group: 'y', scheduled: { version: 2, with: 'other', size: 1 } },
    },
    'rev_a_head',
    'rev_a_head',
  ],
  [
    'not one that goes live with another whose time was taken away',
    {
      a: { status: 'scheduled', group: 'g', scheduled: { with: 'both', size: 2 } },
      b: { status: 'draft', group: 'x' },
    },
    null,
    null,
  ],
  [
    'one that goes live with another, until the ChangeSet takes the other out of its time',
    {
      a: { status: 'scheduled', group: 'g', scheduled: { with: 'both', size: 2 } },
      b: {
        status: 'scheduled',
        group: 'x',
        scheduled: { with: 'both', size: 2 },
        item: { group: 'x' },
      },
    },
    'rev_a_head',
    null,
  ],
  [
    'not one that goes live in a group scheduled before its size was kept',
    {
      a: { status: 'scheduled', group: 'g', scheduled: { with: 'both' } },
      b: { status: 'scheduled', group: 'x', scheduled: { with: 'both' } },
    },
    null,
    null,
  ],
  ['not one in the trash', { a: { status: 'scheduled', group: 'g', deleted: true } }, null, null],
  [
    'one the ChangeSet creates, inside it only',
    { a: { status: 'draft', group: 'g', born: true, item: { group: 'g' } } },
    null,
    'rev_a_item',
  ],
])('compares a translation with %s', async (_, sources, published, within) => {
  expect([await sourceOf(sources, false), await sourceOf(sources)]).toEqual([
    published === null ? null : [published],
    within === null ? null : [within],
  ])
})

it('lists what goes live at its time by locale, in the group it goes live in, without what was written since', async () => {
  const listed: string[] = []

  await sourceOf(
    {
      z: { status: 'scheduled', group: 'g' },
      y: { status: 'scheduled', group: 'g', reserved: null },
      x: { status: 'scheduled', group: 'g', reserved: null, scheduled: { version: 2 } },
      w: { status: 'published', group: 'g', locale: 'es' },
      b: { status: 'scheduled', group: 'g', locale: 'en' },
    },
    false,
    async (db, site) => {
      const found = await waitingTranslations(db, site, 'blog', 'g')
      listed.push(...found.map(({ entry }) => `${entry.id} ${entry.translationGroup}`))
    },
  )

  expect(listed).toEqual(['ent_y g', 'ent_z g', 'ent_b g'])
})

it('lists in each locale what is published, then what waits for its time, then the draft, and reads none of another place', async () => {
  const waits = { status: 'scheduled', group: 'g', reserved: null } as const
  const listed: string[] = []

  const current = await sourceOf(
    {
      z: { ...waits, locale: 'en' },
      y: { ...waits, locale: 'en' },
      a: { status: 'draft', group: 'g', locale: 'en' },
      b: { ...waits, locale: 'es' },
      c: { status: 'published', group: 'g', locale: 'es' },
      d: { ...waits, collection: 'pages' },
    },
    false,
    async (db, site) => {
      const found = await listTranslations(db, site, 'blog', 'g', 'head')
      listed.push(...found.map(({ entry }) => entry.id))
    },
  )

  expect(listed).toEqual(['ent_y', 'ent_z', 'ent_a', 'ent_c', 'ent_b'])
  expect(current).toBeNull()
})

it('lists what goes live with another at its time only while no ChangeSet takes the other out of it', async () => {
  const listed: string[][] = []

  await sourceOf(
    {
      a: { status: 'scheduled', group: 'g', scheduled: { with: 'both', size: 2 } },
      b: { status: 'scheduled', group: 'g', locale: 'en', scheduled: { with: 'both', size: 2 } },
      d: { status: 'scheduled', group: 'g', locale: 'es', scheduled: { with: 'two', size: 2 } },
      e: {
        status: 'scheduled',
        group: 'h',
        scheduled: { with: 'two', size: 2 },
        item: { group: 'h' },
      },
    },
    false,
    async (db, site) => {
      for (const within of [{}, { changeset: 'chs_a' }]) {
        const found = await waitingTranslations(db, site, 'blog', 'g', within)
        listed.push(found.map(({ entry }) => entry.id))
      }
    },
  )

  expect(listed).toEqual([
    ['ent_a', 'ent_b', 'ent_d'],
    ['ent_a', 'ent_b'],
  ])
})

it('reads the schedules of a group only for the entries of the collection asked', async () => {
  const elsewhere = {
    status: 'scheduled',
    group: 'g',
    reserved: null,
    collection: 'pages',
    scheduled: { with: 'pages', size: 6 },
  } as const
  const read: number[][] = []

  await sourceOf(
    { a: elsewhere, b: elsewhere, c: elsewhere, d: elsewhere, e: elsewhere, f: elsewhere },
    false,
    async (db, site) => {
      const { sql: query, params } = waitingQuery(db, site, 'blog', 'g').toSQL()
      read.push(
        await runInDurableObject(
          env.SITES.get(env.SITES.idFromName(site)),
          (_: SiteStore, state) => {
            const cursor = state.storage.sql.exec(query, ...params)
            return [cursor.toArray().length, cursor.rowsRead]
          },
        ),
      )
    },
  )

  expect(read).toEqual([[0, 22]])
})
