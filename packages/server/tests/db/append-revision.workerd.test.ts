import { describe, expect, it } from 'vitest'

import type { ContentStore, EntryView } from '../../src/ports.ts'
import {
  countRows,
  entryRow,
  fixedClock,
  idFactory,
  insertEntries,
  newRevision,
  placeholders,
  recordStatements,
  sectionsOfCount,
  seedOwner,
  siteKey,
  storedSections,
  storedTags,
  VERDICT,
} from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const T1 = '2026-10-12T10:00:00.000Z'
const T2 = '2026-10-12T11:00:00.000Z'
const T3 = '2026-10-12T12:00:00.000Z'

async function seedDraft(label: string) {
  const owner = await seedOwner(content, siteKey(label))
  const id = idFactory()
  await insertEntries(content, owner, [
    {
      id: id('ent_a'),
      slug: 'a',
      translationGroup: 'g1',
      updatedAt: T1,
      revisions: [{ id: id('rev_a'), markdown: 'first', tags: ['old'] }],
    },
  ])
  const time = fixedClock(T2)
  return {
    owner,
    id,
    entryId: id('ent_a'),
    time,
    store: sqlStore(content, { clock: time.clock }),
  }
}

async function saved(answer: ReturnType<ContentStore['appendRevision']>): Promise<EntryView> {
  const result = await answer
  if (result.outcome !== 'saved') throw new Error(`Not saved: ${JSON.stringify(result)}`)
  return result.view
}

