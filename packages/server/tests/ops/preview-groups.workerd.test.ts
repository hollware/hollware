import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { View } from '../../src/ports.ts'
import { agent, BINDING, blogPost, warmUpComark } from './support.ts'
import { createPost, newWorld, publishPost, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const grouped = (title: string, group: string | null) =>
  blogPost({ title, date: '2026-10-01', tags: '\n  - cloudflare', translationGroup: group })

const previewOf = (world: World, view: View) =>
  agent({ ...world.context({ view, principal: BINDING }), reader: true })

async function pair(label: string) {
  const world = await newWorld(env.DB, label)
  const es = await createPost(world, { slug: 'uno', locale: 'es', group: 'shown' })
  const en = await createPost(world, { slug: 'one', group: 'shown' })
  await publishPost(world, es)
  const shown = await publishPost(world, en)
  const other = await createPost(world, { slug: 'other' })
  return { world, es, en: shown, other }
}

const localesOf = async (reader: ReturnType<typeof agent>, translationGroup: string) => {
  const answer = await reader.getTranslations({ collection: 'blog', translationGroup })
  return [answer.outcome, (answer.entries ?? []).map((entry) => entry.locale)]
}

const targetsOf = async (world: World, entry: string, view: View) =>
  (
    await world.store.menuTargets(
      world.tenant.key,
      { locale: 'es', links: [{ entry, collection: 'blog' }] },
      view,
    )
  ).flatMap((found) => (found.target === null ? [] : [found.target.entry.slug]))

describe('the translation group of a candidate', () => {
  it('is the published one for an entry the preview does not name, whatever its draft says', async () => {
    const { world, en, other } = await pair('groups-entry')
    await world.agent.updateDraft({
      id: en.id,
      version: en.version,
      markdown: grouped('Post one', 'hidden'),
    })
    const view = { entry: other.id }
    const reader = previewOf(world, view)
    const read = await reader.getEntry({ collection: 'blog', locale: 'en', slug: 'one' })

    expect(read.entry?.translationGroup).toBe('shown')
    expect(await localesOf(reader, 'hidden')).toEqual(['not_found', []])
    expect(await localesOf(reader, 'shown')).toEqual(['ok', ['en', 'es']])
    expect(await targetsOf(world, en.id, view)).toEqual(['uno'])
  })

  it('is the one of the draft for the entry the preview names', async () => {
    const { world, en } = await pair('groups-named')
    await world.agent.updateDraft({
      id: en.id,
      version: en.version,
      markdown: grouped('Post one', 'hidden'),
    })
    const view = { entry: en.id }

    expect(await localesOf(previewOf(world, view), 'hidden')).toEqual(['ok', ['en']])
    expect(await targetsOf(world, en.id, view)).toEqual([])
  })

  it.each([
    ['changed', 'moved'],
    ['cleared', null],
  ])('is the one a ChangeSet %s, for its readers and its checks', async (label, group) => {
    const { world, en } = await pair(`groups-${label}`)
    const changeset = (await world.agent.createChangeset({ title: 'Groups' })).changeset.id
    const saved = await world.agent.updateDraft({
      id: en.id,
      version: en.version,
      markdown: grouped('Post one', group),
      changeset,
    })
    const view = { changeset }
    const inside = await world.agent.getEntry({
      collection: 'blog',
      locale: 'en',
      slug: 'one',
      changeset,
    })
    const [found] = await world.store
      .lookup(world.tenant.key, changeset)
      .lookupMany([{ collection: 'blog', locale: 'en', slug: 'one' }])

    expect(saved.outcome).toBe('saved')
    expect(inside.entry?.translationGroup).toBe(group)
    expect(found?.translationGroup).toBe(group)
    expect(await localesOf(previewOf(world, view), 'shown')).toEqual(['ok', ['es']])
    expect(await targetsOf(world, en.id, view)).toEqual([])
  })

  it('is the published one in a ChangeSet that only moves the entry', async () => {
    const { world, en } = await pair('groups-moved')
    const drafted = await world.agent.updateDraft({
      id: en.id,
      version: en.version,
      markdown: grouped('Post one', 'hidden'),
    })
    const changeset = (await world.agent.createChangeset({ title: 'Place' })).changeset.id
    const moved = await world.agent.moveEntry({
      id: en.id,
      version: drafted.entry?.version ?? 0,
      slug: 'first',
      changeset,
    })
    const [found] = await world.store
      .lookup(world.tenant.key, changeset)
      .lookupMany([{ collection: 'blog', locale: 'en', slug: 'first' }])

    expect(moved.outcome).toBe('moved')
    expect(found?.translationGroup).toBe('shown')
    expect(await localesOf(previewOf(world, { changeset }), 'shown')).toEqual(['ok', ['en', 'es']])
  })

  it('leads a menu to the page the ChangeSet puts in the group, before the one published there', async () => {
    const { world, en, other } = await pair('groups-replaced')
    const changeset = (await world.agent.createChangeset({ title: 'Other' })).changeset.id
    const left = await world.agent.updateDraft({
      id: other.id,
      version: other.version,
      markdown: grouped('Post uno', 'left'),
    })
    const created = await world.agent.createDraft({
      collection: 'blog',
      locale: 'es',
      slug: 'zeta',
      markdown: grouped('Post dos', 'shown'),
      changeset,
    })

    expect([left.outcome, created.outcome]).toEqual(['saved', 'saved'])
    expect(await targetsOf(world, en.id, { changeset })).toEqual(['zeta'])
  })
})
