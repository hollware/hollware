import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { blogPost, warmUpComark } from './support.ts'
import { createPost, newWorld, publishPost, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const at = (world: World, minute: number) =>
  world.time.set(`2026-10-18T10:${String(minute).padStart(2, '0')}:00.000Z`)

async function edit(world: World, id: string, title: string, extra: object = {}) {
  const found = await world.store.findEntryById(world.tenant.key, id, 'head')
  const saved = await world.agent.updateDraft({
    id,
    version: found?.entry.version ?? 0,
    markdown: blogPost({ title, translationGroup: 'pair' }),
    ...extra,
  })
  if (saved.outcome !== 'saved' || saved.entry === undefined) {
    throw new Error(JSON.stringify(saved))
  }
  return saved.entry
}

const flags = async (world: World) =>
  Object.fromEntries(
    (await world.agent.listEntries({ collection: 'blog' })).entries.map((entry) => [
      entry.locale,
      entry.translationOutdated,
    ]),
  )

describe('an outdated translation', () => {
  it('is one whose source publishes other sections or fields than the revision it was made from, until it names the one published', async () => {
    const world = await newWorld(env.DB, 'outdated')
    at(world, 0)
    const created = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    at(world, 1)
    const translation = await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    const source = await publishPost(world, created)
    const fresh = await flags(world)
    at(world, 2)
    const drafted = await edit(world, source.id, 'Cambiado')
    const whileDrafted = await flags(world)
    at(world, 3)
    await publishPost(world, drafted)
    const behind = await flags(world)
    const read = await world.agent.getEntry({ collection: 'blog', locale: 'en', slug: 'source' })
    const group = await world.agent.getTranslations({
      collection: 'blog',
      translationGroup: 'pair',
    })
    at(world, 4)
    await edit(world, translation.id, 'Changed')
    const stillBehind = await flags(world)
    at(world, 5)
    await edit(world, translation.id, 'Changed', { translatedFrom: { locale: 'es' } })
    const caughtUp = await flags(world)

    expect([fresh, whileDrafted, behind, stillBehind, caughtUp]).toEqual([
      { es: undefined, en: false },
      { es: undefined, en: false },
      { es: undefined, en: true },
      { es: undefined, en: true },
      { es: undefined, en: false },
    ])
    expect(read.entry?.translationOutdated).toBe(true)
    expect(group.entries?.find((entry) => entry.locale === 'en')?.translationOutdated).toBe(true)
  })

  it('is not one whose source publishes another revision with the same sections and fields', async () => {
    const world = await newWorld(env.DB, 'outdated-same')
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    const original =
      (await world.store.findEntryById(world.tenant.key, source.id, 'head'))?.revision.markdown ??
      ''
    await edit(world, source.id, 'Cambiado')
    const found = await world.store.findEntryById(world.tenant.key, source.id, 'head')
    const restored = await world.agent.updateDraft({
      id: source.id,
      version: found?.entry.version ?? 0,
      markdown: original,
    })
    if (restored.entry === undefined) throw new Error(JSON.stringify(restored))
    await publishPost(world, restored.entry)

    expect(await flags(world)).toEqual({ es: undefined, en: false })
  })

  it('is read by a site against what the source publishes', async () => {
    const world = await newWorld(env.DB, 'outdated-reader')
    const created = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    const translation = await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    const source = await publishPost(world, created)
    await publishPost(world, translation)
    const read = async () =>
      (await world.reader.getEntry({ collection: 'blog', locale: 'en', slug: 'source' })).entry
        ?.translationOutdated
    const before = await read()
    const drafted = await edit(world, source.id, 'Cambiado')
    const whileDrafted = await read()
    await publishPost(world, drafted)

    expect([before, whileDrafted, await read()]).toEqual([false, false, true])
  })

  it('is one written before its source existed, once its source publishes', async () => {
    const world = await newWorld(env.DB, 'outdated-first')
    at(world, 0)
    await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    at(world, 1)
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    const before = await flags(world)
    at(world, 2)
    await publishPost(world, await edit(world, source.id, 'Cambiado'))

    expect([before, await flags(world)]).toEqual([
      { es: undefined, en: false },
      { es: undefined, en: true },
    ])
  })
})
