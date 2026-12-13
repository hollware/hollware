import { collectionSchemaVersion } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { backfillSections } from '../../src/derived/sections.ts'
import { storedSections } from '../db/support.ts'
import { blogPost, warmUpComark } from './support.ts'
import { newWorld, revisionsOf, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const AT = '2026-12-12T12:00:00.000Z'

const SECTION_ID = expect.stringMatching(/^sec_[0-9a-f]{16}$/)

const FIRST =
  'Intro words.\n\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n'

const SECOND =
  '## Beta\n\nBeta text about agents writing drafts.\n\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Gamma\n\nA section of its own.\n'

async function created(world: World, body: string, collection = 'blog') {
  const answer = await world.agent.createDraft({
    collection,
    locale: 'en',
    slug: 'sectioned',
    markdown: collection === 'blog' ? blogPost({}, body) : `---\ntitle: Note\n---\n${body}`,
  })
  if (answer.outcome !== 'saved' || answer.entry === undefined) {
    throw new Error(JSON.stringify(answer))
  }
  const [revision] = await revisionsOf(world.db, answer.entry.id)
  return { answer, id: answer.entry.id, revision: revision?.id ?? '' }
}

async function revisionColumns(world: World, id: string) {
  return world.db
    .prepare('SELECT schema_version, field_hashes FROM revisions WHERE id = ?1')
    .bind(id)
    .first<{ schema_version: string | null; field_hashes: string | null }>()
}

async function headOf(world: World, entryId: string): Promise<string> {
  return (await revisionsOf(world.db, entryId)).at(-1)?.id ?? ''
}

describe('the sections of a draft', () => {
  it('are stored beside its first revision, with the version of its schema and the hash of each field', async () => {
    const world = await newWorld(env.DB, 'sections-create')
    const { answer, revision } = await created(world, FIRST)
    const blog = world.tenant.site.collections.get('blog')
    if (blog === undefined) throw new Error('The site has no blog')

    const ids = answer.sections?.created ?? []
    expect(answer.sections).toEqual({
      kept: [],
      created: [SECTION_ID, SECTION_ID, SECTION_ID],
      deleted: [],
      ambiguous: [],
    })
    expect(await storedSections(world.db, revision)).toEqual([
      {
        position: 0,
        id: ids[0],
        heading: null,
        level: 0,
        hash: '93b8ee5de49513ab613d77bf9548553e45f0e154001473341fb3ce0ea14c09d9',
        mdStart: 156,
        mdEnd: 171,
        nodeStart: 0,
        nodeEnd: 1,
      },
      {
        position: 1,
        id: ids[1],
        heading: 'Alpha',
        level: 2,
        hash: '171260d6ce591bec79e0663e6f5f4dfc3edae973a35053f166cce1128e93d7b1',
        mdStart: 171,
        mdEnd: 220,
        nodeStart: 1,
        nodeEnd: 3,
      },
      {
        position: 2,
        id: ids[2],
        heading: 'Beta',
        level: 2,
        hash: '7b24b9bb25dd2b5c1586eaa9818cec0caf2b3d8d5884d3d0008209bb7f0db05a',
        mdStart: 220,
        mdEnd: 268,
        nodeStart: 3,
        nodeEnd: 5,
      },
    ])
    const columns = await revisionColumns(world, revision)
    expect(columns?.schema_version).toBe(await collectionSchemaVersion(blog))
    expect(JSON.parse(columns?.field_hashes ?? '')).toEqual({
      title: 'eb5a62480ad4e34d2d86d299b952727490a345cdac22028ccec8565b5bd9c115',
      description: '4934ba486c469c18b94834baed35f9bbc13de0d1bdff6fd45d62dcc8b9f6b3fe',
      date: '857dc79ced1b65cc16fe58145aacb1bfd1dc9a95240f3bfac06bd1eb6cf968c5',
      tags: 'ec86dd1518aa855561b072793178860026b36b87b6cb3ef4a1c5f7aeae86ba64',
      translationGroup: 'b7ff5b4e5ce99d57c77aba0a4daf7eee739e1b1ca24dc738f1a7803b59dc110d',
    })
  })

  it('split at the level of their collection', async () => {
    const world = await newWorld(env.DB, 'sections-split')
    const { revision } = await created(world, '# One\n\n## Two\n\nText.\n', 'notes')

    expect(
      (await storedSections(world.db, revision)).map((row) => Reflect.get(Object(row), 'heading')),
    ).toEqual([null, 'One'])
  })

  it('get ids no other entry has, though their headings are the same', async () => {
    const world = await newWorld(env.DB, 'sections-apart')
    const idsOf = async (slug: string) =>
      (
        await world.agent.createDraft({
          collection: 'blog',
          locale: 'en',
          slug,
          markdown: blogPost({ translationGroup: slug }, FIRST),
        })
      ).sections?.created ?? []

    expect(new Set([...(await idsOf('one')), ...(await idsOf('two'))]).size).toBe(6)
  })

  it('are stored and answered for a draft created in a ChangeSet', async () => {
    const world = await newWorld(env.DB, 'sections-changeset')
    const changeset = (await world.agent.createChangeset({ title: 'Sections' })).changeset.id

    const answer = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'in-changeset',
      markdown: blogPost({}, '## Alpha\n\nText.\n'),
      changeset,
    })

    expect(answer.sections).toEqual({
      kept: [],
      created: [SECTION_ID, SECTION_ID],
      deleted: [],
      ambiguous: [],
    })
    const [revision] = await revisionsOf(world.db, answer.entry?.id ?? '')
    expect(
      (await storedSections(world.db, revision?.id ?? '')).map((row) =>
        Reflect.get(Object(row), 'id'),
      ),
    ).toEqual(answer.sections?.created)
  })

  it('keep their ids through a rewrite of the whole file, and the answer says which', async () => {
    const world = await newWorld(env.DB, 'sections-update')
    const first = await created(world, FIRST)
    const [intro, alpha, beta] = first.answer.sections?.created ?? []

    const updated = await world.agent.updateDraft({
      id: first.id,
      version: 1,
      markdown: blogPost({}, SECOND),
    })

    expect(updated.outcome).toBe('saved')
    expect(updated.sections).toEqual({
      kept: [beta, alpha],
      created: [SECTION_ID, SECTION_ID],
      deleted: [intro],
      ambiguous: [],
    })
    const [blank, gamma] = updated.sections?.created ?? []
    expect(
      (await storedSections(world.db, await headOf(world, first.id))).map((row) =>
        Reflect.get(Object(row), 'id'),
      ),
    ).toEqual([blank, beta, alpha, gamma])
  })

  it('are reported by restore_revision as the revision it saves has them', async () => {
    const world = await newWorld(env.DB, 'sections-restore')
    const first = await created(world, FIRST)
    const [, alpha, beta] = first.answer.sections?.created ?? []
    const updated = await world.agent.updateDraft({
      id: first.id,
      version: 1,
      markdown: blogPost({}, SECOND),
    })
    const [blank, gamma] = updated.sections?.created ?? []

    const restored = await world.agent.restoreRevision({
      id: first.id,
      version: 2,
      revision: first.revision,
    })

    expect(restored.sections).toEqual({
      kept: [alpha, beta],
      created: [SECTION_ID],
      deleted: [blank, gamma],
      ambiguous: [],
    })
  })
})