describe('appendRevision', () => {
  it('makes the new revision the head, bumps the version, and keeps the revision before it', async () => {
    const { owner, id, entryId, store } = await seedDraft('append')

    const result = await store.appendRevision(owner.site, {
      entryId,
      expectedVersion: 1,
      translationGroup: 'g1',
      revision: newRevision(owner.actor, {
        markdown: 'second',
        tags: ['old', 'new'],
        actor: { ...owner.actor, meta: { client: 'claude-code' } },
      }),
    })

    if (result.outcome !== 'saved') throw new Error(`Not saved: ${JSON.stringify(result)}`)
    const { entry, revision } = result.view
    expect(result.view).toEqual({
      entry: {
        id: entryId,
        collection: 'blog',
        locale: 'en',
        slug: 'a',
        parentId: null,
        parent: null,
        position: null,
        slugPath: 'a',
        translationGroup: 'g1',
        publishedGroup: null,
        status: 'draft',
        version: 2,
        headRevision: revision.id,
        publishedRevision: null,
        publishedAt: null,
        scheduledAt: null,
        deletedAt: null,
        updatedAt: T2,
      },
      revision: {
        id: revision.id,
        entryId,
        markdown: 'second',
        frontmatter: { title: 'Hello' },
        document: { nodes: [['p', {}, 'Hello world']], frontmatter: { title: 'Hello' }, meta: {} },
        comarkVersion: '0.7.0',
        pipelineVersion: '1',
        wordCount: 2,
        codeWords: 0,
        verdict: VERDICT,
        tags: ['new', 'old'],
        actor: { ...owner.actor, meta: { client: 'claude-code' } },
        translationGroup: 'g1',
        translatedFrom: null,
        createdAt: T2,
      },
    })
    expect(revision.id).not.toBe(id('rev_a'))
    expect(await store.findEntryById(owner.site, entryId, 'head')).toEqual(result.view)
    expect(await entryRow(content, entryId)).toEqual({
      id: entryId,
      site_id: owner.site,
      collection: 'blog',
      locale: 'en',
      slug: 'a',
      parent_id: null,
      position: null,
      slug_path: 'a',
      translation_group: 'g1',
      status: 'draft',
      version: 2,
      head_rev: entry.headRevision,
      published_rev: null,
      published_at: null,
      published_sort_key: null,
      published_translation_group: null,
      scheduled_at: null,
      deleted_at: null,
      changeset_id: null,
      page_key: entryId,
      created_at: T1,
      updated_at: T2,
    })
    expect(
      await content
        .prepare(
          'SELECT id, markdown, created_at FROM revisions WHERE entry_id = ? ORDER BY created_at',
        )
        .bind(entryId)
        .all(),
    ).toMatchObject({
      results: [
        { id: id('rev_a'), markdown: 'first', created_at: T1 },
        { id: revision.id, markdown: 'second', created_at: T2 },
      ],
    })
    expect(await storedTags(content, id('rev_a'))).toEqual(['old'])
    expect(await storedTags(content, revision.id)).toEqual(['new', 'old'])
  })

  it('moves the entry to the translation group it names, or to none', async () => {
    const { owner, entryId, store } = await seedDraft('append-group')

    await saved(
      store.appendRevision(owner.site, {
        entryId,
        expectedVersion: 1,
        translationGroup: 'g2',
        revision: newRevision(owner.actor),
      }),
    )
    expect((await entryRow(content, entryId))?.translation_group).toBe('g2')

    await saved(
      store.appendRevision(owner.site, {
        entryId,
        expectedVersion: 2,
        translationGroup: null,
        revision: newRevision(owner.actor),
      }),
    )
    expect((await entryRow(content, entryId))?.translation_group).toBeNull()
  })

  it('leaves what is published as it is: the status, the published revision, the time and the sort key', async () => {
    const owner = await seedOwner(content, siteKey('append-live'))
    const id = idFactory()
    await insertEntries(content, owner, [
      {
        id: id('ent_p'),
        slug: 'p',
        updatedAt: T1,
        revisions: [{ id: id('rev_p'), markdown: 'live' }],
        published: { revision: id('rev_p'), sortKey: 'k1', at: T1 },
      },
    ])
    const store = sqlStore(content, { clock: fixedClock(T3).clock })

    const view = await saved(
      store.appendRevision(owner.site, {
        entryId: id('ent_p'),
        expectedVersion: 1,
        translationGroup: null,
        revision: newRevision(owner.actor, { markdown: 'next' }),
      }),
    )

    expect(view.entry).toMatchObject({
      status: 'published',
      version: 2,
      publishedRevision: id('rev_p'),
      publishedAt: T1,
      scheduledAt: null,
      deletedAt: null,
      updatedAt: T3,
    })
    expect(view.entry.headRevision).not.toBe(id('rev_p'))
    expect(await entryRow(content, id('ent_p'))).toMatchObject({
      status: 'published',
      published_rev: id('rev_p'),
      published_at: T1,
      published_sort_key: 'k1',
    })
    expect(
      (
        await store.findEntry(
          owner.site,
          { collection: 'blog', locale: 'en', slug: 'p' },
          'published',
        )
      )?.revision.markdown,
    ).toBe('live')
  })

  it('takes the version of the entry one write at a time: 1, 2, 3, 4', async () => {
    const { owner, entryId, store } = await seedDraft('append-chain')

    const versions: number[] = []
    for (const [index, expectedVersion] of [1, 2, 3].entries()) {
      const view = await saved(
        store.appendRevision(owner.site, {
          entryId,
          expectedVersion,
          translationGroup: 'g1',
          revision: newRevision(owner.actor, { markdown: `write ${index}` }),
        }),
      )
      versions.push(view.entry.version)
    }

    expect(versions).toEqual([2, 3, 4])
    expect(await countRows(content, 'revisions', owner.site)).toBe(4)
    expect((await store.findEntryById(owner.site, entryId, 'head'))?.revision.markdown).toBe(
      'write 2',
    )
  })
})

