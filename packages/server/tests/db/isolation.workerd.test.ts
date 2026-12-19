import { newId } from '@hollware/core'
import { describe, expect, it } from 'vitest'

import type { Actor } from '../../src/ports.ts'
import { seedSite, type SeededEntry, type SeededSite } from '../support/sites.ts'
import { fixedClock, newRevision } from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const NOW = '2026-10-12T10:00:00.000Z'

const named = (collection: string, field = 'tags', locale?: string) =>
  [collection, field, 'topics', locale] as const

const BLOG_TAGS = [named('blog')]

const CMS = ['topics/en/cms', 'topics/es/cms']

interface Entries {
  readonly english: SeededEntry
  readonly spanish: SeededEntry
  readonly draft: SeededEntry
}

function entriesOf(site: SeededSite): Entries {
  const [english, spanish, draft] = site.entries
  if (english === undefined || spanish === undefined || draft === undefined) {
    throw new Error('seedSite no longer seeds three entries')
  }
  return { english, spanish, draft }
}

const refOf = (entry: SeededEntry) => ({
  collection: entry.collection,
  locale: entry.locale,
  slug: entry.slug,
})

const actorOf = (site: SeededSite): Actor => ({
  kind: 'token',
  userId: site.userId,
  tokenId: site.tokenId,
  meta: null,
})

async function seedPair(callerIs: 'home' | 'stranger') {
  const suffix = crypto.randomUUID()
  const home = await seedSite(content, `home-${suffix}`)
  const stranger = await seedSite(content, `stranger-${suffix}`)
  const [caller, other] = callerIs === 'home' ? [home, stranger] : [stranger, home]
  return {
    caller,
    other,
    mine: entriesOf(caller),
    theirs: entriesOf(other),
    store: sqlStore(content, { clock: fixedClock(NOW).clock }),
  }
}

async function snapshot(site: string) {
  const { results: entries } = await content
    .prepare(
      `SELECT id, status, version, head_rev, published_rev, published_at, published_sort_key,
        translation_group, updated_at FROM entries WHERE site_id = ? ORDER BY id`,
    )
    .bind(site)
    .all()
  const counts: Record<string, number | null> = {}
  for (const table of ['revisions', 'revision_tags', 'publications']) {
    counts[table] = await content
      .prepare(`SELECT count(*) AS n FROM ${table} WHERE site_id = ?`)
      .bind(site)
      .first<number>('n')
  }
  return { entries, counts }
}

