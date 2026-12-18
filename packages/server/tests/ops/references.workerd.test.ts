import { catalogRule, defineCollection, defineConfig, resolveConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { fixedClock } from '../db/support.ts'
import { storeOf } from '../support/store.ts'
import { agent, contextFor, newTenant, warmUpComark } from './support.ts'
import { newWorld, START, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

function withReferences(world: World) {
  const site = world.tenant.site
  const notes = site.collections.get('notes')
  const rule = catalogRule('reference')
  if (notes === undefined || rule === undefined) throw new Error('no notes, or no rule')
  const made = rule.make({ field: 'author', collection: 'notes', locale: 'en' }, 'error')
  const collections = new Map(site.collections)
  collections.set('notes', { ...notes, contracts: [...notes.contracts, made] })
  return agent({ ...world.context(), site: { ...site, collections } })
}

const note = (title: string, author?: string | string[]) =>
  `---\ntitle: ${title}\n${author === undefined ? '' : `author: ${JSON.stringify(author)}\n`}---\n\n${title}.\n`

describe('the reference rule', () => {
  it('refuses a slug that names nothing, and blocks publishing until what it names is published', async () => {
    const world = await newWorld(env.DB, 'references')
    const notes = withReferences(world)
    const ada = await notes.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'ada',
      markdown: note('Ada'),
    })
    const nobody = await notes.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'by-nobody',
      markdown: note('By nobody', 'nobody'),
    })
    const post = await notes.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'by-ada',
      markdown: note('By Ada', ['ada']),
    })

    const blocked = await notes.publish({ id: post.entry?.id ?? '', version: 1 })
    await notes.publish({ id: ada.entry?.id ?? '', version: 1 })
    const published = await notes.publish({ id: post.entry?.id ?? '', version: 1 })

    expect(nobody.verdict?.errors.map((error) => [error.contract, error.path])).toEqual([
      ['reference', '/frontmatter/author'],
    ])
    expect(post.verdict?.errors).toEqual([])
    expect(blocked.outcome).toBe('blocked')
    expect(blocked.verdict?.errors.map((error) => error.message)).toEqual([
      '"author" names "ada" of "notes", which is not published.',
    ])
    expect(published.outcome).toBe('published')
  })

  it('answers the published entries a field names, with get_entry and references', async () => {
    const world = await newWorld(env.DB, 'references-read')
    const notes = withReferences(world)
    for (const slug of ['ada', 'grace', 'draft-only']) {
      const made = await notes.createDraft({
        collection: 'notes',
        locale: 'en',
        slug,
        markdown: note(slug),
      })
      if (slug !== 'draft-only') await notes.publish({ id: made.entry?.id ?? '', version: 1 })
    }
    await notes.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'by-three',
      markdown: note('By three', ['grace', 'draft-only', 'ada']),
    })

    const read = await notes.getEntry({
      collection: 'notes',
      locale: 'en',
      slug: 'by-three',
      references: true,
    })
    const plain = await notes.getEntry({ collection: 'notes', locale: 'en', slug: 'by-three' })

    expect(Object.keys(read.references ?? {})).toEqual(['author'])
    expect(read.references?.['author']?.map((entry) => entry.slug)).toEqual(['grace', 'ada'])
    expect(plain.references).toBeUndefined()
  })
})

async function versionedWriter(label: string, first = '2.x') {
  const owner = await newTenant(env.DB, label)
  const author = catalogRule('reference')?.make({ field: 'author', collection: 'docs' }, 'error')
  if (author === undefined) throw new Error('no reference rule')
  const schema = z.looseObject({ title: z.string().min(1) })
  const docs = defineCollection({
    schema,
    routes: { en: '/docs/:contentVersion/:slug/', es: '/es/docs/:contentVersion/:slug/' },
    contracts: [author],
  })
  const { clock } = fixedClock(START)
  const within = (stable: string) => {
    const site = resolveConfig(
      defineConfig({
        sites: {
          [owner.key]: {
            locales: ['en', 'es'],
            defaultLocale: 'en',
            collections: {
              notes: defineCollection({
                schema,
                routes: { en: '/notes/:slug/', es: '/es/notes/:slug/' },
                contracts: [author],
              }),
              docs,
              'docs@2': docs,
              'docs@3': docs,
            },
            contentVersions: {
              docs: {
                next: 4,
                aliases: { stable },
                versions: {
                  docs: { key: '1.x', order: 1 },
                  'docs@2': { key: '2.x', order: 2 },
                  'docs@3': { key: '3.x', order: 3 },
                },
              },
            },
          },
        },
      }),
    ).sites.get(owner.key)
    if (site === undefined) throw new Error('no site')
    const writer = agent(contextFor({ ...owner, site }, storeOf(env.DB, clock), { clock }))
    const draft = (collection: string, slug: string, author?: string, locale = 'en') =>
      writer.createDraft({ collection, locale, slug, markdown: note(slug, author) })
    const publish = async (collection: string, slug: string, author?: string, locale = 'en') => {
      const id = (await draft(collection, slug, author, locale)).entry?.id ?? ''
      return { id, outcome: (await writer.publish({ id, version: 1 })).outcome }
    }
    return { writer, draft, publish }
  }
  return { ...within(first), within }
}

