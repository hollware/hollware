import { defineCollection } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const pages = defineCollection({
  schema: z.looseObject({ title: z.string(), group: z.string() }),
  routes: { es: '/:slug/', en: '/en/:slug/' },
  translations: { groupBy: 'group' },
})

const inGroup = (group: string) => `---\ntitle: One\ngroup: ${group}\n---\n\nText.\n`

async function lastEvent(site: string) {
  const row = await routed(env.DB, site)
    .prepare('SELECT payload FROM outbox WHERE site_id = ?1 ORDER BY rowid DESC LIMIT 1')
    .bind(site)
    .first<{ payload: string }>()
  const { kind, entry, cacheTags } = JSON.parse(row?.payload ?? '{}')
  return [
    kind,
    entry.translationGroup,
    cacheTags.filter((tag: string) => tag.startsWith('group:')).toSorted(),
  ]
}

async function published(label: string) {
  const world = await newHelp(label, undefined, undefined, { pages })
  const created = await world.writer.createDraft({
    collection: 'pages',
    locale: 'en',
    slug: 'one',
    markdown: inGroup('a'),
  })
  const entry = created.entry
  if (entry === undefined) throw new Error(JSON.stringify(created))
  const last = () => lastEvent(world.tenant.key)
  const publish = async ({ id, version }: { id: string; version: number }) => {
    const answer = await world.writer.publish({ id, version })
    if (answer.outcome !== 'published') throw new Error(JSON.stringify(answer))
  }
  await publish(entry)
  const write = async (group: string, changeset?: string) => {
    const ref = { collection: 'pages', locale: 'en', slug: 'one' }
    const held = await world.writer.getEntry({
      ...ref,
      ...(changeset === undefined ? {} : { changeset }),
    })
    const saved = await world.writer.updateDraft({
      id: entry.id,
      version: held.entry?.version ?? 0,
      markdown: inGroup(group),
      ...(changeset === undefined ? {} : { changeset }),
    })
    if (saved.entry === undefined) throw new Error(JSON.stringify(saved))
    return saved.entry
  }
  const open = async () => (await world.writer.createChangeset({ title: 'Groups' })).changeset.id
  const goLive = async (changeset: string) => {
    const asked = await world.writer.requestReview({ changeset })
    const { generation } = await world.seen(changeset)
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(changeset),
    })
    const activated = await world.approver.activateChangeset({ id: changeset, generation })
    if (activated.release === undefined) throw new Error(JSON.stringify(activated))
    return activated.release.id
  }
  return { world, last, publish, entry, write, open, goLive }
}

describe('the translation group of an event', () => {
  it('is the one readers see after it, and its tags name the one they saw before too', async () => {
    const { last, publish, write } = await published('event-groups-publish')
    const first = await last()
    await publish(await write('b'))

    expect(first).toEqual(['entry.published', 'a', ['group:pages:a']])
    expect(await last()).toEqual(['entry.published', 'b', ['group:pages:a', 'group:pages:b']])
  })

  it('is the published one when the entry moves or is unpublished, whatever its draft says', async () => {
    const { world, last, entry, write } = await published('event-groups-draft')
    const draft = await write('b')
    await world.writer.moveEntry({ id: entry.id, version: draft.version, slug: 'first' })
    const moved = await last()
    await world.writer.unpublish({ id: entry.id })

    expect(moved).toEqual(['entry.published', 'a', ['group:pages:a']])
    expect(await last()).toEqual(['entry.unpublished', 'a', ['group:pages:a']])
  })

  it('is the one a ChangeSet puts live, and back the one a rollback restores', async () => {
    const { world, last, write, open, goLive } = await published('event-groups-changeset')
    const first = await open()
    await world.writer.createDraft({
      collection: 'pages',
      locale: 'en',
      slug: 'two',
      markdown: inGroup('two'),
      changeset: first,
    })
    const release = await goLive(first)
    const changeset = await open()
    await write('b', changeset)
    await goLive(changeset)
    const activated = await last()
    const rolled = await world.approver.rollbackRelease({ id: release, seen: await world.base() })

    expect(activated).toEqual(['entry.published', 'b', ['group:pages:a', 'group:pages:b']])
    expect(rolled.outcome).toBe('rolled_back')
    expect(await last()).toEqual(['entry.published', 'a', ['group:pages:a', 'group:pages:b']])
  })

  it('is the published one when a ChangeSet regroups the entry and then unpublishes it', async () => {
    const { world, last, entry, write, open, goLive } = await published('event-groups-retired')
    const changeset = await open()
    await write('b', changeset)
    await world.writer.unpublish({ id: entry.id, changeset })
    const inside = await world.writer.getEntry({
      collection: 'pages',
      locale: 'en',
      slug: 'one',
      changeset,
    })
    const [found] = await world.plain
      .lookup(world.tenant.key, changeset)
      .lookupMany([{ collection: 'pages', locale: 'en', slug: 'one' }])
    await goLive(changeset)
    const after = await world.plain.findEntryById(world.tenant.key, entry.id, 'head')

    expect([found?.status, found?.translationGroup]).toEqual(['draft', 'a'])
    expect(inside.entry?.translationGroup).toBe('a')
    expect(await last()).toEqual(['entry.unpublished', 'a', ['group:pages:a']])
    expect(after?.entry.translationGroup).toBe('a')
  })
})

