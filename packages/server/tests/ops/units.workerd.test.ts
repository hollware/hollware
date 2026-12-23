import { firstSectionIds, newId, type ResolvedSite } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { agent, blogPost, warmUpComark } from './support.ts'
import { interleaved, newWorld, revisionsOf, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const BODY =
  'Intro words.\n\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n'

const FRONTMATTER =
  '---\ntitle: Edge caching guide\ndescription: How to cache at the edge.\ndate: 2026-10-01\ntags:\n  - cloudflare\n  - cms\ntranslationGroup: edge-caching-guide\n---\n'

const INTRO = '93b8ee5de49513ab613d77bf9548553e45f0e154001473341fb3ce0ea14c09d9'
const BARE_INTRO = '7924dadaa8f426ea02ddd1e1c6d3977a59fa85b379abe9e9a79747ee12268933'
const ALPHA = '171260d6ce591bec79e0663e6f5f4dfc3edae973a35053f166cce1128e93d7b1'
const BETA = '7b24b9bb25dd2b5c1586eaa9818cec0caf2b3d8d5884d3d0008209bb7f0db05a'
const TITLE = 'eb5a62480ad4e34d2d86d299b952727490a345cdac22028ccec8565b5bd9c115'
const STALE = '0'.repeat(64)
const NO_SECTION = 'sec_00000000000000ff'

const KEY = { collection: 'blog', locale: 'en', slug: 'units' } as const

async function drafted(world: World, body = BODY) {
  const answer = await world.agent.createDraft({ ...KEY, markdown: blogPost({}, body) })
  if (answer.outcome !== 'saved' || answer.entry === undefined) {
    throw new Error(JSON.stringify(answer))
  }
  const [intro = '', alpha = '', beta = ''] = answer.sections?.created ?? []
  return { id: answer.entry.id, intro, alpha, beta }
}

const TIGHT = `${FRONTMATTER}## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n`

const SPACED = `${FRONTMATTER}\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n`

async function storedAs(world: World, markdown: string) {
  const { id } = await drafted(
    world,
    '\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n',
  )
  const revision = newId('rev')
  await world.db
    .prepare(
      `INSERT INTO revisions (id, site_id, entry_id, markdown, frontmatter, document, comark_version, pipeline_version,
        word_count, code_words, verdict, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at)
      SELECT ?3, site_id, entry_id, ?4, frontmatter, document, comark_version, pipeline_version,
        word_count, code_words, verdict, actor_kind, actor_user_id, actor_token_id, actor_meta, created_at, updated_at
      FROM revisions WHERE site_id = ?1 AND entry_id = ?2`,
    )
    .bind(world.tenant.key, id, revision, markdown)
    .run()
  await world.db
    .prepare('UPDATE entries SET head_rev = ?3 WHERE site_id = ?1 AND id = ?2')
    .bind(world.tenant.key, id, revision)
    .run()
  const [alpha = '', beta = ''] = firstSectionIds(id, [{ heading: 'Alpha' }, { heading: 'Beta' }])
  return { id, alpha, beta }
}

async function countOf(world: World, id: string): Promise<number> {
  return (await revisionsOf(world.db, id)).length
}

describe('get_entry, to an agent', () => {
  it('gives the id, heading, level, anchor and hash of each section, the hash of each field and the version of the schema', async () => {
    const world = await newWorld(env.DB, 'units-read')
    const { intro, alpha, beta } = await drafted(world)
    const blog = world.tenant.site.collections.get('blog')
    if (blog === undefined) throw new Error('The site has no blog')

    const read = await world.agent.getEntry(KEY)

    expect(read.entry?.sections).toEqual([
      { id: intro, heading: null, level: 0, anchor: null, hash: INTRO },
      { id: alpha, heading: 'Alpha', level: 2, anchor: 'alpha', hash: ALPHA },
      { id: beta, heading: 'Beta', level: 2, anchor: 'beta', hash: BETA },
    ])
    expect(read.entry?.fieldHashes).toEqual({
      title: TITLE,
      description: '4934ba486c469c18b94834baed35f9bbc13de0d1bdff6fd45d62dcc8b9f6b3fe',
      date: '857dc79ced1b65cc16fe58145aacb1bfd1dc9a95240f3bfac06bd1eb6cf968c5',
      tags: 'ec86dd1518aa855561b072793178860026b36b87b6cb3ef4a1c5f7aeae86ba64',
      translationGroup: 'b7ff5b4e5ce99d57c77aba0a4daf7eee739e1b1ca24dc738f1a7803b59dc110d',
    })
    expect(read.entry?.schemaVersion).toBe(
      'ded1a2941961c22f65e6abd6afc0df4a9988d406fd5cfc4d7876104a57664d5a',
    )
  })

  it('gives none of them to a site, nor for a revision Hollware has not sectioned yet', async () => {
    const world = await newWorld(env.DB, 'units-read-none')
    const { id } = await drafted(world)
    const site = agent({ ...world.context(), reader: true })

    const forSite = (await site.getEntry(KEY)).entry
    await world.db
      .prepare('UPDATE revisions SET schema_version = NULL WHERE entry_id = ?1')
      .bind(id)
      .run()
    const unsectioned = (await world.agent.getEntry(KEY)).entry

    for (const entry of [forSite, unsectioned]) {
      expect([entry?.sections, entry?.fieldHashes, entry?.schemaVersion]).toEqual([
        undefined,
        undefined,
        undefined,
      ])
    }
  })
})

describe('update_section', () => {
  it('replaces one section, which keeps its id, and saves the whole file as update_draft does', async () => {
    const world = await newWorld(env.DB, 'units-update')
    const { id, intro, alpha, beta } = await drafted(world)

    const answer = await world.agent.updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha, again\nNew alpha text.',
    })

    expect(answer).toMatchObject({
      outcome: 'saved',
      entry: { version: 2 },
      markdown: `${FRONTMATTER}\nIntro words.\n\n## Alpha, again\n\nNew alpha text.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
      sections: { kept: [intro, alpha, beta], created: [], deleted: [], ambiguous: [] },
    })
    expect((await world.agent.getEntry(KEY)).entry?.sections?.map((one) => one.heading)).toEqual([
      null,
      'Alpha, again',
      'Beta',
    ])
  })

  it('goes through after another agent changed another section, and answers conflict with the stale one after a change of its own', async () => {
    const world = await newWorld(env.DB, 'units-parallel')
    const { id, alpha, beta } = await drafted(world)

    const first = await world.agent.updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\nThe first agent wrote this.\n',
    })
    const second = await world.agent.updateSection({
      id,
      section: beta,
      hash: BETA,
      markdown: '## Beta\n\nThe second agent wrote this.\n',
    })
    const late = await world.agent.updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\nA third agent read it before.\n',
    })

    expect([first.outcome, second.outcome, second.entry?.version]).toEqual(['saved', 'saved', 3])
    expect(second.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Alpha\n\nThe first agent wrote this.\n\n## Beta\n\nThe second agent wrote this.\n`,
    )
    expect(late).toEqual({
      outcome: 'conflict',
      conflict: {
        currentVersion: 3,
        headRevision: (await revisionsOf(world.db, id)).at(-1)?.id,
        stale: [alpha],
      },
    })
    expect(await countOf(world, id)).toBe(3)
  })

  it('answers conflict for a section the entry no longer has, and not_found for no entry', async () => {
    const world = await newWorld(env.DB, 'units-gone')
    const { id } = await drafted(world)

    const gone = await world.agent.updateSection({
      id,
      section: NO_SECTION,
      hash: ALPHA,
      markdown: '## Alpha\n\nText.\n',
    })
    const none = await world.agent.updateSection({
      id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      section: NO_SECTION,
      hash: ALPHA,
      markdown: '## Alpha\n\nText.\n',
    })

    expect(gone.conflict?.stale).toEqual([NO_SECTION])
    expect(none).toEqual({ outcome: 'not_found' })
  })

  it('refuses Markdown that is not one section in its place, and saves nothing', async () => {
    const world = await newWorld(env.DB, 'units-shape')
    const { id, alpha, beta } = await drafted(world)

    for (const markdown of [
      'Text with no heading.\n',
      '## Alpha\n\nText.\n\n## Another\n\nMore.\n',
      '### Alpha\n\nA heading too deep to start a section.\n',
      'Text that would join the section before.\n\n## Gamma\n\nA section of its own.\n',
    ]) {
      await expect(
        world.agent.updateSection({ id, section: alpha, hash: ALPHA, markdown }),
      ).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(
      world.agent.updateSection({
        id,
        section: beta,
        hash: BETA,
        markdown: '## Beta\n\nText.\n\n## Extra\n\nA second section.\n',
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await countOf(world, id)).toBe(1)
  })

  it('clears the text above the first heading, and the sections after it keep their ids', async () => {
    for (const [name, markdown] of [
      ['units-clear-newline', '\n'],
      ['units-clear-spaces', '  \n'],
    ] as const) {
      const world = await newWorld(env.DB, name)
      const { id, intro, alpha, beta } = await drafted(world)
      const answer = await world.agent.updateSection({ id, section: intro, hash: INTRO, markdown })

      expect(answer).toMatchObject({
        outcome: 'saved',
        markdown: `${FRONTMATTER}\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
        sections: { kept: [intro, alpha, beta], created: [], deleted: [], ambiguous: [] },
      })
    }
  })

  it('clears the text above the first heading of a file with no frontmatter, and the sections after it keep their ids', async () => {
    const world = await newWorld(env.DB, 'units-clear-bare')
    const created = await world.agent.createDraft({ ...KEY, markdown: BODY })
    const [intro = '', alpha = '', beta = ''] = created.sections?.created ?? []

    const answer = await world.agent.updateSection({
      id: created.entry?.id ?? '',
      section: intro,
      hash: BARE_INTRO,
      markdown: '\n',
    })

    expect(answer).toMatchObject({
      outcome: 'saved',
      markdown:
        '## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n',
      sections: { kept: [alpha, beta], created: [], deleted: [intro], ambiguous: [] },
    })
  })

  it('puts a section first, or moves one there, after the text above the first heading was cleared', async () => {
    const world = await newWorld(env.DB, 'units-cleared-first')
    const { id, intro, alpha, beta } = await drafted(world)
    await world.agent.updateSection({ id, section: intro, hash: INTRO, markdown: '\n' })

    const inserted = await world.agent.insertSection({
      id,
      after: null,
      markdown: '## Zero\n\nFirst.\n',
    })
    const moved = await world.agent.moveSection({ id, section: beta, hash: BETA, after: null })

    const [zero = ''] = inserted.sections?.created ?? []
    expect(inserted.sections).toEqual({
      kept: [intro, alpha, beta],
      created: [expect.stringMatching(/^sec_/)],
      deleted: [],
      ambiguous: [],
    })
    expect(moved.markdown).toBe(
      `${FRONTMATTER}\n## Beta\n\nBeta text about agents writing drafts.\n\n## Zero\n\nFirst.\n\n## Alpha\n\nAlpha text about caching at the edge.\n`,
    )
    expect(moved.sections?.kept).toEqual([intro, beta, zero, alpha])
  })

  it('keeps a blank line after it, so the next heading is never swallowed by what ends it', async () => {
    const world = await newWorld(env.DB, 'units-html')
    const { id, alpha } = await drafted(world)

    const answer = await world.agent.updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\n<div>\nBlock.\n</div>',
    })

    expect(answer.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Alpha\n\n<div>\nBlock.\n</div>\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
  })

  it('tries again when a change of another part lands between its read and its write', async () => {
    const world = await newWorld(env.DB, 'units-race')
    const { id, alpha, beta } = await drafted(world)
    let raced = false
    const store = interleaved(world.store, 'appendRevision', async () => {
      if (raced) return
      raced = true
      await world.agent.updateSection({
        id,
        section: beta,
        hash: BETA,
        markdown: '## Beta\n\nWritten meanwhile.\n',
      })
    })

    const answer = await agent(world.context({}, store)).updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\nWritten after.\n',
    })

    expect(answer.entry?.version).toBe(3)
    expect(answer.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Alpha\n\nWritten after.\n\n## Beta\n\nWritten meanwhile.\n`,
    )
  })

  it('works inside a ChangeSet, and the site keeps what it has', async () => {
    const world = await newWorld(env.DB, 'units-changeset')
    const { id, alpha } = await drafted(world)
    const changeset = (await world.agent.createChangeset({ title: 'Sections' })).changeset.id

    const answer = await world.agent.updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\nIn the ChangeSet.\n',
      changeset,
    })

    expect(answer.outcome).toBe('saved')
    expect((await world.agent.getEntry(KEY)).entry?.markdown).toBe(`${FRONTMATTER}\n${BODY}`)
    expect((await world.agent.getEntry({ ...KEY, changeset })).entry?.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Alpha\n\nIn the ChangeSet.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
  })

  it('leaves its receipt, and a retry with its key answers what the first answered', async () => {
    const world = await newWorld(env.DB, 'units-receipt')
    const { id, alpha } = await drafted(world)
    const withReceipts = agent(world.context({ receipts: true }))
    const change = {
      idempotencyKey: 'alpha-once',
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\nOnce.\n',
    }

    const first = await withReceipts.updateSection(change)
    const again = await withReceipts.updateSection(change)

    expect([first.receipt?.replayed, again.receipt?.replayed]).toEqual([false, true])
    expect(again.receipt?.id).toBe(first.receipt?.id)
    expect(await countOf(world, id)).toBe(2)
  })

  it('names the sections of a revision Hollware has not sectioned yet by the ids the backfill gives them', async () => {
    const world = await newWorld(env.DB, 'units-unsectioned')
    const { id } = await drafted(world)
    await world.db
      .prepare('UPDATE revisions SET schema_version = NULL WHERE entry_id = ?1')
      .bind(id)
      .run()
    const ids = firstSectionIds(id, [{ heading: null }, { heading: 'Alpha' }, { heading: 'Beta' }])

    const answer = await world.agent.updateSection({
      id,
      section: ids[1] ?? '',
      hash: ALPHA,
      markdown: '## Alpha\n\nBefore the backfill.\n',
    })

    expect(answer.sections?.kept).toEqual(ids)
  })
})

describe('insert_section', () => {
  it('puts a section with a new id after the one named, or first after the text above the first heading', async () => {
    const world = await newWorld(env.DB, 'units-insert')
    const { id, intro, alpha, beta } = await drafted(world)

    const after = await world.agent.insertSection({
      id,
      after: alpha,
      markdown: '## Gamma\n\nBetween.\n',
    })
    const first = await world.agent.insertSection({
      id,
      after: null,
      markdown: '## Zero\n\nFirst.\n',
    })

    const [gamma = ''] = after.sections?.created ?? []
    expect(after.sections).toEqual({
      kept: [intro, alpha, beta],
      created: [expect.stringMatching(/^sec_/)],
      deleted: [],
      ambiguous: [],
    })
    expect(first.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Zero\n\nFirst.\n\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Gamma\n\nBetween.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
    expect(first.sections?.kept).toEqual([intro, alpha, gamma, beta])
  })

  it('starts the body of an entry that has none', async () => {
    const world = await newWorld(env.DB, 'units-insert-empty')
    const { id } = await drafted(world, '')

    const answer = await world.agent.insertSection({
      id,
      after: null,
      markdown: '## Only\n\nThe whole body.\n',
    })

    expect(answer.markdown).toBe(`${FRONTMATTER}\n## Only\n\nThe whole body.\n`)
    expect(answer.sections).toEqual({
      kept: [],
      created: [expect.stringMatching(/^sec_/), expect.stringMatching(/^sec_/)],
      deleted: [],
      ambiguous: [],
    })
  })

  it('puts a section first in a body that starts with a heading', async () => {
    const world = await newWorld(env.DB, 'units-insert-heading')
    const { id } = await drafted(world, '## Alpha\n\nAlpha text.\n')

    const answer = await world.agent.insertSection({
      id,
      after: null,
      markdown: '## Zero\n\nFirst.\n',
    })

    expect(answer.markdown).toBe(`${FRONTMATTER}\n## Zero\n\nFirst.\n\n## Alpha\n\nAlpha text.\n`)
    expect([answer.sections?.kept.length, answer.sections?.created.length]).toEqual([2, 1])
  })

  it('refuses text above the heading of a section that starts an empty body', async () => {
    const world = await newWorld(env.DB, 'units-insert-empty-text')
    const { id } = await drafted(world, '')

    await expect(
      world.agent.insertSection({ id, after: null, markdown: 'Words.\n\n## Only\n\nBody.\n' }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('refuses a section with no text, first or after another, and saves nothing', async () => {
    const world = await newWorld(env.DB, 'units-insert-blank')
    const { id, alpha } = await storedAs(world, TIGHT)

    for (const after of [null, alpha]) {
      await expect(
        world.agent.insertSection({ id, after, markdown: '  \n' }),
      ).rejects.toMatchObject({ code: 'invalid_input' })
    }
    expect(await countOf(world, id)).toBe(2)
  })

  it('answers conflict when the section to put it after is gone', async () => {
    const world = await newWorld(env.DB, 'units-insert-gone')
    const { id } = await drafted(world)

    const answer = await world.agent.insertSection({
      id,
      after: NO_SECTION,
      markdown: '## Gamma\n\nText.\n',
    })

    expect(answer.conflict?.stale).toEqual([NO_SECTION])
    expect(await countOf(world, id)).toBe(1)
  })
})

describe('move_section', () => {
  it('moves a section, which keeps its id and every other its own', async () => {
    const world = await newWorld(env.DB, 'units-move')
    const { id, intro, alpha, beta } = await drafted(world)

    const answer = await world.agent.moveSection({ id, section: beta, hash: BETA, after: null })

    expect(answer.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Beta\n\nBeta text about agents writing drafts.\n\n## Alpha\n\nAlpha text about caching at the edge.\n`,
    )
    expect(answer.sections?.kept).toEqual([intro, beta, alpha])
  })

  it('answers conflict for a stale hash or a gone anchor, and refuses a section after itself', async () => {
    const world = await newWorld(env.DB, 'units-move-refused')
    const { id, alpha, beta } = await drafted(world)

    const stale = await world.agent.moveSection({ id, section: beta, hash: STALE, after: null })
    const gone = await world.agent.moveSection({ id, section: beta, hash: BETA, after: NO_SECTION })

    expect([stale.conflict?.stale, gone.conflict?.stale]).toEqual([[beta], [NO_SECTION]])
    await expect(
      world.agent.moveSection({ id, section: alpha, hash: ALPHA, after: alpha }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await countOf(world, id)).toBe(1)
  })
})

describe('delete_section', () => {
  it('takes one section out, and the others keep their ids', async () => {
    const world = await newWorld(env.DB, 'units-delete')
    const { id, intro, alpha, beta } = await drafted(world)

    const answer = await world.agent.deleteSection({ id, section: alpha, hash: ALPHA })
    const stale = await world.agent.deleteSection({ id, section: beta, hash: ALPHA })

    expect(answer.markdown).toBe(
      `${FRONTMATTER}\nIntro words.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
    expect(answer.sections).toEqual({
      kept: [intro, beta],
      created: [],
      deleted: [alpha],
      ambiguous: [],
    })
    expect(stale.conflict?.stale).toEqual([beta])
  })
})

describe('a revision stored with its first heading right after the frontmatter', () => {
  it('takes a change of one section, which the formatter saves with a blank intro', async () => {
    const world = await newWorld(env.DB, 'units-tight-update')
    const { id, alpha, beta } = await storedAs(world, TIGHT)

    const answer = await world.agent.updateSection({
      id,
      section: alpha,
      hash: ALPHA,
      markdown: '## Alpha\n\nNew alpha text.\n',
    })

    expect(answer).toMatchObject({
      outcome: 'saved',
      markdown: SPACED.replace('Alpha text about caching at the edge.', 'New alpha text.'),
      sections: {
        kept: [alpha, beta],
        created: [expect.stringMatching(/^sec_/)],
        deleted: [],
        ambiguous: [],
      },
    })
  })

  it('takes a section put first', async () => {
    const world = await newWorld(env.DB, 'units-tight-insert')
    const { id, alpha, beta } = await storedAs(world, TIGHT)

    const first = await world.agent.insertSection({
      id,
      after: null,
      markdown: '## Zero\n\nFirst.\n',
    })

    expect(first.markdown).toBe(
      `${FRONTMATTER}\n## Zero\n\nFirst.\n\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
    expect(first.sections?.kept).toEqual([alpha, beta])
    expect(first.sections?.created).toHaveLength(2)
  })

  it('takes a section put after another', async () => {
    const world = await newWorld(env.DB, 'units-tight-after')
    const { id, alpha, beta } = await storedAs(world, TIGHT)

    const answer = await world.agent.insertSection({
      id,
      after: alpha,
      markdown: '## Gamma\n\nBetween.\n',
    })

    expect(answer.markdown).toBe(
      `${FRONTMATTER}\n## Alpha\n\nAlpha text about caching at the edge.\n\n## Gamma\n\nBetween.\n\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
    expect(answer.sections?.kept).toEqual([alpha, beta])
  })

  it('moves a section first', async () => {
    const world = await newWorld(env.DB, 'units-tight-move')
    const { id, alpha, beta } = await storedAs(world, TIGHT)

    const answer = await world.agent.moveSection({ id, section: beta, hash: BETA, after: null })

    expect(answer.markdown).toBe(
      `${FRONTMATTER}\n## Beta\n\nBeta text about agents writing drafts.\n\n## Alpha\n\nAlpha text about caching at the edge.\n`,
    )
    expect(answer.sections?.kept).toEqual([beta, alpha])
  })

  it('takes a section out', async () => {
    const world = await newWorld(env.DB, 'units-tight-delete')
    const { id, alpha, beta } = await storedAs(world, TIGHT)

    const answer = await world.agent.deleteSection({ id, section: alpha, hash: ALPHA })

    expect(answer.markdown).toBe(
      `${FRONTMATTER}\n## Beta\n\nBeta text about agents writing drafts.\n`,
    )
    expect([answer.sections?.kept, answer.sections?.deleted]).toEqual([[beta], [alpha]])
  })
})

describe('update_fields', () => {
  it('changes, adds and takes away only the fields named, and leaves the body and its sections', async () => {
    const world = await newWorld(env.DB, 'units-fields')
    const { id, intro, alpha, beta } = await drafted(world)

    const changed = await world.agent.updateFields({
      id,
      fields: {
        title: { hash: TITLE, value: 'Caching: at the edge' },
        seoTitle: { hash: null, value: 'Edge caching' },
      },
    })
    const seo = (await world.agent.getEntry(KEY)).entry?.fieldHashes?.['seoTitle'] ?? ''
    const removed = await world.agent.updateFields({ id, fields: { seoTitle: { hash: seo } } })

    expect(changed.markdown).toBe(
      `---\ntitle: 'Caching: at the edge'\ndescription: How to cache at the edge.\ndate: 2026-10-01\ntags:\n  - cloudflare\n  - cms\ntranslationGroup: edge-caching-guide\nseoTitle: Edge caching\n---\n\n${BODY}`,
    )
    expect(changed.sections?.kept).toEqual([intro, alpha, beta])
    expect(removed.markdown).toBe(
      `---\ntitle: 'Caching: at the edge'\ndescription: How to cache at the edge.\ndate: 2026-10-01\ntags:\n  - cloudflare\n  - cms\ntranslationGroup: edge-caching-guide\n---\n\n${BODY}`,
    )
  })

  it('answers conflict with every stale field, and saves nothing', async () => {
    const world = await newWorld(env.DB, 'units-fields-stale')
    const { id } = await drafted(world)

    const answer = await world.agent.updateFields({
      id,
      fields: {
        title: { hash: STALE, value: 'Mine' },
        description: { hash: null, value: 'Not new.' },
        seoTitle: { hash: STALE, value: 'Not there.' },
      },
    })

    expect(answer.conflict?.stale).toEqual(['title', 'description', 'seoTitle'])
    expect(await countOf(world, id)).toBe(1)
  })

  it('refuses a field Hollware fills', async () => {
    const world = await newWorld(env.DB, 'units-fields-automatic')
    const { id } = await drafted(world)
    const site: ResolvedSite = world.tenant.site
    const blog = site.collections.get('blog')
    if (blog === undefined) throw new Error('The site has no blog')
    const date = blog.fields['date']
    if (date === undefined) throw new Error('The blog has no date')
    const collections = new Map(site.collections)
    collections.set('blog', {
      ...blog,
      fields: { ...blog.fields, date: { ...date, automatic: true } },
    })

    await expect(
      agent({ ...world.context(), site: { ...site, collections } }).updateFields({
        id,
        fields: { date: { hash: null, value: '2026-12-13' } },
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await countOf(world, id)).toBe(1)
  })

  it('reads the hashes of a revision Hollware has not sectioned yet from its frontmatter', async () => {
    const world = await newWorld(env.DB, 'units-fields-unsectioned')
    const { id } = await drafted(world)
    await world.db
      .prepare('UPDATE revisions SET schema_version = NULL WHERE entry_id = ?1')
      .bind(id)
      .run()

    const answer = await world.agent.updateFields({
      id,
      fields: { title: { hash: TITLE, value: 'Before the backfill' } },
    })

    expect(answer.outcome).toBe('saved')
  })
})