describe('appendRevision against an entry that moved on', () => {
  it('answers conflict, with the current version and head revision, and writes nothing', async () => {
    const { owner, id, entryId, store } = await seedDraft('append-conflict')
    const winner = await saved(
      store.appendRevision(owner.site, {
        entryId,
        expectedVersion: 1,
        translationGroup: 'g1',
        revision: newRevision(owner.actor, { markdown: 'winner', tags: ['w'] }),
      }),
    )
    const before = await entryRow(content, entryId)

    const stale = await store.appendRevision(owner.site, {
      entryId,
      expectedVersion: 1,
      translationGroup: 'g9',
      revision: newRevision(owner.actor, { markdown: 'late', tags: ['l1', 'l2'] }),
    })

    expect(stale).toEqual({
      outcome: 'conflict',
      currentVersion: 2,
      headRevision: winner.revision.id,
    })
    expect(await entryRow(content, entryId)).toEqual(before)
    expect(await countRows(content, 'revisions', owner.site)).toBe(2)
    expect(await storedTags(content, id('rev_a'))).toEqual(['old'])
    expect(await countRows(content, 'revision_tags', owner.site)).toBe(2)
  })

  it('answers conflict to a write that is replayed, and to one that is from the future', async () => {
    const { owner, entryId, store } = await seedDraft('append-replay')
    const write = {
      entryId,
      expectedVersion: 1,
      translationGroup: 'g1',
      revision: newRevision(owner.actor),
    }
    await saved(store.appendRevision(owner.site, write))

    const replay = await store.appendRevision(owner.site, write)
    const future = await store.appendRevision(owner.site, { ...write, expectedVersion: 7 })

    expect(replay).toMatchObject({ outcome: 'conflict', currentVersion: 2 })
    expect(future).toMatchObject({ outcome: 'conflict', currentVersion: 2 })
    expect(await countRows(content, 'revisions', owner.site)).toBe(2)
  })

  it('answers conflict, and not a foreign key error, to a stale write that carries 30 tags', async () => {
    const { owner, id, entryId, store } = await seedDraft('append-stale-tags')
    await saved(
      store.appendRevision(owner.site, {
        entryId,
        expectedVersion: 1,
        translationGroup: 'g1',
        revision: newRevision(owner.actor),
      }),
    )
    const tagsBefore = await countRows(content, 'revision_tags', owner.site)
    const tags = Array.from({ length: 30 }, (_, i) => `tag-${String(i).padStart(2, '0')}`)

    const stale = await store.appendRevision(owner.site, {
      entryId,
      expectedVersion: 1,
      translationGroup: 'g1',
      revision: newRevision(owner.actor, { markdown: 'late', tags }),
    })

    expect(stale).toMatchObject({ outcome: 'conflict', currentVersion: 2 })
    expect(tagsBefore).toBe(1)
    expect(await countRows(content, 'revision_tags', owner.site)).toBe(1)
    expect(await countRows(content, 'revisions', owner.site)).toBe(2)
    expect(await storedTags(content, id('rev_a'))).toEqual(['old'])
  })

  it('answers not_found for an entry that is not there, and writes nothing', async () => {
    const { owner, id, store } = await seedDraft('append-missing')

    const answer = await store.appendRevision(owner.site, {
      entryId: id('ent_missing'),
      expectedVersion: 1,
      translationGroup: null,
      revision: newRevision(owner.actor, { tags: ['a', 'b'] }),
    })

    expect(answer).toEqual({ outcome: 'not_found' })
    expect(await countRows(content, 'revisions', owner.site)).toBe(1)
    expect(await countRows(content, 'revision_tags', owner.site)).toBe(1)
  })
})

describe('appendRevision with writes at the same time', () => {
  it.each([2, 8])(
    'lets exactly one of %i writes at the same version in, and answers conflict to the others',
    async (racers) => {
      const { owner, id, entryId, store } = await seedDraft(`append-race-${racers}`)

      const answers = await Promise.all(
        Array.from({ length: racers }, (_, racer) =>
          store.appendRevision(owner.site, {
            entryId,
            expectedVersion: 1,
            translationGroup: 'g1',
            revision: newRevision(owner.actor, {
              markdown: `racer ${racer}`,
              tags: [`racer-${racer}-a`, `racer-${racer}-b`, `racer-${racer}-c`],
            }),
          }),
        ),
      )

      const winners = answers.filter((answer) => answer.outcome === 'saved')
      const losers = answers.filter((answer) => answer.outcome === 'conflict')
      const [winner] = winners
      if (winner?.outcome !== 'saved') throw new Error(`No winner: ${JSON.stringify(answers)}`)
      expect([winners.length, losers.length]).toEqual([1, racers - 1])
      expect(winner.view.entry.version).toBe(2)
      for (const loser of losers) {
        expect(loser).toEqual({
          outcome: 'conflict',
          currentVersion: 2,
          headRevision: winner.view.revision.id,
        })
      }
      expect(await countRows(content, 'revisions', owner.site)).toBe(2)
      expect(await countRows(content, 'revision_tags', owner.site)).toBe(1 + 3)
      expect(await storedTags(content, winner.view.revision.id)).toEqual(winner.view.revision.tags)
      expect(await entryRow(content, entryId)).toMatchObject({
        version: 2,
        head_rev: winner.view.revision.id,
      })
      expect(await storedTags(content, id('rev_a'))).toEqual(['old'])
    },
  )
})