describe('a rewrite that leaves a section about as like two of the sections before', () => {
  const NOTES = '## Note\n\nalpha beta gamma delta\n\n## Note\n\nalpha beta gamma epsilon\n'
  const REWRITTEN = '## Other\n\nUnrelated words here.\n\n## Note\n\nalpha beta gamma zeta\n'

  it('saves nothing with strictSections, and answers ambiguous with what was', async () => {
    const world = await newWorld(env.DB, 'sections-strict')
    const first = await created(world, NOTES)
    const [, one, two] = first.answer.sections?.created ?? []

    const refused = await world.agent.updateDraft({
      id: first.id,
      version: 1,
      markdown: blogPost({}, REWRITTEN),
      strictSections: true,
    })

    expect(refused).toEqual({
      outcome: 'ambiguous',
      sections: {
        kept: [],
        created: [],
        deleted: [],
        ambiguous: [{ index: 2, id: two, rivalIds: [one], rivalIndexes: [] }],
      },
    })
    expect(await revisionsOf(world.db, first.id)).toHaveLength(1)
  })

  it('saves it without strictSections, giving the id to the nearer and reporting the rival', async () => {
    const world = await newWorld(env.DB, 'sections-loose')
    const first = await created(world, NOTES)
    const [blank, one, two] = first.answer.sections?.created ?? []

    const saved = await world.agent.updateDraft({
      id: first.id,
      version: 1,
      markdown: blogPost({}, REWRITTEN),
    })

    expect(saved.outcome).toBe('saved')
    expect(saved.sections).toEqual({
      kept: [blank, two],
      created: [SECTION_ID],
      deleted: [one],
      ambiguous: [{ index: 2, id: two, rivalIds: [one], rivalIndexes: [] }],
    })
  })
})

describe('a rewrite that leaves two new sections about as like one section before', () => {
  it('gives the id to the first and reports the other', async () => {
    const world = await newWorld(env.DB, 'sections-rivals')
    const first = await created(world, '## Note\n\na b c d\n')
    const [blank, note] = first.answer.sections?.created ?? []

    const saved = await world.agent.updateDraft({
      id: first.id,
      version: 1,
      markdown: blogPost({}, '## Note\n\na b c e\n\n## Note\n\na b c f\n'),
    })

    expect(saved.sections).toEqual({
      kept: [blank, note],
      created: [SECTION_ID],
      deleted: [],
      ambiguous: [{ index: 1, id: note, rivalIds: [], rivalIndexes: [2] }],
    })
  })
})

describe('a revision written before Hollware stored sections', () => {
  async function unsectioned(world: World, revision: string) {
    await world.db.batch([
      world.db.prepare('DELETE FROM revision_sections WHERE revision_id = ?1').bind(revision),
      world.db
        .prepare('UPDATE revisions SET schema_version = NULL, field_hashes = NULL WHERE id = ?1')
        .bind(revision),
    ])
  }

  it('lends the next revision the ids the backfill gives it', async () => {
    const world = await newWorld(env.DB, 'sections-before')
    const first = await created(world, FIRST)
    await unsectioned(world, first.revision)

    const updated = await world.agent.updateDraft({
      id: first.id,
      version: 1,
      markdown: blogPost({}, FIRST.replace('drafts.', 'drafts, again.')),
    })
    await backfillSections(world.db, world.tenant.site, AT)

    const kept = updated.sections?.kept ?? []
    expect(kept).toHaveLength(3)
    expect(
      (await storedSections(world.db, first.revision)).map((row) => Reflect.get(Object(row), 'id')),
    ).toEqual(kept)
  })
})
