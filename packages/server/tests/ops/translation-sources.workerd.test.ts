import { HollwareError } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { agent, ALL_SCOPES, blogPost, warmUpComark } from './support.ts'
import { createPost, newWorld, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const at = (world: World, minute: number) =>
  world.time.set(`2026-10-18T10:${String(minute).padStart(2, '0')}:00.000Z`)

async function sourceOf(world: World, id: string) {
  const found = await world.store.findEntryById(world.tenant.key, id, 'head')
  return found?.revision.translatedFrom
}

async function save(world: World, id: string, title: string, extra: object = {}) {
  const found = await world.store.findEntryById(world.tenant.key, id, 'head')
  return world.agent.updateDraft({
    id,
    version: found?.entry.version ?? 0,
    markdown: blogPost({ title, translationGroup: 'pair' }),
    ...extra,
  })
}

async function headOf(world: World, id: string): Promise<string> {
  const found = await world.store.findEntryById(world.tenant.key, id, 'head')
  return found?.entry.headRevision ?? ''
}

describe('the source of a translation', () => {
  it('is the latest revision of the entry in the default locale, kept by each new revision until another is given', async () => {
    const world = await newWorld(env.DB, 'sources')
    at(world, 0)
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    const first = await headOf(world, source.id)
    at(world, 1)
    const translation = await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    const created = await sourceOf(world, translation.id)
    at(world, 2)
    await save(world, source.id, 'Cambiado')
    const second = await headOf(world, source.id)
    at(world, 3)
    await save(world, translation.id, 'Changed')
    const kept = await sourceOf(world, translation.id)
    at(world, 4)
    const moved = await save(world, translation.id, 'Changed', {
      translatedFrom: { locale: 'es' },
    })
    const latest = await sourceOf(world, translation.id)
    const again = await save(world, translation.id, 'Changed', {
      translatedFrom: { locale: 'es', revision: second },
    })
    const older = await save(world, translation.id, 'Changed', {
      translatedFrom: { locale: 'es', revision: first },
    })

    expect(created).toEqual({ locale: 'es', revisionId: first })
    expect(kept).toEqual({ locale: 'es', revisionId: first })
    expect([moved.outcome, again.outcome, older.outcome]).toEqual(['saved', 'unchanged', 'saved'])
    expect(latest).toEqual({ locale: 'es', revisionId: second })
    expect(await sourceOf(world, translation.id)).toEqual({ locale: 'es', revisionId: first })
    expect(await sourceOf(world, source.id)).toBeNull()
  })

  it('names no revision for a translation written before its source existed, until a revision of it is written after', async () => {
    const world = await newWorld(env.DB, 'sources-first')
    const translation = await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    const before = await sourceOf(world, translation.id)
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    await save(world, translation.id, 'Changed')

    expect(before).toEqual({ locale: 'es', revisionId: null })
    expect(await sourceOf(world, translation.id)).toEqual({
      locale: 'es',
      revisionId: await headOf(world, source.id),
    })
  })

  it('is refused for an entry in the default locale, a locale the group lacks, its own locale and a revision of another entry', async () => {
    const world = await newWorld(env.DB, 'sources-refused')
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    const other = await createPost(world, { slug: 'otro', locale: 'es', group: 'other' })
    const translation = await createPost(world, { slug: 'source', locale: 'en', group: 'pair' })
    const refusal = (asked: object, id = translation.id) =>
      save(world, id, 'Changed', { translatedFrom: asked }).then(
        () => 'saved',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )

    const revision = await headOf(world, other.id)
    expect(
      await Promise.all([
        refusal({ locale: 'en' }, source.id),
        refusal({ locale: 'en' }),
        refusal({ locale: 'es', revision }),
      ]),
    ).toEqual(['invalid_input', 'invalid_input', 'invalid_input'])
    expect(await refusal({ locale: 'fr' })).toBe('unknown_locale')
    expect(await sourceOf(world, translation.id)).toEqual({
      locale: 'es',
      revisionId: await headOf(world, source.id),
    })
  })

  it('is read in a ChangeSet as the ChangeSet has its source', async () => {
    const world = await newWorld(env.DB, 'sources-changeset')
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    const opened = await world.agent.createChangeset({ title: 'Translations' })
    const changeset = opened.changeset?.id ?? ''
    await world.agent.updateDraft({
      id: source.id,
      version: 1,
      changeset,
      markdown: blogPost({ title: 'En el ChangeSet', translationGroup: 'pair' }),
    })
    const translated = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'source',
      changeset,
      markdown: blogPost({ title: 'In the ChangeSet', translationGroup: 'pair' }),
    })
    const inChangeset = (id: string) => world.store.findEntryByIdIn(world.tenant.key, changeset, id)
    const found = await inChangeset(translated.entry?.id ?? '')
    const edited = await inChangeset(source.id)

    expect(found?.revision.translatedFrom).toEqual({
      locale: 'es',
      revisionId: edited?.revision.id,
    })
    expect(edited?.revision.id).not.toBe(await headOf(world, source.id))
  })

  it('is the draft of a published source the ChangeSet only moves', async () => {
    const world = await newWorld(env.DB, 'sources-moved')
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    await world.agent.publish({ id: source.id, version: 1 })
    await save(world, source.id, 'Más nuevo')
    const draft = await headOf(world, source.id)
    const changeset = (await world.agent.createChangeset({ title: 'Moved' })).changeset.id
    const found = await world.store.findEntryById(world.tenant.key, source.id, 'head')
    await world.agent.moveEntry({
      id: source.id,
      version: found?.entry.version ?? 0,
      slug: 'movido',
      changeset,
    })

    const translated = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'source',
      changeset,
      markdown: blogPost({ title: 'In the ChangeSet', translationGroup: 'pair' }),
    })
    const made = await world.store.findEntryByIdIn(
      world.tenant.key,
      changeset,
      translated.entry?.id ?? '',
    )

    expect(made?.revision.translatedFrom).toEqual({ locale: 'es', revisionId: draft })
  })

  it('goes live with the revision a ChangeSet puts live', async () => {
    const world = await newWorld(env.DB, 'sources-activated')
    const source = await createPost(world, { slug: 'origen', locale: 'es', group: 'pair' })
    const changeset = (await world.agent.createChangeset({ title: 'Live' })).changeset.id
    const translated = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'source',
      changeset,
      markdown: blogPost({ title: 'In the ChangeSet', translationGroup: 'pair' }),
    })
    const person = agent(
      world.context({
        principal: {
          kind: 'oauth',
          userId: world.tenant.userId,
          clientId: 'https://hollware.test/admin/oauth-client.json',
          site: world.tenant.key,
          scopes: ALL_SCOPES,
          person: { signIn: 'google', decideWith: null },
        },
      }),
    )
    const review = (await world.agent.requestReview({ changeset })).changesetReview?.id ?? ''
    const read = await world.agent.getChangeset({ id: changeset })
    await person.approveReview({
      id: review,
      seen: {
        generation: read.changeset?.generation ?? 0,
        hash: read.hash ?? '',
        base: read.base ?? { releaseId: null, activationSeq: 0 },
      },
    })
    const activated = await person.activateChangeset({
      id: changeset,
      generation: read.changeset?.generation ?? 0,
    })

    expect(activated.outcome).toBe('activated')
    expect(await sourceOf(world, translated.entry?.id ?? '')).toEqual({
      locale: 'es',
      revisionId: await headOf(world, source.id),
    })
  })
})