describe('a reference to a collection with versions', () => {
  it('reads the default version, or from a page of the collection its own version', async () => {
    const { draft, publish } = await versionedWriter('references-versions')
    await publish('docs', 'one')
    await publish('docs@2', 'two')
    await publish('docs@3', 'three')

    const refusals = []
    for (const collection of ['notes', 'docs@3']) {
      for (const named of ['one', 'two', 'three']) {
        const { verdict } = await draft(collection, `${named}-named`, named)
        refusals.push([collection, named, verdict?.errors.map(({ message }) => message)])
      }
    }

    const missing = (slug: string) => [
      `"author" names "${slug}", and "docs" has no entry "${slug}" in en.`,
    ]
    expect(refusals).toEqual([
      ['notes', 'one', missing('one')],
      ['notes', 'two', []],
      ['notes', 'three', missing('three')],
      ['docs@3', 'one', missing('one')],
      ['docs@3', 'two', missing('two')],
      ['docs@3', 'three', []],
    ])
  })

  it('keeps the page it names published, and lets the same slug of another version go', async () => {
    const { writer, publish } = await versionedWriter('references-versions-kept')
    const first = await publish('docs', 'ada')
    const second = await publish('docs@2', 'ada')
    await publish('notes', 'by-ada', 'ada')

    const other = await writer.unpublish({ id: first.id })
    const named = await writer.unpublish({ id: second.id })

    expect([other.outcome, named.outcome]).toEqual(['unpublished', 'blocked'])
    expect(named.referrers?.map(({ entry }) => entry.slug)).toEqual(['by-ada'])
  })
  it('lets a page of another locale go when the reference was broken before', async () => {
    const before = await versionedWriter('references-versions-locale', '1.x')
    await before.publish('docs', 'ada')
    await before.publish('notes', 'by-ada', 'ada')
    const { writer, publish } = before.within('2.x')
    const spanish = await publish('docs@2', 'ada', undefined, 'es')

    expect((await writer.unpublish({ id: spanish.id })).outcome).toBe('unpublished')

    const again = await publish('docs@2', 'eva', undefined, 'es')
    await publish('notes', 'by-eva', 'eva', 'es')
    expect((await writer.unpublish({ id: again.id })).outcome).toBe('blocked')
  })
  it('names the page of the default version that moved while a ChangeSet waited', async () => {
    const { writer, publish } = await versionedWriter('references-versions-moved')
    const ada = await publish('docs@2', 'ada')
    const by = await publish('notes', 'by-ada')
    const opened = await writer.createChangeset({ title: 'Reword' })
    const changeset = opened.changeset?.id ?? ''
    const markdown = note('by-ada')
    await writer.updateDraft({
      id: by.id,
      version: 2,
      markdown: note('by-ada', 'ada'),
      changeset,
    })
    const theirs = await writer.updateDraft({
      id: by.id,
      version: 2,
      markdown: `${markdown}\nMore.\n`,
    })
    await writer.publish({ id: by.id, version: theirs.entry?.version ?? 0 })
    await writer.moveEntry({ id: ada.id, version: 2, slug: 'lovelace' })

    const rebased = await writer.rebaseChangeset({ id: changeset })

    expect(rebased.conflicts?.flatMap(({ conflicts }) => conflicts)).toEqual([
      {
        kind: 'dependency',
        id: 'field:author:ada',
        reason: 'moved',
        target: { collection: 'docs@2', locale: 'en', slug: 'ada' },
        section: null,
        field: 'author',
        path: 'lovelace',
      },
    ])
  })
})
