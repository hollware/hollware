import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { connect } from '../../src/db/d1.ts'
import type { Semantic } from '../../src/ports.ts'
import { refreshRelated, syncEntryVectors } from '../../src/semantic/index-entry.ts'
import { agent, BINDING, blogPost, warmUpComark } from '../ops/support.ts'
import { newWorld, type World } from '../ops/world.ts'
import { fakeSemantic } from './fakes.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const POSTS = {
  jazz: { title: 'Jazz', body: '\nJazz quizzes, a jazzy prize.\n' },
  buzz: { title: 'Buzz', body: '\nBuzz, fuzz and a quiz.\n' },
  moon: { title: 'Moon', body: '\nMoon on the moor, a moody noon.\n' },
  notes: {
    title: 'Notes',
    body: '\nMoon on the moor.\n\n## Jazz\n\nJazz quizzes, a jazzy prize.\n',
  },
} as const

async function publish(world: World, slug: keyof typeof POSTS): Promise<string> {
  const { title, body } = POSTS[slug]
  const markdown = (group: string) =>
    blogPost({ title, description: title, translationGroup: group }, body)
  const created = await world.agent.createDraft({
    collection: 'blog',
    locale: 'en',
    slug,
    markdown: markdown(slug),
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  await world.agent.createDraft({
    collection: 'blog',
    locale: 'es',
    slug: `${slug}-es`,
    markdown: markdown(slug),
  })
  const published = await world.agent.publish({ id: created.entry.id, version: 1 })
  if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
  return created.entry.id
}

async function indexed(label: string, slugs: readonly (keyof typeof POSTS)[]) {
  const world = await newWorld(env.DB, label)
  const { semantic, index } = fakeSemantic()
  const ids: Record<string, string> = {}
  for (const slug of slugs) ids[slug] = await publish(world, slug)
  for (const slug of slugs) {
    await syncEntryVectors(connect(world.db), semantic, {
      site: world.tenant.key,
      entryId: ids[slug] ?? '',
      now: '2026-10-15T12:00:00.000Z',
    })
  }
  const reader = (with_: Semantic | null) =>
    agent({ ...world.context({ view: 'published', principal: BINDING }), semantic: with_ })
  return { world, ids, semantic, index, reader }
}

const slugsOf = (answer: { results: readonly { entry: { slug: string } }[] }) =>
  answer.results.map((result) => result.entry.slug)

describe('search by meaning', () => {
  it('counts the pieces of a page once toward the limit', async () => {
    const { reader, semantic } = await indexed('semantic-distinct', ['notes', 'moon'])
    const answer = await reader(semantic).search({
      query: 'jazz notes',
      mode: 'semantic',
      limit: 2,
    })
    expect(slugsOf(answer)).toEqual(['notes', 'moon'])
  })

  it('finds what full text cannot, with the start of the closest piece', async () => {
    const { reader, semantic } = await indexed('semantic-find', ['moon', 'jazz'])
    const site = reader(semantic)

    const meaning = await site.search({ query: 'fizz buzz jazz', mode: 'semantic' })
    const words = await site.search({ query: 'fizz buzz jazz', mode: 'fulltext' })

    expect(meaning.mode).toBe('semantic')
    expect(slugsOf(meaning)).toEqual(['jazz', 'moon'])
    expect(meaning.results[0]?.snippet).toBe('Jazz Jazz Jazz quizzes, a jazzy prize.')
    expect([words.mode, slugsOf(words)]).toEqual(['fulltext', []])
  })

  it('counts an entry once, by its closest piece', async () => {
    const { reader, semantic } = await indexed('semantic-pieces', ['notes'])

    const answer = await reader(semantic).search({ query: 'jazz quiz', mode: 'semantic' })

    expect(slugsOf(answer)).toEqual(['notes'])
    expect(answer.results[0]?.snippet).toBe('Jazz Jazz quizzes, a jazzy prize.')
  })

  it('leaves out an entry unpublished since its vectors were made, and keeps to the locale', async () => {
    const { world, ids, reader, semantic } = await indexed('semantic-unpublished', ['moon', 'jazz'])
    await world.agent.unpublish({ id: ids['jazz'] ?? '' })
    const site = reader(semantic)

    const answer = await site.search({ query: 'fizz buzz jazz', mode: 'semantic' })
    const spanish = await site.search({ query: 'jazz', mode: 'semantic', locale: 'es' })

    expect(slugsOf(answer)).toEqual(['moon'])
    expect(slugsOf(spanish)).toEqual([])
  })

  it('keeps to a locale and the ones it falls back to, for a site', async () => {
    const { world, semantic, index } = await indexed('semantic-fallback', ['jazz', 'moon'])
    for (const [id, vector] of index.vectors) {
      if (vector.metadata.excerpt.includes('Moon')) {
        index.vectors.set(id, { ...vector, metadata: { ...vector.metadata, locale: 'fr' } })
      }
    }
    const site = agent({
      ...world.context({ view: 'published', principal: BINDING }),
      site: { ...world.tenant.site, localeFallbacks: new Map([['es', ['en']]]) },
      reader: true,
      semantic,
    })

    const falling = await site.search({ query: 'jazz moon', mode: 'semantic', locale: 'es' })
    const alone = await site.search({
      query: 'jazz moon',
      mode: 'semantic',
      locale: 'es',
      fallback: false,
    })

    expect([slugsOf(falling), slugsOf(alone)]).toEqual([['jazz'], []])
  })

  it('asks the index for as many entries as a search by meaning shows, twenty at most, and for twenty in hybrid', async () => {
    const { reader, semantic } = await indexed('semantic-asked', ['moon', 'jazz'])
    const asked: number[] = []
    const counted: Semantic = {
      ...semantic,
      index: {
        ...semantic.index,
        query: async (values, options) => {
          asked.push(options.topK)
          return semantic.index.query(values, options)
        },
      },
    }

    await reader(counted).search({ query: 'jazz', mode: 'semantic', limit: 1 })
    await reader(counted).search({ query: 'jazz', mode: 'semantic', limit: 50 })
    await reader(counted).search({ query: 'jazz', limit: 1 })

    expect(asked).toEqual([1, 20, 20])
  })

  it('merges both in hybrid: the words found keep their snippet, and meaning adds the rest', async () => {
    const { reader, semantic } = await indexed('semantic-hybrid', ['jazz', 'moon'])

    const answer = await reader(semantic).search({ query: 'moon' })

    expect(answer.mode).toBe('hybrid')
    expect(slugsOf(answer)).toEqual(['moon', 'jazz'])
    expect(answer.results[0]?.snippet).toBe('[Moon] on the moor, a moody noon.')
    expect(answer.results[1]?.snippet).toBe('Jazz Jazz Jazz quizzes, a jazzy prize.')
  })

  it('is full text, and says so, when the deployment has no semantic search', async () => {
    const { reader } = await indexed('semantic-absent', ['jazz', 'moon'])

    const answer = await reader(null).search({ query: 'fizz buzz jazz', mode: 'semantic' })

    expect([answer.mode, slugsOf(answer)]).toEqual(['fulltext', []])
  })
})

describe('related entries', () => {
  it('are the published entries closest to one, closest first, only when asked', async () => {
    const { world, ids, reader, semantic } = await indexed('related', ['moon', 'buzz', 'jazz'])
    const site = reader(semantic)
    const ref = { collection: 'blog', locale: 'en', slug: 'jazz' } as const

    const asked = await site.getEntry({ ...ref, related: true })
    const plain = await site.getEntry(ref)
    await world.agent.unpublish({ id: ids['buzz'] ?? '' })
    const after = await site.getEntry({ ...ref, related: true })
    const without = await reader(null).getEntry({ ...ref, related: true })

    expect(asked.related?.map((entry) => entry.slug)).toEqual(['buzz', 'moon'])
    expect(plain).not.toHaveProperty('related')
    expect(after.related?.map((entry) => entry.slug)).toEqual(['moon'])
    expect(without.related).toEqual([])
  })
})

describe('the refresh of related entries', () => {
  it('finds them again when they were empty for ten minutes, or are a day old', async () => {
    const { world, reader, semantic } = await indexed('related-refresh', ['jazz', 'buzz', 'moon'])
    const site = reader(semantic)
    const db = connect(world.db)
    const at = (time: string) => refreshRelated(db, semantic, { site: world.tenant.key, now: time })
    const jazzRelated = async () =>
      (
        await site.getEntry({ collection: 'blog', locale: 'en', slug: 'jazz', related: true })
      ).related?.map((entry) => entry.slug)
    const before = await jazzRelated()

    const early = await at('2026-10-15T12:09:00.000Z')
    const retried = await at('2026-10-15T12:11:00.000Z')
    const after = await jazzRelated()
    const fresh = await at('2026-10-15T12:12:00.000Z')
    const daily = await at('2026-10-16T12:12:00.000Z')

    expect([before, early, retried, after, fresh, daily]).toEqual([
      [],
      0,
      1,
      ['buzz', 'moon'],
      0,
      3,
    ])
  })
})

describe('passages', () => {
  it('answer the section that matched, by meaning and by words, with its heading', async () => {
    const { reader, semantic } = await indexed('passages', ['moon', 'notes'])
    const site = reader(semantic)

    const meaning = await site.search({ query: 'zazz quiz', mode: 'semantic', passages: true })
    const words = await site.search({ query: 'quizzes', mode: 'fulltext', passages: true })
    const plain = await site.search({ query: 'quizzes', mode: 'fulltext' })

    const notes = meaning.results.find((result) => result.entry.slug === 'notes')
    expect(notes?.passage).toEqual({
      heading: 'Jazz',
      text: 'Jazz quizzes, a jazzy prize.',
      url: null,
    })
    expect(words.results.map((result) => result.passage?.heading)).toEqual(['Jazz'])
    expect(plain.results.map((result) => result.passage)).toEqual([undefined])
  })

  it('leave out what matches by meaning less than minScore', async () => {
    const { reader, semantic } = await indexed('passages-min', ['moon', 'jazz'])
    const site = reader(semantic)

    const all = await site.search({ query: 'jazz', mode: 'semantic' })
    const best = all.results[0]?.score ?? 0
    const strict = await site.search({ query: 'jazz', mode: 'semantic', minScore: best })
    const none = await site.search({ query: 'jazz', mode: 'semantic', minScore: 1 })

    expect(slugsOf(all)).toEqual(['jazz', 'moon'])
    expect(slugsOf(strict)).toEqual(['jazz'])
    expect(none.results).toEqual([])
  })
})