describe('appendRevision with many tags', () => {
  it('saves 20 sections in order, 8 to a statement under the limit of bound values', async () => {
    const { owner, entryId } = await seedDraft('append-sections')
    const { db, prepared } = recordStatements(content)
    const store = sqlStore(db, { clock: fixedClock(T2).clock })

    const view = await saved(
      store.appendRevision(owner.site, {
        entryId,
        expectedVersion: 1,
        translationGroup: null,
        revision: newRevision(owner.actor, { sections: sectionsOfCount(20) }),
      }),
    )

    const stored = await storedSections(content, view.revision.id)
    expect(stored).toHaveLength(20)
    expect(stored[19]).toEqual({
      position: 19,
      id: 'sec_0000000000000019',
      heading: 'Part 19',
      level: 2,
      hash: 'hash-19',
      mdStart: 190,
      mdEnd: 200,
      nodeStart: 19,
      nodeEnd: 20,
    })
    expect(
      prepared
        .filter((query) => query.startsWith('insert into "revision_sections"'))
        .map((query) => placeholders(query)),
    ).toEqual([86, 86, 46])
  })

  it('saves 150 tags, in as many statements as the limit of bound values needs', async () => {
    const { owner, entryId, store } = await seedDraft('append-150')
    const tags = Array.from({ length: 150 }, (_, i) => `tag-${String(i).padStart(3, '0')}`)

    const view = await saved(
      store.appendRevision(owner.site, {
        entryId,
        expectedVersion: 1,
        translationGroup: 'g1',
        revision: newRevision(owner.actor, { tags: tags.toReversed() }),
      }),
    )

    expect(view.revision.tags).toEqual(tags)
    expect(await storedTags(content, view.revision.id)).toEqual(tags)
    expect((await store.findEntryById(owner.site, entryId, 'head'))?.revision.tags).toEqual(tags)
  })
})

describe('appendRevision to a translation group that another entry holds', () => {
  async function seedGroups() {
    const owner = await seedOwner(content, siteKey('append-taken'))
    const id = idFactory()
    await insertEntries(content, owner, [
      { id: id('ent_a'), slug: 'a', translationGroup: 'g1', updatedAt: T1 },
      { id: id('ent_b'), slug: 'b', updatedAt: T1 },
      { id: id('ent_c'), locale: 'es', slug: 'c', translationGroup: 'g2', updatedAt: T1 },
    ])
    return { owner, id, store: sqlStore(content, { clock: fixedClock(T2).clock }) }
  }

  it('answers taken by the holder, and writes nothing: not the revision, not its tags, not the update', async () => {
    const { owner, id, store } = await seedGroups()
    const before = await entryRow(content, id('ent_b'))

    const answer = await store.appendRevision(owner.site, {
      entryId: id('ent_b'),
      expectedVersion: 1,
      translationGroup: 'g1',
      revision: newRevision(owner.actor, { tags: ['x', 'y'] }),
    })

    expect(answer).toEqual({ outcome: 'taken', field: 'translationGroup', by: id('ent_a') })
    expect(await entryRow(content, id('ent_b'))).toEqual(before)
    expect(await countRows(content, 'revisions', owner.site)).toBe(3)
    expect(await countRows(content, 'revision_tags', owner.site)).toBe(0)
  })

  it('lets the entry join the group of an entry in another locale, or a group nobody holds', async () => {
    const { owner, id, store } = await seedGroups()

    await saved(
      store.appendRevision(owner.site, {
        entryId: id('ent_b'),
        expectedVersion: 1,
        translationGroup: 'g2',
        revision: newRevision(owner.actor),
      }),
    )
    await saved(
      store.appendRevision(owner.site, {
        entryId: id('ent_b'),
        expectedVersion: 2,
        translationGroup: 'g3',
        revision: newRevision(owner.actor),
      }),
    )

    expect((await entryRow(content, id('ent_b')))?.translation_group).toBe('g3')
    expect(await store.lookup(owner.site).translations('blog', 'g2')).toHaveLength(1)
  })
})

