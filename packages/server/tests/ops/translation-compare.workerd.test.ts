import { defineCollection, defineConfig, resolveConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { agent, blogPost, contextFor, warmUpComark } from './support.ts'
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

  it('compares against what its source will publish once scheduled, and against nothing once it is off the site', async () => {
    const { world, source, translation } = await pair('compare-scheduled')
    const changeset = (await world.agent.createChangeset({ title: 'Later' })).changeset.id
    const outdated = () =>
      Promise.all(
        [undefined, changeset].map(async (within) => {
          const read = await world.agent.getEntry({
            collection: 'blog',
            locale: 'en',
            slug: 'source',
            ...(within === undefined ? {} : { changeset: within }),
          })
          return read.entry?.translationOutdated
        }),
      )
    await edit(world, source.id, 'Origen nuevo', body('Uno', 'Dos'))
    const head = (await world.store.findEntryById(world.tenant.key, source.id, 'head'))?.revision
    const off = await world.agent.unpublish({ id: source.id })
    const version = off.entry?.version ?? 0
    const unpublished = await world.agent.compareTranslation({ id: translation.id })
    const whileOff = await outdated()
    await world.agent.publish({ id: source.id, version, publishAt: '2099-01-01T00:00:00.000Z' })
    const scheduled = await world.agent.compareTranslation({ id: translation.id })

    expect([unpublished.source?.against, unpublished.aligned, whileOff]).toEqual([
      null,
      true,
      [false, false],
    ])
    expect([scheduled.source?.against, scheduled.fields, await outdated()]).toEqual([
      head?.id,
      ['title'],
      [true, true],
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

describe('get_changeset', () => {
  it('lists with each entry the translations of it, outdated once the ChangeSet goes live, until the ChangeSet brings them up to date', async () => {
    const { world, source, translation } = await pair('changeset-translations')
    await publishPost(world, translation)
    const changeset = (await world.agent.createChangeset({ title: 'Source' })).changeset.id
    await edit(world, source.id, 'Origen', body('Uno!', 'Dos'), { changeset })
    const translationsOf = async () =>
      Object.fromEntries(
        ((await world.agent.getChangeset({ id: changeset })).items ?? []).map((item) => [
          item.entry.locale,
          item.translations,
        ]),
      )
    const behind = await translationsOf()
    const flagOf = async (changesetOf?: string) =>
      (
        await world.agent.getEntry({
          collection: 'blog',
          locale: 'en',
          slug: 'source',
          ...(changesetOf === undefined ? {} : { changeset: changesetOf }),
        })
      ).entry?.translationOutdated
    const flags = [await flagOf(changeset), await flagOf()]
    await edit(world, translation.id, 'Source', body('One!', 'Two'), {
      changeset,
      translatedFrom: { locale: 'es' },
    })
    const caughtUp = await translationsOf()
    const whole = await world.agent.getChangeset({ id: changeset, item: source.id })

    expect(behind).toEqual({
      es: [{ entryId: translation.id, locale: 'en', outdated: true }],
    })
    expect(caughtUp).toEqual({
      es: [{ entryId: translation.id, locale: 'en', outdated: false }],
      en: [],
    })
    expect(whole.items?.[0]?.translations).toEqual(caughtUp['es'])
    expect(flags).toEqual([true, false])
    expect(await flagOf(changeset)).toBe(false)
  })
})

describe('the translations get_changeset lists with an entry', () => {
  it('are only the ones made from it, whatever locale they are in', async () => {
    const world = await newWorld(env.DB, 'changeset-chain')
    const site = resolveConfig(
      defineConfig({
        sites: {
          [world.tenant.key]: {
            locales: ['es', 'en', 'fr'],
            defaultLocale: 'es',
            collections: {
              blog: defineCollection({
                schema: z.looseObject({ title: z.string(), group: z.string() }),
                routes: { es: '/blog/:slug/', en: '/en/blog/:slug/', fr: '/fr/blog/:slug/' },
                translations: { groupBy: 'group' },
              }),
            },
          },
        },
      }),
    ).sites.get(world.tenant.key)
    if (site === undefined) throw new Error('no site')
    const writer = agent(contextFor({ ...world.tenant, site }, world.store, world.time))
    const page = (title: string) =>
      `---\ntitle: ${title}\ngroup: chain\n---\n\nWhat ${title} says.\n`
    const create = async (locale: string, from?: string) => {
      const created = await writer.createDraft({
        collection: 'blog',
        locale,
        slug: `page-${locale}`,
        markdown: page(locale),
        ...(from === undefined ? {} : { translatedFrom: { locale: from } }),
      })
      if (created.entry === undefined) throw new Error(JSON.stringify(created))
      return created.entry
    }
    const es = await create('es')
    const en = await create('en')
    const fr = await create('fr', 'en')
    for (const entry of [es, en, fr]) await writer.publish({ id: entry.id, version: 1 })
    const changeset = (await writer.createChangeset({ title: 'Chain' })).changeset.id
    for (const entry of [es, en]) {
      await writer.updateDraft({
        id: entry.id,
        version: 2,
        markdown: page(`${entry.locale} again`),
        changeset,
      })
    }

    const items = (await writer.getChangeset({ id: changeset })).items ?? []

    expect(Object.fromEntries(items.map((item) => [item.entry.locale, item.translations]))).toEqual(
      {
        es: [{ entryId: en.id, locale: 'en', outdated: true }],
        en: [{ entryId: fr.id, locale: 'fr', outdated: true }],
      },
    )
  })
})
