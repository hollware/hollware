import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { reparseRevisions } from '../../src/derived/reparse.ts'
import { agent, blogPost, warmUpComark } from './support.ts'
import { newWorld, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const INTRO = '\nIntro words before any heading.\n\n'

const INSTALL =
  '## Install\n\n```sh\n## not a heading\nnpx hollware dev\n```\n\n### Deeper\n\nA deep heading stays in its section.\n\n#### Deepest\n\nStill inside.\n\n'

const CALLOUT = '## Callout\n\n::callout{type="tip"}\nKeep the slug short.\n::\n\nThe end.\n'

const BODY = `${INTRO}${INSTALL}${CALLOUT}`

const KEY = { collection: 'blog', locale: 'en', slug: 'partial' } as const

const TITLE = 'eb5a62480ad4e34d2d86d299b952727490a345cdac22028ccec8565b5bd9c115'

async function drafted(world: World) {
  const answer = await world.agent.createDraft({
    ...KEY,
    markdown: blogPost({ translationGroup: 'partial' }, BODY),
  })
  if (answer.outcome !== 'saved' || answer.entry === undefined) {
    throw new Error(JSON.stringify(answer))
  }
  const [intro = '', install = '', callout = ''] = answer.sections?.created ?? []
  return { id: answer.entry.id, version: answer.entry.version, intro, install, callout }
}

const tagsOf = (nodes: readonly unknown[] | undefined) =>
  nodes?.map((node) => (Array.isArray(node) ? node[0] : typeof node))

describe('get_entry with outline', () => {
  it('gives the sections of the body, deep headings and code inside theirs, and no body', async () => {
    const world = await newWorld(env.DB, 'partial-outline')
    const { intro, install, callout } = await drafted(world)

    const read = await world.agent.getEntry({
      ...KEY,
      outline: true,
      formats: ['markdown', 'html'],
    })

    expect(
      read.entry?.sections?.map(({ id, heading, level, anchor }) => [id, heading, level, anchor]),
    ).toEqual([
      [intro, null, 0, null],
      [install, 'Install', 2, 'install'],
      [callout, 'Callout', 2, 'callout'],
    ])
    expect([read.entry?.markdown, read.entry?.document, read.entry?.html]).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })

  it('gives the anchor of each heading as the html names it, a repeated heading too, and none before the first', async () => {
    const world = await newWorld(env.DB, 'partial-anchors')
    await world.agent.createDraft({
      ...KEY,
      markdown: blogPost(
        { translationGroup: 'partial' },
        '### Note\n\nZero.\n\n## Café\n\nOne.\n\n## Café\n\nTwo.\n',
      ),
    })

    const outline = await world.agent.getEntry({ ...KEY, outline: true })
    const second = outline.entry?.sections?.[2]?.id ?? ''
    const one = await world.agent.getEntry({ ...KEY, sections: [second], formats: ['html'] })

    expect([outline.entry?.sections?.map(({ anchor }) => anchor), one.entry?.html]).toEqual([
      [null, 'café', 'café-1'],
      '<h2 id="café-1">Café</h2>\n<p>Two.</p>',
    ])
  })

  it('cannot go with sections', async () => {
    const world = await newWorld(env.DB, 'partial-outline-sections')
    const { install } = await drafted(world)

    await expect(
      world.agent.getEntry({ ...KEY, outline: true, sections: [install] }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('get_entry with sections', () => {
  it('slices the Markdown and the document of one section, its code, deep headings and html included', async () => {
    const world = await newWorld(env.DB, 'partial-one')
    const { install } = await drafted(world)

    const read = await world.agent.getEntry({
      ...KEY,
      sections: [install],
      formats: ['markdown', 'document', 'html'],
    })

    expect(read.entry?.markdown).toBe(INSTALL)
    expect(tagsOf(read.entry?.document?.nodes)).toEqual(['h2', 'pre', 'h3', 'p', 'h4', 'p'])
    expect(read.entry?.html).toContain('<h3 id="deeper">Deeper</h3>')
    expect(read.entry?.html).not.toContain('Intro words')
    expect(read.entry?.html).not.toContain('Keep the slug short')
    expect(read.entry?.sections?.map(({ id }) => id)).toEqual([install])
  })

  it('answers the sections asked for in the order of the body, a component and the intro included', async () => {
    const world = await newWorld(env.DB, 'partial-two')
    const { intro, callout } = await drafted(world)

    const read = await world.agent.getEntry({
      ...KEY,
      sections: [callout, intro],
      formats: ['markdown', 'document'],
    })

    expect(read.entry?.markdown).toBe(`${INTRO}${CALLOUT}`)
    expect(tagsOf(read.entry?.document?.nodes)).toEqual(['p', 'h2', 'callout', 'p'])
    expect(read.entry?.sections?.map(({ id }) => id)).toEqual([intro, callout])
  })

  it('answers unknown_section with the ids the revision has for an id it has not', async () => {
    const world = await newWorld(env.DB, 'partial-unknown')
    const { intro, install, callout } = await drafted(world)

    await expect(
      world.agent.getEntry({ ...KEY, sections: [install, 'sec_00000000000000ff'] }),
    ).rejects.toMatchObject({
      code: 'unknown_section',
      message: `The revision read has no section sec_00000000000000ff: its sections are ${intro}, ${install}, ${callout}.`,
    })
  })

  it('answers unavailable for a revision Hollware has not sectioned yet, and reads it whole', async () => {
    const world = await newWorld(env.DB, 'partial-unsectioned')
    const { id, install } = await drafted(world)
    await world.db
      .prepare('UPDATE revisions SET schema_version = NULL WHERE entry_id = ?1')
      .bind(id)
      .run()

    await expect(world.agent.getEntry({ ...KEY, sections: [install] })).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect((await world.agent.getEntry(KEY)).entry?.markdown).toBe(
      blogPost({ translationGroup: 'partial' }, BODY),
    )
  })
})

describe('get_entry with fields', () => {
  it('answers those fields and their hashes, and the body without the frontmatter', async () => {
    const world = await newWorld(env.DB, 'partial-fields')
    await drafted(world)

    const read = await world.agent.getEntry({ ...KEY, fields: ['title', 'missing'] })

    expect(read.entry?.frontmatter).toEqual({ title: 'Edge caching guide' })
    expect(read.entry?.fieldHashes).toEqual({ title: TITLE })
    expect(read.entry?.markdown).toBe(BODY)
  })
})

describe('get_entry of what a site reads', () => {
  it('names the release the site publishes and the schema version, and sections only when asked', async () => {
    const world = await newWorld(env.DB, 'partial-site')
    const { id, version, install } = await drafted(world)
    await world.agent.createDraft({
      ...KEY,
      locale: 'es',
      markdown: blogPost({ translationGroup: 'partial' }),
    })
    expect((await world.agent.publish({ id, version })).outcome).toBe('published')
    const site = agent({ ...world.context({ view: 'published' }), reader: true })

    const before = await site.getEntry(KEY)
    await world.db
      .prepare("UPDATE sites SET release_id = 'rel_01KC0000000000000000000000' WHERE id = ?1")
      .bind(world.tenant.key)
      .run()
    const whole = await site.getEntry(KEY)
    const one = await site.getEntry({ ...KEY, sections: [install] })
    const outline = await site.getEntry({ ...KEY, outline: true })
    const fields = await site.getEntry({ ...KEY, fields: ['title'] })

    expect(before.release).toBeNull()
    expect(whole.release).toBe('rel_01KC0000000000000000000000')
    expect(whole.entry?.schemaVersion).toMatch(/^[0-9a-f]{64}$/)
    expect([
      whole.entry?.sections,
      whole.entry?.fieldHashes,
      one.entry?.fieldHashes,
      fields.entry?.sections,
      fields.entry?.frontmatter,
    ]).toEqual([undefined, undefined, undefined, undefined, { title: 'Edge caching guide' }])
    expect(one.entry?.markdown).toBe(INSTALL)
    expect(one.entry?.sections?.map(({ heading }) => heading)).toEqual(['Install'])
    expect(outline.entry?.sections?.map(({ heading }) => heading)).toEqual([
      null,
      'Install',
      'Callout',
    ])
  })

  it('names no release in a read of the latest revision, and one in a read of what is published', async () => {
    const world = await newWorld(env.DB, 'partial-head')
    const { id, version } = await drafted(world)
    await world.agent.createDraft({
      ...KEY,
      locale: 'es',
      markdown: blogPost({ translationGroup: 'partial' }),
    })
    await world.agent.publish({ id, version })

    expect([
      'release' in (await world.agent.getEntry(KEY)),
      (await world.agent.getEntry({ ...KEY, published: true })).release,
    ]).toEqual([false, null])
  })

  it('reads no sections for a site that reads the entry whole', async () => {
    const world = await newWorld(env.DB, 'partial-whole')
    const { id, version } = await drafted(world)
    await world.agent.createDraft({
      ...KEY,
      locale: 'es',
      markdown: blogPost({ translationGroup: 'partial' }),
    })
    await world.agent.publish({ id, version })
    const unsectioned = {
      ...world.store,
      unitsOf: () => Promise.reject(new Error('a whole read reads no sections')),
    }
    const site = agent({ ...world.context({ view: 'published' }, unsectioned), reader: true })

    expect((await site.getEntry(KEY)).entry?.markdown).toBe(
      blogPost({ translationGroup: 'partial' }, BODY),
    )
  })
})

describe('the reparse of the cron', () => {
  const rangesOf = async (world: World, id: string) =>
    (
      await world.db
        .prepare(
          `SELECT s.node_start AS nodeStart, s.node_end AS nodeEnd FROM revision_sections AS s
            JOIN revisions AS r ON r.id = s.revision_id WHERE r.entry_id = ?1 ORDER BY s.position`,
        )
        .bind(id)
        .all<{ nodeStart: number; nodeEnd: number }>()
    ).results

  const age = (world: World, id: string, sections: string) =>
    world.db.batch([
      world.db.prepare("UPDATE revisions SET pipeline_version = '1' WHERE entry_id = ?1").bind(id),
      world.db
        .prepare(
          `UPDATE revision_sections SET ${sections}
            WHERE revision_id IN (SELECT id FROM revisions WHERE entry_id = ?1)`,
        )
        .bind(id),
    ])

  it('moves the node ranges of the sections to the document it parses again', async () => {
    const world = await newWorld(env.DB, 'partial-reparse')
    const { id, install } = await drafted(world)
    const fresh = await rangesOf(world, id)
    await age(world, id, 'node_start = node_start + 7, node_end = node_end + 7')

    await reparseRevisions(world.db, world.tenant.site, '2026-10-18T12:00:00.000Z', () => {})

    expect(fresh).toEqual([
      { nodeStart: 0, nodeEnd: 1 },
      { nodeStart: 1, nodeEnd: 7 },
      { nodeStart: 7, nodeEnd: 10 },
    ])
    expect(await rangesOf(world, id)).toEqual(fresh)
    expect((await world.agent.getEntry({ ...KEY, sections: [install] })).entry?.markdown).toBe(
      INSTALL,
    )
  })

  it('leaves to the backfill a revision whose sections it would cut elsewhere', async () => {
    const world = await newWorld(env.DB, 'partial-reparse-cut')
    const { id } = await drafted(world)
    await age(world, id, 'md_end = md_end - 1')

    await reparseRevisions(world.db, world.tenant.site, '2026-10-18T12:00:00.000Z', () => {})

    expect(await rangesOf(world, id)).toEqual([])
    expect(
      await world.db
        .prepare('SELECT schema_version FROM revisions WHERE entry_id = ?1')
        .bind(id)
        .first('schema_version'),
    ).toBeNull()
  })
})