describe('the checks of a ChangeSet that regroups an entry', () => {
  it('take its group from the ChangeSet, and the one it leaves is free there', async () => {
    const { world, write, open } = await published('event-groups-checks')
    const changeset = await open()
    await write('b', changeset)
    const groupsHeld = async () => {
      const lookup = world.plain.lookup(world.tenant.key, changeset)
      return [
        (await lookup.translations('pages', 'a')).map(({ slug }) => slug),
        (await lookup.translations('pages', 'b')).map(({ slug }) => slug),
      ]
    }
    const duplicateOf = async (group: string, where?: string) => {
      const { verdict } = await world.writer.validate({
        collection: 'pages',
        locale: 'en',
        slug: 'new',
        markdown: inGroup(group),
        ...(where === undefined ? {} : { changeset: where }),
      })
      return verdict.errors.map(({ contract }) => contract)
    }

    expect(await groupsHeld()).toEqual([[], ['one']])
    expect([await duplicateOf('a', changeset), await duplicateOf('b', changeset)]).toEqual([
      [],
      ['unique-translation'],
    ])
    expect([await duplicateOf('a'), await duplicateOf('b')]).toEqual([['unique-translation'], []])
  })

  it('compare a translation with the source of its own group', async () => {
    const { world, write, open } = await published('event-groups-source')
    const source = async (slug: string, group: string) => {
      const created = await world.writer.createDraft({
        collection: 'pages',
        locale: 'es',
        slug,
        markdown: inGroup(group).replace('Text.', `Texto de ${slug}.`),
      })
      await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
    }
    await source('uno', 'a')
    await source('dos', 'b')
    const changeset = await open()
    await write('b', changeset)
    const held = await world.writer.getEntry({
      collection: 'pages',
      locale: 'en',
      slug: 'one',
      changeset,
    })
    const settled = await world.writer.updateDraft({
      id: held.entry?.id ?? '',
      version: held.entry?.version ?? 0,
      markdown: inGroup('b').replace('Text.', 'Text of two.'),
      translatedFrom: { locale: 'es' },
      changeset,
    })
    const read = await world.writer.getEntry({
      collection: 'pages',
      locale: 'en',
      slug: 'one',
      changeset,
    })

    expect(settled.outcome).toBe('saved')
    expect([read.entry?.translationGroup, read.entry?.translationOutdated]).toEqual(['b', false])
  })
  it('find the source where readers see it and where the ChangeSet puts it, not where its draft is', async () => {
    const { world, write, open } = await published('event-groups-moved-source')
    const text = (group: string, words: string) => inGroup(group).replace('Text.', words)
    const save = async (slug: string, locale: string, markdown: string, changeset?: string) => {
      const where = changeset === undefined ? {} : { changeset }
      const held = await world.writer.getEntry({ collection: 'pages', locale, slug, ...where })
      const { entry } = await world.writer.updateDraft({
        id: held.entry?.id ?? '',
        version: held.entry?.version ?? 0,
        markdown,
        ...where,
        ...(locale === 'en' ? { translatedFrom: { locale: 'es' } } : {}),
      })
      return { id: entry?.id ?? '', version: entry?.version ?? 0 }
    }
    const outdated = async (changeset?: string) =>
      (
        await world.writer.getEntry({
          collection: 'pages',
          locale: 'en',
          slug: 'one',
          ...(changeset === undefined ? {} : { changeset }),
        })
      ).entry?.translationOutdated
    const born = await world.writer.createDraft({
      collection: 'pages',
      locale: 'es',
      slug: 'uno',
      markdown: text('a', 'Uno.'),
    })
    await world.writer.publish({ id: born.entry?.id ?? '', version: born.entry?.version ?? 0 })
    await save('one', 'en', text('a', 'One.'))
    const before = await outdated()
    await world.writer.publish(await save('uno', 'es', text('a', 'Dos.')))
    await save('uno', 'es', text('elsewhere', 'Dos.'))
    const changed = await outdated()
    const changeset = await open()
    await save('uno', 'es', text('b', 'Tres.'), changeset)
    await write('b', changeset)
    await save('one', 'en', text('b', 'Three.'), changeset)
    const aligned = await outdated(changeset)
    await save('uno', 'es', text('b', 'Cuatro.'), changeset)

    expect([before, changed]).toEqual([false, true])
    expect([aligned, await outdated(changeset)]).toEqual([false, true])
  })
})