describe('the optimistic write, as SQL', () => {
  it('is one batch of the revision inserted at the version, its tags and sections inserted where the revision is, a pending review cancelled at the version, and the entry updated at the version, returning it', async () => {
    const { owner, entryId } = await seedDraft('append-sql')
    const { db, prepared, batches } = recordStatements(content)
    const store = sqlStore(db, { clock: fixedClock(T2).clock })

    const answer = await store.appendRevision(owner.site, {
      entryId,
      expectedVersion: 1,
      translationGroup: null,
      revision: newRevision(owner.actor, { tags: ['a', 'b'], sections: sectionsOfCount(1) }),
    })

    expect(answer.outcome).toBe('saved')
    expect(batches).toEqual([5])
    expect(prepared).toEqual([
      'insert into "revisions" ("id", "site_id", "entry_id", "markdown", "frontmatter", "document", "comark_version", "pipeline_version", "word_count", "code_words", "verdict", "actor_kind", "actor_user_id", "actor_token_id", "actor_meta", "changeset_id", "translation_group", "schema_version", "field_hashes", "source_locale", "source_revision_id", "created_at", "updated_at") select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? from "entries" where ("entries"."id" = ? and "entries"."site_id" = ? and "entries"."version" = ?)',
      'insert into "revision_tags" ("id", "site_id", "revision_id", "tag", "created_at", "updated_at") with "t" ("id", "tag") as (values (?, ?), (?, ?)) select "t"."id", ?, ?, "t"."tag", ?, ? from "t" where exists (select 1 from "revisions" where ("revisions"."id" = ? and "revisions"."site_id" = ?))',
      'insert into "revision_sections" ("id", "site_id", "revision_id", "position", "section_id", "heading", "level", "hash", "md_start", "md_end", "node_start", "node_end", "created_at", "updated_at") with "s" ("id", "position", "section_id", "heading", "level", "hash", "md_start", "md_end", "node_start", "node_end") as (values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)) select "s"."id", ?, ?, "s"."position", "s"."section_id", "s"."heading", "s"."level", "s"."hash", "s"."md_start", "s"."md_end", "s"."node_start", "s"."node_end", ?, ? from "s" where exists (select 1 from "revisions" where ("revisions"."id" = ? and "revisions"."site_id" = ?))',
      'update "reviews" set "status" = ?, "updated_at" = ? where ("reviews"."site_id" = ? and "reviews"."status" = ? and "reviews"."id" in (select "review_id" from "review_items" where ("review_items"."site_id" = ? and "review_items"."entry_id" = ? and "review_items"."active" = ?)) and exists (select 1 from "entries" where ("entries"."id" = ? and "entries"."site_id" = ? and "entries"."version" = ?)))',
      'update "entries" set "translation_group" = ?, "version" = "entries"."version" + 1, "head_rev" = ?, "updated_at" = ? where ("entries"."id" = ? and "entries"."site_id" = ? and "entries"."version" = ?) returning "id", "collection", "locale", "slug", "parent_id", "position", "slug_path", "translation_group", "published_translation_group", "status", "version", "head_rev", "published_rev", "published_at", "scheduled_at", "deleted_at", "updated_at"',
    ])
  })

  it('asks one more question, outside the batch, only when the batch changed nothing', async () => {
    const { owner, entryId } = await seedDraft('append-sql-stale')
    const { db, prepared, batches } = recordStatements(content)
    const store = sqlStore(db, { clock: fixedClock(T2).clock })

    const stale = await store.appendRevision(owner.site, {
      entryId,
      expectedVersion: 5,
      translationGroup: null,
      revision: newRevision(owner.actor),
    })

    expect(stale).toMatchObject({ outcome: 'conflict', currentVersion: 1 })
    expect(batches).toEqual([3])
    expect(prepared).toHaveLength(4)
    expect(prepared[3]).toBe(
      'select "version", "head_rev" from "entries" where ("entries"."site_id" = ? and "entries"."id" = ?) limit ?',
    )
  })
})