describe.each(['home', 'stranger'] as const)(
  'with the rows of a second site, calling for the %s site',
  (callerIs) => {
    it('finds an entry by its key in its own site, in both views', async () => {
      const { caller, mine, store } = await seedPair(callerIs)

      for (const view of ['head', 'published'] as const) {
        const english = await store.findEntry(caller.site, refOf(mine.english), view)
        const spanish = await store.findEntry(caller.site, refOf(mine.spanish), view)
        expect([english?.entry.id, english?.revision.id]).toEqual([
          mine.english.id,
          mine.english.revisionId,
        ])
        expect([spanish?.entry.id, spanish?.revision.id]).toEqual([
          mine.spanish.id,
          mine.spanish.revisionId,
        ])
      }
      expect((await store.findEntry(caller.site, refOf(mine.draft), 'head'))?.entry.id).toBe(
        mine.draft.id,
      )
      expect(await store.findEntry(caller.site, refOf(mine.draft), 'published')).toBeNull()
    })

    it('finds no entry by the id of an entry of the other site', async () => {
      const { caller, mine, theirs, store } = await seedPair(callerIs)

      for (const view of ['head', 'published'] as const) {
        for (const entry of Object.values(theirs)) {
          expect(await store.findEntryById(caller.site, entry.id, view)).toBeNull()
        }
      }
      expect((await store.findEntryById(caller.site, mine.english.id, 'published'))?.entry.id).toBe(
        mine.english.id,
      )
    })

    it('never shows a revision of another site, even to an entry that points at one', async () => {
      const { caller, mine, theirs, store } = await seedPair(callerIs)
      await content
        .prepare('UPDATE entries SET head_rev = ?, published_rev = ? WHERE id = ?')
        .bind(theirs.english.revisionId, theirs.english.revisionId, mine.english.id)
        .run()

      expect(await store.findEntry(caller.site, refOf(mine.english), 'head')).toBeNull()
      expect(await store.findEntryById(caller.site, mine.english.id, 'published')).toBeNull()
      const page = await store.listEntries(caller.site, {
        collection: 'blog',
        view: 'head',
        limit: 10,
      })
      expect(page.entries.map((view) => view.entry.id).toSorted()).toEqual(
        [mine.spanish.id, mine.draft.id].toSorted(),
      )
      const published = await store.referencingIn(caller.site, BLOG_TAGS, CMS, '', 20)
      expect(published.map(({ id }) => id)).toEqual([mine.spanish.id])
    })

    it('finds no revision and no review of the other site by its id', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const review = (site: SeededSite, entry: SeededEntry) => {
        const id = `rvw_${crypto.randomUUID()}`
        return content
          .prepare(
            `INSERT INTO reviews (id, site_id, entry_id, revision_id, status, acknowledged,
            requested_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'pending', '[]', ?5, ?6, ?6)`,
          )
          .bind(id, site.site, entry.id, entry.revisionId, site.userId, NOW)
          .run()
          .then(() => id)
      }
      const own = await review(caller, mine.draft)
      const foreign = await review(other, theirs.draft)

      expect(await store.findRevision(caller.site, theirs.english.revisionId)).toBeNull()
      expect((await store.findRevision(caller.site, mine.english.revisionId))?.id).toBe(
        mine.english.revisionId,
      )
      await content
        .prepare(
          `UPDATE revisions SET schema_version = 'schema-1', field_hashes = '{"title":"hash-1"}'
            WHERE id IN (?1, ?2)`,
        )
        .bind(theirs.english.revisionId, mine.english.revisionId)
        .run()
      expect(await store.unitsOf(caller.site, theirs.english.revisionId)).toBeNull()
      expect(await store.unitsOf(caller.site, mine.english.revisionId)).toEqual({
        schemaVersion: 'schema-1',
        fieldHashes: { title: 'hash-1' },
        sections: [],
      })
      await content
        .prepare("UPDATE sites SET release_id = 'rel_' || id WHERE id IN (?1, ?2)")
        .bind(caller.site, other.site)
        .run()
      expect(await store.publishedAs(caller.site, theirs.english.revisionId)).toEqual({
        release: `rel_${caller.site}`,
        schemaVersion: null,
      })
      expect(await store.publishedAs(caller.site, mine.english.revisionId)).toEqual({
        release: `rel_${caller.site}`,
        schemaVersion: 'schema-1',
      })
      expect(await store.findReview(caller.site, foreign)).toBeNull()
      expect((await store.findReview(caller.site, own))?.id).toBe(own)
      await content
        .prepare(
          `INSERT INTO review_items (id, site_id, review_id, entry_id, revision_id, action, active, created_at, updated_at)
          VALUES ('rvi_' || substr(?1, 5), ?2, ?1, ?3, ?4, 'publish', 1, ?5, ?5)`,
        )
        .bind(foreign, other.site, theirs.draft.id, theirs.draft.revisionId, NOW)
        .run()
      expect(await store.reviewItems(caller.site, [foreign, own])).toEqual(new Map())
      expect(
        await store.revisionMarkdown(caller.site, [
          theirs.english.revisionId,
          mine.english.revisionId,
        ]),
      ).toEqual(new Map([[mine.english.revisionId, expect.any(String)]]))
    })

    it('lists, and counts for the next page, only its own entries', async () => {
      const { caller, mine, store } = await seedPair(callerIs)
      const list = (query: {
        view: 'head' | 'published'
        limit: number
        tag?: string
        cursor?: string
      }) => store.listEntries(caller.site, { collection: 'blog', ...query })

      const head = await list({ view: 'head', limit: 100 })
      const published = await list({ view: 'published', limit: 100 })
      const tagged = await list({ view: 'head', limit: 100, tag: 'cms' })
      const exact = await list({ view: 'published', limit: 2 })

      expect(head.entries.map((view) => view.entry.id).toSorted()).toEqual(
        [mine.english.id, mine.spanish.id, mine.draft.id].toSorted(),
      )
      expect(published.entries.map((view) => view.entry.id).toSorted()).toEqual(
        [mine.english.id, mine.spanish.id].toSorted(),
      )
      expect(tagged.entries).toHaveLength(3)
      expect([head.nextCursor, published.nextCursor, tagged.nextCursor, exact.nextCursor]).toEqual([
        null,
        null,
        null,
        null,
      ])
      expect(exact.entries).toHaveLength(2)
      const first = await list({ view: 'published', limit: 1 })
      const second = await list({ view: 'published', limit: 1, cursor: first.nextCursor ?? '' })
      expect([first.entries.length, second.entries.length, second.nextCursor]).toEqual([1, 1, null])
      expect([...first.entries, ...second.entries].map((view) => view.entry.id).toSorted()).toEqual(
        [mine.english.id, mine.spanish.id].toSorted(),
      )
    })

    it('filters and orders by the index of its own fields, ready in its own site', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const index = (seeded: SeededSite, entry: SeededEntry, ready: string | null) =>
        content.batch([
          content
            .prepare(
              `INSERT INTO indexed_fields (id, site_id, collection, field, ready_at, created_at,
                updated_at) VALUES (?1, ?2, 'blog', 'topic', ?3, ?4, ?4)
                ON CONFLICT (site_id, collection, field) DO NOTHING`,
            )
            .bind(`ixf_${seeded.site}`, seeded.site, ready, NOW),
          content
            .prepare(
              `INSERT INTO field_index (id, site_id, collection, locale, entry_id, field, value_text,
                created_at, updated_at) VALUES (?1, ?2, 'blog', ?3, ?4, 'topic', 'edge', ?5, ?5)`,
            )
            .bind(`fvl_${entry.id}`, seeded.site, entry.locale, entry.id, NOW),
        ])
      const list = () =>
        store.listEntries(caller.site, {
          collection: 'blog',
          view: 'published',
          limit: 10,
          where: [
            {
              field: 'topic',
              column: 'text',
              present: null,
              compare: [{ op: 'eq', value: 'edge' }],
            },
          ],
          orderBy: { field: 'topic', column: 'text', ascending: true },
        })
      await index(other, theirs.english, NOW)
      await index(other, theirs.spanish, NOW)
      await index(caller, mine.english, null)
      const filling = await list().catch((error: unknown) => Object(error).code)
      await content
        .prepare('UPDATE indexed_fields SET ready_at = ?2 WHERE site_id = ?1')
        .bind(caller.site, NOW)
        .run()

      expect(filling).toBe('unavailable')
      expect((await list()).entries.map((view) => view.entry.id)).toEqual([mine.english.id])
    })

    it('lists the translations of a group from its own site', async () => {
      const { caller, mine, store } = await seedPair(callerIs)

      for (const view of ['head', 'published'] as const) {
        const group = await store.listTranslations(caller.site, 'blog', 'edge-caching', view)
        expect(group.map((entry) => entry.entry.id)).toEqual([mine.english.id, mine.spanish.id])
      }
      const drafts = await store.listTranslations(caller.site, 'blog', 'publishing-flow', 'head')
      expect(drafts.map((entry) => entry.entry.id)).toEqual([mine.draft.id])
      expect(
        await store.listTranslations(caller.site, 'blog', 'publishing-flow', 'published'),
      ).toEqual([])
    })

    it('names who holds a group of its own site, as the site has it and as a ChangeSet does', async () => {
      const { caller, other, mine, store } = await seedPair(callerIs)
      const { id: changeset } = await store.createChangeset(caller.site, {
        title: 'A',
        actor: actorOf(caller),
      })
      const onlyThere = await store.createEntry(other.site, {
        collection: 'blog',
        locale: 'en',
        slug: 'only-in-the-other-site',
        translationGroup: 'only-there',
        revision: newRevision(actorOf(other)),
      })
      const holderOf = (translationGroup: string, where: string | null) =>
        store.holderOfGroup(caller.site, where, {
          collection: 'blog',
          locale: 'en',
          translationGroup,
          except: null,
        })

      expect(onlyThere.outcome).toBe('saved')
      for (const where of [null, changeset]) {
        expect([
          await holderOf('edge-caching', where),
          await holderOf('only-there', where),
        ]).toEqual([mine.english.id, null])
      }
    })

    it('looks up entries and translations in its own site, and finds nothing for a key only the other has', async () => {
      const { caller, other, mine, store } = await seedPair(callerIs)
      const onlyThere = { collection: 'blog', locale: 'en', slug: 'only-in-the-other-site' }
      const made = await store.createEntry(other.site, {
        ...onlyThere,
        translationGroup: null,
        revision: newRevision(actorOf(other)),
      })
      expect(made.outcome).toBe('saved')
      const lookup = store.lookup(caller.site)

      const facts = await lookup.lookupMany([
        refOf(mine.draft),
        refOf(mine.english),
        onlyThere,
        refOf(mine.spanish),
      ])
      const group = await lookup.translations('blog', 'edge-caching')

      expect(facts.map((fact) => fact?.id ?? null)).toEqual([
        mine.draft.id,
        mine.english.id,
        null,
        mine.spanish.id,
      ])
      expect(group.map((entry) => entry.id)).toEqual([mine.english.id, mine.spanish.id])
    })

    it('pages the published frontmatter of its own entries only that name a slug in a field given', async () => {
      const { caller, mine, store } = await seedPair(callerIs)
      const own = [mine.english.id, mine.spanish.id].sort()
      const edited = await store.appendRevision(caller.site, {
        entryId: mine.english.id,
        expectedVersion: 1,
        translationGroup: mine.english.translationGroup,
        revision: newRevision(actorOf(caller)),
      })

      const all = await store.referencingIn(
        caller.site,
        [named('docs'), ...BLOG_TAGS],
        ['topics/en/other', ...CMS],
        '',
        20,
      )
      const first = await store.referencingIn(caller.site, BLOG_TAGS, CMS, '', 1)
      const next = await store.referencingIn(caller.site, BLOG_TAGS, CMS, own[0] ?? '', 20)

      expect(edited.outcome).toBe('saved')
      expect(
        all.map(({ id, collection, locale, frontmatter }) => [id, collection, locale, frontmatter]),
      ).toEqual(
        [
          [mine.english.id, 'blog', 'en', '{"tags":["cms"]}'],
          [mine.spanish.id, 'blog', 'es', '{"tags":["cms"]}'],
        ].toSorted(([a = ''], [b = '']) => (a < b ? -1 : 1)),
      )
      const last = await store.referencingIn(caller.site, BLOG_TAGS, CMS, own[1] ?? '', 20)
      expect([first.map(({ id }) => id), next.map(({ id }) => id), last]).toEqual([
        own.slice(0, 1),
        own.slice(1),
        [],
      ])
      expect([
        await store.referencingIn(caller.site, [named('docs')], CMS, '', 20),
        await store.referencingIn(caller.site, [named('blog', 'title')], CMS, '', 20),
        await store.referencingIn(caller.site, BLOG_TAGS, ['topics/en/cloudflare'], '', 20),
        await store.referencingIn(
          caller.site,
          [named('docs'), named('blog', 'title')],
          CMS,
          '',
          20,
        ),
        await store.referencingIn(caller.site, BLOG_TAGS, ['other/en/cms', 'other/es/cms'], '', 20),
      ]).toEqual([[], [], [], [], []])
      const ids = async (fields: ReturnType<typeof named>[], keys: string[]) =>
        (await store.referencingIn(caller.site, fields, keys, '', 20)).map(({ id }) => id)
      expect([
        await ids(BLOG_TAGS, ['topics/en/cms']),
        await ids([named('blog', 'tags', 'es')], ['topics/es/cms']),
      ]).toEqual([[mine.english.id], own])
    })

    it('holds and reads the links of its own published entries only, and of the redirects to them', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const own = [mine.english.id, mine.spanish.id].sort()
      for (const [site, entry, from] of [
        [caller.site, mine.english.id, 'old-mine'],
        [other.site, theirs.english.id, 'old-theirs'],
      ]) {
        await content
          .prepare(
            `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id,
              created_at, updated_at) VALUES (?1, ?2, 'blog', 'en', ?3, ?3, ?4, ?5, ?5)`,
          )
          .bind(`rdr_${crypto.randomUUID()}`, site, from, entry, NOW)
          .run()
      }
      const links = [
        { target: 'blog/en/old-mine', href: '/en/blog/old-mine/' },
        { target: 'blog/en/old-theirs', href: '/en/blog/old-theirs/' },
        { target: 'blog/es/cache-en-el-borde', href: '/blog/cache-en-el-borde/' },
      ]
      const unread = (site: string) => store.unlinked(site, ['blog'], 'r1', 20)
      const before = await unread(caller.site)
      const pipeline = before[0]?.pipeline ?? ''

      await store.recordLinks(caller.site, 'r1', [
        { id: mine.english.id, revision: mine.english.revisionId, pipeline, links },
        { id: mine.spanish.id, revision: mine.spanish.revisionId, pipeline, links: [] },
      ])
      await store.recordLinks(other.site, 'r1', [
        { id: theirs.english.id, revision: theirs.english.revisionId, pipeline, links },
      ])
      const linked = (query: { keys?: string[]; to?: string[]; after?: string; routes?: string }) =>
        store.linksTo(caller.site, {
          routes: query.routes ?? 'r1',
          keys: query.keys ?? [],
          to: query.to ?? [],
          after: query.after ?? '',
          limit: 20,
        })

      expect(
        before
          .map(({ id, revision, hrefs }) => [id, revision, hrefs])
          .toSorted(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
      ).toEqual(
        [
          [mine.english.id, mine.english.revisionId, []],
          [mine.spanish.id, mine.spanish.revisionId, []],
        ].toSorted(([a = ''], [b = '']) => (a < b ? -1 : 1)),
      )
      expect([
        await unread(caller.site),
        (await store.unlinked(caller.site, ['blog'], 'r2', 20)).map(({ id }) => id).sort(),
        await store.unlinked(caller.site, ['docs'], 'r1', 20),
      ]).toEqual([[], own, []])
      expect([
        await linked({ to: [mine.english.id, theirs.english.id] }),
        await linked({ keys: ['blog/es/cache-en-el-borde'], to: [theirs.english.id] }),
        await linked({ keys: ['blog/es/cache-en-el-borde'], after: mine.english.id }),
        await linked({ keys: ['blog/es/cache-en-el-borde'], routes: 'r2' }),
      ]).toEqual([
        [{ id: mine.english.id, collection: 'blog', locale: 'en', hrefs: ['/en/blog/old-mine/'] }],
        [
          {
            id: mine.english.id,
            collection: 'blog',
            locale: 'en',
            hrefs: ['/blog/cache-en-el-borde/'],
          },
        ],
        [],
        [],
      ])
    })

    it('reads the last publication of its own entries only', async () => {
      const { caller, mine, theirs, store } = await seedPair(callerIs)

      expect(await store.lastPublication(caller.site, theirs.english.id)).toBeNull()
      expect(await store.lastPublication(caller.site, theirs.draft.id)).toBeNull()
      const own = await store.lastPublication(caller.site, mine.english.id)
      expect([own?.entryId, own?.revisionId, own?.actor.userId]).toEqual([
        mine.english.id,
        mine.english.revisionId,
        caller.userId,
      ])
    })
  },
)

