import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { blogPost, warmUpComark } from './support.ts'
import { newWorld, publishPost, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const body = (...parts: readonly string[]) =>
  parts.map((part) => `\n## ${part}\n\nWhat ${part} says.\n`).join('')

async function write(world: World, locale: 'es' | 'en', slug: string, title: string, text: string) {
  const created = await world.agent.createDraft({
    collection: 'blog',
    locale,
    slug,
    markdown: blogPost({ title, translationGroup: 'pair' }, text),
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  return created.entry
}

async function edit(
  world: World,
  id: string,
  title: string,
  text: string,
  extra: { readonly changeset?: string; readonly translatedFrom?: { locale: string } } = {},
) {
  const found =
    extra.changeset === undefined
      ? await world.store.findEntryById(world.tenant.key, id, 'head')
      : await world.store.findEntryByIdIn(world.tenant.key, extra.changeset, id)
  const saved = await world.agent.updateDraft({
    id,
    version: found?.entry.version ?? 0,
    markdown: blogPost({ title, translationGroup: 'pair' }, text),
    ...extra,
  })
  if (saved.entry === undefined) throw new Error(JSON.stringify(saved))
  return saved.entry
}

async function pair(label: string) {
  const world = await newWorld(env.DB, label)
  const created = await write(world, 'es', 'origen', 'Origen', body('Uno', 'Dos'))
  const translation = await write(world, 'en', 'source', 'Source', body('One', 'Two'))
  const source = await publishPost(world, created)
  const sections = async () =>
    (await world.agent.getEntry({ collection: 'blog', locale: 'es', slug: 'origen' })).entry
      ?.sections
  return { world, source, translation, sections }
}

describe('compare_translation', () => {
  it('names the sections and fields its source publishes changed since the revision it was made from', async () => {
    const { world, source, translation, sections } = await pair('compare')
    const [, uno, dos] = (await sections()) ?? []
    await publishPost(
      world,
      await edit(world, source.id, 'Origen nuevo', body('Uno', 'Dos!', 'Tres')),
    )
    const [, , , tres] = (await sections()) ?? []

    const answer = await world.agent.compareTranslation({ id: translation.id })

    expect(answer).toMatchObject({
      outcome: 'ok',
      translation: { id: translation.id, locale: 'en' },
      source: { id: source.id, locale: 'es' },
      aligned: false,
      sections: [
        { id: dos?.id, heading: 'Dos!', change: 'changed' },
        { id: tres?.id, heading: 'Tres', change: 'added' },
      ],
      fields: ['title'],
    })
    expect(answer.source?.from).not.toBe(answer.source?.against)
    expect(uno?.id).not.toBe(dos?.id)
  })

  it('compares against the latest revision of its source with head, and against what it publishes by default', async () => {
    const { world, source, translation } = await pair('compare-head')
    await edit(world, source.id, 'Origen', body('Dos'))

    const published = await world.agent.compareTranslation({ id: translation.id })
    const head = await world.agent.compareTranslation({ id: translation.id, against: 'head' })

    expect([published.aligned, published.sections, published.fields]).toEqual([true, [], []])
    expect([head.aligned, head.sections?.map((section) => section.change), head.fields]).toEqual([
      false,
      ['removed'],
      [],
    ])
  })

  it('is aligned once the translation names the revision its source publishes', async () => {
    const { world, source, translation } = await pair('compare-aligned')
    await publishPost(world, await edit(world, source.id, 'Origen', body('Uno', 'Dos', 'Tres')))
    const behind = await world.agent.compareTranslation({ id: translation.id })
    await edit(world, translation.id, 'Source', body('One', 'Two', 'Three'), {
      translatedFrom: { locale: 'es' },
    })

    const caughtUp = await world.agent.compareTranslation({ id: translation.id })

    expect([behind.aligned, caughtUp.aligned, caughtUp.sections]).toEqual([false, true, []])
    expect(caughtUp.source?.from).toBe(caughtUp.source?.against)
  })

  it('reads the translation and its source as a ChangeSet has them', async () => {
    const { world, source, translation } = await pair('compare-changeset')
    const changeset = (await world.agent.createChangeset({ title: 'Source' })).changeset.id
    await edit(world, source.id, 'Origen', body('Uno!', 'Dos'), { changeset })

    const inChangeset = await world.agent.compareTranslation({ id: translation.id, changeset })
    const outside = await world.agent.compareTranslation({ id: translation.id })

    expect(inChangeset.sections?.map((section) => [section.heading, section.change])).toEqual([
      ['Uno!', 'changed'],
    ])
    expect(outside.aligned).toBe(true)
  })

  it('answers no_source for an entry in the default locale, and not_found for an entry the site lacks', async () => {
    const { world, source } = await pair('compare-none')

    const own = await world.agent.compareTranslation({ id: source.id })
    const missing = await world.agent.compareTranslation({ id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' })

    expect(own).toEqual({
      outcome: 'no_source',
      translation: { id: source.id, locale: 'es', revision: expect.stringMatching(/^rev_/) },
    })
    expect(missing).toEqual({ outcome: 'not_found' })
  })
})