describe.each(['home', 'stranger'] as const)(
  'with the rows of a second site, writing for the %s site',
  (callerIs) => {
    it('creates an entry the other site has under the same key, and answers taken only by its own entries', async () => {
      const { caller, other, mine, store } = await seedPair(callerIs)
      const before = await snapshot(other.site)
      const actor = actorOf(caller)

      const slugTaken = await store.createEntry(caller.site, {
        ...refOf(mine.english),
        translationGroup: null,
        revision: newRevision(actor),
      })
      const translationTaken = await store.createEntry(caller.site, {
        collection: 'blog',
        locale: 'en',
        slug: 'a-new-slug',
        translationGroup: 'edge-caching',
        revision: newRevision(actor),
      })
      const free = await store.createEntry(caller.site, {
        collection: 'blog',
        locale: 'pt',
        slug: 'cache-na-borda',
        translationGroup: 'edge-caching',
        revision: newRevision(actor, { tags: ['cms'] }),
      })

      expect(slugTaken).toEqual({ outcome: 'taken', field: 'slug', by: mine.english.id })
      expect(translationTaken).toEqual({
        outcome: 'taken',
        field: 'translationGroup',
        by: mine.english.id,
      })
      expect(free.outcome).toBe('saved')
      expect(await snapshot(other.site)).toEqual(before)
    })

    it('answers not_found to a revision for an entry of the other site, and changes nothing there', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const before = await snapshot(other.site)
      const actor = actorOf(caller)
      const write = (entryId: string) =>
        store.appendRevision(caller.site, {
          entryId,
          expectedVersion: 1,
          translationGroup: null,
          revision: newRevision(actor, {
            markdown: 'from the wrong site',
            tags: ['wrong', 'site'],
          }),
        })

      const answers = [
        await write(theirs.draft.id),
        await write(theirs.english.id),
        await write(theirs.spanish.id),
      ]

      expect(answers).toEqual([
        { outcome: 'not_found' },
        { outcome: 'not_found' },
        { outcome: 'not_found' },
      ])
      expect(await snapshot(other.site)).toEqual(before)
      expect((await write(mine.draft.id)).outcome).toBe('saved')
      expect(await snapshot(other.site)).toEqual(before)
    })

    it('finds the pages a menu links to among its own entries, though the other site has the same translation group', async () => {
      const { caller, mine, theirs, store } = await seedPair(callerIs)

      const rows = await store.menuTargets(
        caller.site,
        {
          locale: 'es',
          links: [
            { entry: mine.english.id, collection: 'blog' },
            { entry: theirs.english.id, collection: 'blog' },
          ],
        },
        'published',
      )

      expect(rows.map((row) => [row.entry, row.target?.entry.id])).toEqual([
        [mine.english.id, mine.spanish.id],
      ])
    })

    it('lists the uses of an asset of its own site among its own revisions, and no asset of the other site', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const asset = `ast_${crypto.randomUUID().replaceAll('-', '').slice(0, 26)}`
      const use = (site: string, revision: string) =>
        content
          .prepare(
            `INSERT INTO revision_assets (id, site_id, revision_id, asset_id, source, json_path, node,
              kind, alt, created_at, updated_at)
              VALUES (?1, ?2, ?3, ?4, 'frontmatter', '$.cover', NULL, 'field', NULL, ?5, ?5)`,
          )
          .bind(newId('ras'), site, revision, asset, NOW)
      await content.batch([
        content
          .prepare(
            `INSERT INTO assets (id, site_id, sha256, format, bytes, original_format, original_bytes,
              alt, filename, created_by, created_at, updated_at)
              VALUES (?1, ?2, ?5, 'image/webp', 1, 'image/png', 1, 'A cover', 'cover.png', ?3, ?4, ?4)`,
          )
          .bind(asset, caller.site, caller.userId, NOW, '0'.repeat(64)),
        use(caller.site, mine.english.revisionId),
        use(other.site, theirs.english.revisionId),
      ])
      const query = { assetId: asset, locale: null, limit: 10, after: null, withoutOwnAlt: false }

      const found = await store.assetUsages(caller.site, query)

      expect(found?.usages.map((usage) => usage.entry.id)).toEqual([mine.english.id])
      expect(found?.counts).toEqual({ published: 1, draft: 0, changeset: 0 })
      expect(await store.assetUsages(other.site, query)).toBeNull()
    })

    it('answers taken by an entry of its own site when a revision asks for a translation both sites have', async () => {
      const { caller, mine, store } = await seedPair(callerIs)

      const answer = await store.appendRevision(caller.site, {
        entryId: mine.draft.id,
        expectedVersion: 1,
        translationGroup: 'edge-caching',
        revision: newRevision(actorOf(caller)),
      })

      expect(answer).toEqual({ outcome: 'taken', field: 'translationGroup', by: mine.english.id })
    })

    it('answers not_found to a publish of an entry of the other site, and publishes nothing there', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const before = await snapshot(other.site)
      const publish = (entryId: string) =>
        store.publish(caller.site, {
          entryId,
          expectedVersion: 1,
          verdict: { ok: true, phase: 'publish', errors: [], warnings: [], contractsHash: 'h' },
          acknowledged: [],
          actor: actorOf(caller),
          sortKey: 'k',
        })

      const answers = [await publish(theirs.draft.id), await publish(theirs.english.id)]

      expect(answers).toEqual([{ outcome: 'not_found' }, { outcome: 'not_found' }])
      expect(await snapshot(other.site)).toEqual(before)
      expect((await publish(mine.draft.id)).outcome).toBe('published')
      expect(await snapshot(other.site)).toEqual(before)
    })

    it('answers not_found to an unpublish of an entry of the other site, and takes nothing off there', async () => {
      const { caller, other, mine, theirs, store } = await seedPair(callerIs)
      const before = await snapshot(other.site)
      const unpublish = (entryId: string) =>
        store.unpublish(caller.site, { entryId, expectedVersion: 1, actor: actorOf(caller) })

      const answers = [
        await unpublish(theirs.english.id),
        await unpublish(theirs.spanish.id),
        await unpublish(theirs.draft.id),
      ]

      expect(answers).toEqual([
        { outcome: 'not_found' },
        { outcome: 'not_found' },
        { outcome: 'not_found' },
      ])
      expect(await snapshot(other.site)).toEqual(before)
      expect((await unpublish(mine.english.id)).outcome).toBe('unpublished')
      expect(await snapshot(other.site)).toEqual(before)
      expect(
        (await store.findEntryById(other.site, theirs.english.id, 'published'))?.entry.id,
      ).toBe(theirs.english.id)
    })
  },
)
