import { defineCollection } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { generationOf } from '../../src/ops/changesets.ts'
import { reviewDigest } from '../../src/ops/review-target.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { agent, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const pagesCollection = defineCollection({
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
  const world = await newHelp(label, undefined, undefined, { pages: pagesCollection })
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
    const { results } = await routed(env.DB, world.tenant.key)
      .prepare("SELECT payload FROM outbox WHERE kind = 'entry.published' ORDER BY rowid")
      .all<{ payload: string }>()
    await world.writer.unpublish({ id: entry.id })

    expect(moved).toEqual(['entry.published', 'a', ['group:pages:a']])
    expect(results.map(({ payload }) => JSON.parse(payload).path)).toEqual([
      '/en/one/',
      '/en/first/',
    ])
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
    expect(inside.entry?.translationGroup).toBe('b')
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

describe('the group an entry holds and the one its ChangeSet is judged by', () => {
  it('keeps the group of a draft from every other entry, and frees the one it publishes', async () => {
    const { world, entry, write, open } = await published('event-groups-held')
    const changeset = await open()
    await write('b')
    const holder = (translationGroup: string, where: string | null, except: string | null = null) =>
      world.plain.holderOfGroup(world.tenant.key, where, {
        collection: 'pages',
        locale: 'en',
        translationGroup,
        except,
      })
    const before = [
      await holder('a', null),
      await holder('b', null),
      await holder('b', null, entry.id),
      await holder('b', changeset),
    ]
    await write('c', changeset)
    const staged = [
      await holder('b', changeset),
      await holder('c', changeset),
      await holder('c', null),
    ]
    await world.writer.unpublish({ id: entry.id, changeset })

    expect(before).toEqual([null, entry.id, null, entry.id])
    expect(staged).toEqual([null, entry.id, null])
    expect([await holder('b', changeset), await holder('c', changeset)]).toEqual([entry.id, null])
  })

  it('is the one of the row for an entry the ChangeSet unpublishes or the site put in the trash', async () => {
    const { world, open } = await published('event-groups-rows')
    const changeset = await open()
    const holder = (translationGroup: string) =>
      world.plain.holderOfGroup(world.tenant.key, changeset, {
        collection: 'pages',
        locale: 'es',
        translationGroup,
        except: null,
      })
    const create = async (slug: string, group: string, where: { readonly changeset?: string }) => {
      const created = await world.writer.createDraft({
        collection: 'pages',
        locale: 'es',
        slug,
        markdown: inGroup(group),
        ...where,
      })
      if (created.entry === undefined) throw new Error(JSON.stringify(created))
      return created.entry
    }
    const regroup = async (slug: string, group: string) => {
      const held = await world.writer.getEntry({
        collection: 'pages',
        locale: 'es',
        slug,
        changeset,
      })
      await world.writer.updateDraft({
        id: held.entry?.id ?? '',
        version: held.entry?.version ?? 0,
        markdown: inGroup(group),
        changeset,
      })
    }
    const born = await create('nacida', 'born', { changeset })
    await regroup('nacida', 'born-later')
    const draft = await create('borrador', 'draft', {})
    await regroup('borrador', 'draft-later')
    const before = [await holder('born'), await holder('draft')]
    await world.writer.unpublish({ id: born.id, changeset })
    await world.writer.deleteEntry({ id: draft.id, version: draft.version })

    expect(before).toEqual([null, null])
    expect([await holder('born'), await holder('born-later')]).toEqual([born.id, null])
    expect([await holder('draft'), await holder('draft-later')]).toEqual([draft.id, null])
  })

  it('is not part of what a person reviewed, unlike the one the ChangeSet puts', async () => {
    const { world, write, open } = await published('event-groups-digest')
    const changeset = await open()
    await write('b', changeset)
    const held = await generationOf({ store: world.plain, site: world.tenant.site }, changeset)
    if (held === null) throw new Error('no generation')
    const digestOf = (groups: { publishedGroup?: string; translationGroup?: string }) =>
      reviewDigest({
        ...held,
        items: held.items.map((item) => ({ ...item, entry: { ...item.entry, ...groups } })),
      })

    expect(held.items.map(({ entry }) => [entry.publishedGroup, entry.translationGroup])).toEqual([
      ['a', 'b'],
    ])
    const regrouped = await reviewDigest({
      ...held,
      items: held.items.map((item) => ({
        ...item,
        revision: { ...item.revision, translationGroup: 'z' },
      })),
    })
    expect([await digestOf({ publishedGroup: 'z' }), regrouped]).toEqual([
      await digestOf({}),
      await digestOf({}),
    ])
    expect(await digestOf({ translationGroup: 'z' })).not.toBe(await digestOf({}))
  })
})

describe('the translation a source is compared with', () => {
  async function pair(label: string) {
    const made = await published(label)
    const { world } = made
    const read = (slug: string, locale: string, changeset?: string) =>
      world.writer.getEntry({
        collection: 'pages',
        locale,
        slug,
        ...(changeset === undefined ? {} : { changeset }),
      })
    const create = async (slug: string, group: string, words: string) => {
      const { entry } = await world.writer.createDraft({
        collection: 'pages',
        locale: 'es',
        slug,
        markdown: inGroup(group).replace('Text.', words),
      })
      if (entry === undefined) throw new Error(`no ${slug}`)
      return entry
    }
    const edit = async (
      slug: string,
      locale: string,
      markdown: string,
      more: {
        readonly changeset?: string
        readonly translatedFrom?: { locale: string; revision?: string }
      } = {},
    ) => {
      const held = await read(slug, locale, more.changeset)
      const { entry } = await world.writer.updateDraft({
        id: held.entry?.id ?? '',
        version: held.entry?.version ?? 0,
        markdown,
        ...more,
      })
      if (entry === undefined) throw new Error(`${slug} not saved`)
      return entry
    }
    return { ...made, read, create, edit }
  }
  const FROM_ES = { translatedFrom: { locale: 'es' } }

  it('is what waits for its time in the group, which nothing may while another page is published there', async () => {
    const { world, publish, create, edit, read } = await pair('event-groups-waiting')
    const waiting = await create('dos', 'later', 'Otra cosa.')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    await edit('uno', 'es', inGroup('gone'))
    const moved = await edit('dos', 'es', inGroup('a').replace('Text.', 'Otra cosa.'))
    const schedule = () =>
      world.writer.publish({
        id: waiting.id,
        version: moved.version,
        publishAt: '2099-01-01T00:00:00.000Z',
      })

    const refused = await schedule()
    const before = (await read('one', 'en')).entry?.translationOutdated
    await world.writer.unpublish({ id: source.id })
    const scheduled = await schedule()

    expect([refused.outcome, refused.verdict?.errors]).toEqual([
      'blocked',
      [
        expect.objectContaining({
          contract: 'unique-translation',
          params: { holder: source.id, field: 'group' },
        }),
      ],
    ])
    expect([before, scheduled.outcome]).toEqual([false, 'scheduled'])
    expect((await read('one', 'en')).entry?.translationOutdated).toBe(true)
  })

  it('is what waits for its time with the group in its text, though a draft holds the group', async () => {
    const { world, entry, create, edit, read } = await pair('event-groups-lost')
    const waiting = await create('dos', 'b', 'Dos.')
    const draft = await create('tres', 'a', 'Tres.')
    const sql = routed(env.DB, world.tenant.key)
    await sql.batch([
      sql.prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1').bind(waiting.id),
      sql
        .prepare("UPDATE revisions SET translation_group = 'a' WHERE entry_id = ?1")
        .bind(waiting.id),
    ])
    const compared = () => world.writer.compareTranslation({ id: entry.id })
    await edit('one', 'en', inGroup('a'), FROM_ES)
    const before = await compared()
    await world.writer.publish({
      id: waiting.id,
      version: 1,
      publishAt: '2099-01-01T00:00:00.000Z',
    })
    const held = await compared()
    const behind = (await read('one', 'en')).entry?.translationOutdated
    await edit('tres', 'es', inGroup('away'))
    const alone = await compared()

    expect([before.source?.id, before.source?.against]).toEqual([draft.id, null])
    expect([held.source?.id, alone.source?.id, behind]).toEqual([waiting.id, waiting.id, true])
  })

  it('is none the ChangeSet takes out of the group', async () => {
    const { world, publish, entry, open, create, edit } = await pair('event-groups-left')
    await publish(await create('uno', 'a', 'Uno.'))
    await edit('one', 'en', inGroup('a'), FROM_ES)
    const changeset = await open()
    const compared = async () =>
      (await world.writer.compareTranslation({ id: entry.id, changeset })).outcome
    const before = await compared()
    await edit('uno', 'es', inGroup('b'), { changeset })
    const after = await compared()
    const translated = edit('one', 'en', inGroup('a').replace('One', 'Once more'), {
      changeset,
      ...FROM_ES,
    })

    expect([before, after]).toEqual(['ok', 'no_source'])
    await expect(translated).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('is the other of two that had the group before, once the ChangeSet takes the first out', async () => {
    const { world, publish, entry, open, create, edit } = await pair('event-groups-second')
    const made = [await create('uno', 'a', 'Uno.'), await create('dos', 'b', 'Dos.')]
    for (const one of made) await publish(one)
    const [first, second] = made.toSorted((a, b) => (a.id < b.id ? -1 : 1))
    if (first === undefined || second === undefined) throw new Error('no pair')
    await edit('uno', 'es', inGroup('c'))
    await edit('dos', 'es', inGroup('d'))
    const sql = routed(env.DB, world.tenant.key)
    await sql
      .prepare("UPDATE entries SET published_translation_group = 'a' WHERE locale = 'es'")
      .run()
    const changeset = await open()
    await world.writer.unpublish({ id: first.id, changeset })
    await edit('one', 'en', inGroup('a'), { changeset })

    const { outcome, source } = await world.writer.compareTranslation({ id: entry.id, changeset })

    expect([outcome, source?.id]).toEqual(['ok', second.id])
  })

  it('is found for a translation whose saved revision names the group, whoever else has it', async () => {
    const { world, publish, entry, create, edit, read } = await pair('event-groups-unreserved')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a').replace('One', 'Once more'), FROM_ES)
    await routed(env.DB, world.tenant.key)
      .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
      .bind(entry.id)
      .run()

    const compared = await world.writer.compareTranslation({ id: entry.id })
    const held = await read('one', 'en')
    const again = await world.writer.updateDraft({
      id: entry.id,
      version: held.entry?.version ?? 0,
      markdown: held.entry?.markdown ?? '',
      translatedFrom: { locale: 'es', revision: compared.source?.against ?? '' },
    })

    expect([compared.outcome, compared.source?.id]).toEqual(['ok', source.id])
    expect(again.outcome).toBe('unchanged')
  })

  it('counts for an entry the ChangeSet only moves in the group it publishes', async () => {
    const { world, publish, open, create, edit } = await pair('event-groups-placed')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await publish(await edit('one', 'en', inGroup('a'), FROM_ES))
    const draft = await edit('uno', 'es', inGroup('b'))
    const changeset = await open()
    await world.writer.moveEntry({
      id: source.id,
      version: draft.version,
      slug: 'primero',
      changeset,
    })

    const { items } = await world.writer.getChangeset({ id: changeset })

    expect(items?.map(({ entry: { slug }, translations }) => [slug, translations])).toEqual([
      ['primero', [{ entryId: expect.any(String), locale: 'en', outdated: false }]],
    ])
  })

  it('is out of the comparison once the ChangeSet moves what waits for its time, as it is once that goes live', async () => {
    const { world, publish, entry, create, edit, read, open, goLive } = await pair(
      'event-groups-unscheduled',
    )
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    await world.writer.unpublish({ id: source.id })
    const changed = await edit('uno', 'es', inGroup('a').replace('Text.', 'Otra cosa.'))
    await world.writer.publish({
      id: source.id,
      version: changed.version,
      publishAt: '2099-01-01T00:00:00.000Z',
    })
    const changeset = await open()
    const outdated = async (within?: string) => [
      (await read('one', 'en', within)).entry?.translationOutdated,
      (
        await world.writer.compareTranslation({
          id: entry.id,
          ...(within === undefined ? {} : { changeset: within }),
          against: 'published',
        })
      ).source?.against === null,
    ]

    const untouched = await outdated(changeset)
    await world.writer.moveEntry({
      id: source.id,
      version: changed.version + 1,
      slug: 'dos',
      changeset,
    })
    const moved = await outdated(changeset)
    await goLive(changeset)

    expect([untouched, moved, await outdated()]).toEqual([
      [true, false],
      [false, true],
      [false, true],
    ])
  })

  it('is out of the comparison once the ChangeSet unpublishes it, and still what a translation is made from', async () => {
    const { world, publish, entry, open, create, edit } = await pair('event-groups-taken')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    const changeset = await open()
    await world.writer.unpublish({ id: source.id, changeset })

    const compared = await world.writer.compareTranslation({
      id: entry.id,
      changeset,
      against: 'published',
    })
    const translated = await edit('one', 'en', inGroup('a').replace('One', 'Once more'), {
      changeset,
      ...FROM_ES,
    })

    expect(compared).toMatchObject({ outcome: 'ok', source: { id: source.id, against: null } })
    expect(translated.slug).toBe('one')
  })

  it('counts for an entry in the group the ChangeSet writes, and for a draft it only moves in its own', async () => {
    const { world, publish, open, create, edit } = await pair('event-groups-counted')
    const source = await create('uno', 'a', 'Uno.')
    await publish(await edit('one', 'en', inGroup('a'), FROM_ES))
    const placed = await open()
    await world.writer.moveEntry({
      id: source.id,
      version: source.version,
      slug: 'primero',
      changeset: placed,
    })
    const translationsIn = async (id: string) =>
      (await world.writer.getChangeset({ id })).items?.map(({ translations }) =>
        translations?.map(({ locale }) => locale),
      )
    const moved = await translationsIn(placed)
    await publish(source)
    const regrouped = await open()
    await edit('uno', 'es', inGroup('b'), { changeset: regrouped })
    const written = await translationsIn(regrouped)
    await world.writer.unpublish({ id: source.id, changeset: regrouped })

    expect([moved, written, await translationsIn(regrouped)]).toEqual([[['en']], [[]], [['en']]])
  })

  it('is what the ChangeSet puts in the group before what is published there, as the verdict says', async () => {
    const { world, publish, entry, open, create, edit, read } = await pair('event-groups-first')
    const made = [await create('uno', 'h1', 'Uno.'), await create('dos', 'h2', 'Dos.')]
    const [first, second] = made.toSorted((a, b) => (a.id < b.id ? -1 : 1))
    if (first === undefined || second === undefined) throw new Error('no pages')
    await publish(await edit(first.slug, 'es', inGroup('a').replace('Text.', 'Uno.')))
    await edit('one', 'en', inGroup('a'), FROM_ES)
    await edit(first.slug, 'es', inGroup('h3'))
    const changeset = await open()
    await edit(second.slug, 'es', inGroup('a').replace('Text.', 'Dos.'), { changeset })
    const compared = await world.writer.compareTranslation({ id: entry.id, changeset })
    await edit('one', 'en', inGroup('a').replace('One', 'Once more'), { changeset, ...FROM_ES })

    expect(compared).toMatchObject({ outcome: 'ok', source: { id: second.id } })
    expect((await read('one', 'en', changeset)).entry?.translationOutdated).toBe(false)
  })

  it('is still in its own group for one the ChangeSet regroups and then unpublishes', async () => {
    const { world, publish, open, create, edit } = await pair('event-groups-undone')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    const changeset = await open()
    await edit('uno', 'es', inGroup('b'), { changeset })
    await world.writer.unpublish({ id: source.id, changeset })

    const translated = await edit('one', 'en', inGroup('a').replace('One', 'Once more'), {
      changeset,
      ...FROM_ES,
    })

    expect(translated.slug).toBe('one')
  })

  it('is the last draft when asked for it, unless the ChangeSet writes the source', async () => {
    const { world, publish, entry, open, create, edit } = await pair('event-groups-latest')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    await edit('uno', 'es', inGroup('a').replace('Text.', 'Borrador.'))
    const changeset = await open()
    const against = async () => {
      const answer = await world.writer.compareTranslation({
        id: entry.id,
        changeset,
        against: 'head',
      })
      return answer.source?.against
    }
    const revisionOf = async (where: string | null) =>
      (where === null
        ? await world.plain.findEntryById(world.tenant.key, source.id, 'head')
        : await world.plain.findEntryByIdIn(world.tenant.key, where, source.id)
      )?.revision.id
    const latest = await against()
    const drafted = await revisionOf(null)
    await edit('uno', 'es', inGroup('a').replace('Text.', 'Puesta.'), { changeset })

    expect([latest, await against()]).toEqual([drafted, await revisionOf(changeset)])
  })

  it('may be named by a revision of the last draft in a ChangeSet that does not write the source', async () => {
    const { world, publish, entry, open, create, edit } = await pair('event-groups-named')
    const first = await create('uno', 'a', 'Uno.')
    await publish(first)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    await edit('uno', 'es', inGroup('h'))
    const second = await create('dos', 'a', 'Dos.')
    const other = await create('tres', 'c', 'Tres.')
    const shown = await world.writer.compareTranslation({ id: entry.id })
    const onSite = await edit('one', 'en', inGroup('a').replace('One', 'Again'), {
      translatedFrom: { locale: 'es', revision: shown.source?.against ?? '' },
    })
    const changeset = await open()
    const latest = await world.writer.compareTranslation({
      id: entry.id,
      changeset,
      against: 'head',
    })
    const from = (revision: string | null | undefined) =>
      edit('one', 'en', inGroup('a').replace('One', 'Once more'), {
        changeset,
        translatedFrom: { locale: 'es', revision: revision ?? '' },
      })
    const stranger = await world.plain.findEntryById(world.tenant.key, other.id, 'head')

    expect([shown.source?.id, onSite.slug]).toEqual([first.id, 'one'])
    expect(latest.source?.id).toBe(second.id)
    expect((await from(latest.source?.against)).slug).toBe('one')
    await expect(from(stranger?.revision.id)).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('is recorded as the last draft in a ChangeSet that does not write the source', async () => {
    const { world, publish, open, create, edit } = await pair('event-groups-recorded')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('uno', 'es', inGroup('a').replace('Text.', 'Borrador.'))
    const changeset = await open()

    const { id } = await edit('one', 'en', inGroup('a'), { changeset, ...FROM_ES })

    const drafted = await world.plain.findEntryById(world.tenant.key, source.id, 'head')
    const saved = await world.plain.findEntryByIdIn(world.tenant.key, changeset, id)
    expect(drafted?.revision.id).not.toBe(drafted?.entry.publishedRevision)
    expect(saved?.revision.translatedFrom?.revisionId).toBe(drafted?.revision.id)
  })

  it('may be named by the revision it publishes in a group no draft is left in', async () => {
    const { world, publish, entry, create, edit } = await pair('event-groups-left')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('one', 'en', inGroup('a'), FROM_ES)
    await edit('uno', 'es', inGroup('h'))
    const shown = await world.writer.compareTranslation({ id: entry.id })

    const { id } = await edit('one', 'en', inGroup('a').replace('One', 'Again'), {
      translatedFrom: { locale: 'es', revision: shown.source?.against ?? '' },
    })

    const saved = await world.plain.findEntryById(world.tenant.key, id, 'head')
    expect(shown.source?.id).toBe(source.id)
    expect(saved?.revision.translatedFrom?.revisionId).toBe(shown.source?.against)
  })

  it('may be named by the revision a ChangeSet writes, as its comparison gives it', async () => {
    const { world, publish, entry, open, create, edit } = await pair('event-groups-staged')
    await publish(await create('uno', 'a', 'Uno.'))
    await edit('one', 'en', inGroup('a'), FROM_ES)
    const changeset = await open()
    await edit('uno', 'es', inGroup('a').replace('Text.', 'Puesta.'), { changeset })
    const shown = await world.writer.compareTranslation({ id: entry.id, changeset })

    await edit('one', 'en', inGroup('a').replace('One', 'Again'), {
      changeset,
      translatedFrom: { locale: 'es', revision: shown.source?.against ?? '' },
    })

    const after = await world.writer.compareTranslation({ id: entry.id, changeset })
    expect(after.source?.from).toBe(shown.source?.against)
    expect(after.aligned).toBe(true)
  })

  it('is one entry to the contracts, the one on the site before a draft that takes its group', async () => {
    const { world, publish, open, create, edit } = await pair('event-groups-contracts')
    const source = await create('uno', 'a', 'Uno.')
    await publish(source)
    await edit('uno', 'es', inGroup('h'))
    await create('abc', 'a', 'Dos.')
    const changeset = await open()
    const seen = async () =>
      (await world.plain.lookup(world.tenant.key, changeset).translations('pages', 'a')).map(
        ({ locale, slug }) => `${locale} ${slug}`,
      )
    const before = await seen()
    await edit('abc', 'es', inGroup('k'))
    await create('vos', 'a', 'Tres.')
    await edit('vos', 'es', inGroup('a').replace('Text.', 'Puesta.'), { changeset })

    expect([before, await seen()]).toEqual([
      ['en one', 'es uno'],
      ['en one', 'es vos'],
    ])
  })
})

describe('the one page a group publishes in a locale', () => {
  async function pages(label: string) {
    const made = await published(label)
    const { world } = made
    const save = async (slug: string, group: string, changeset?: string) => {
      const where = changeset === undefined ? {} : { changeset }
      const held = await world.writer.getEntry({
        collection: 'pages',
        locale: 'en',
        slug,
        ...where,
      })
      const { entry } = await (held.entry === undefined
        ? world.writer.createDraft({
            collection: 'pages',
            locale: 'en',
            slug,
            markdown: inGroup(group),
            ...where,
          })
        : world.writer.updateDraft({
            id: held.entry.id,
            version: held.entry.version,
            markdown: inGroup(group),
            ...where,
          }))
      if (entry === undefined) throw new Error(`${slug} not saved`)
      return entry
    }
    return { ...made, save }
  }
  const errorsOf = (verdict: { errors: readonly { contract: string }[] } | null | undefined) =>
    verdict?.errors.map(({ contract }) => contract)

  it('is the one there until it leaves, alone or in the same publication', async () => {
    const { world, entry, save } = await pages('event-groups-one')
    const left = await save('one', 'b')
    const next = await save('two', 'a')

    const refused = await world.writer.publish({ id: next.id, version: next.version })
    const checked = await world.writer.validate({
      id: next.id,
      collection: 'pages',
      locale: 'en',
      slug: 'two',
      markdown: inGroup('a'),
    })
    const together = await world.writer.publish({
      id: next.id,
      version: next.version,
      group: [{ id: entry.id, version: left.version }],
    })

    expect([refused.outcome, errorsOf(refused.verdict)]).toEqual([
      'blocked',
      ['unique-translation'],
    ])
    expect(checked.verdict?.errors).toStrictEqual([
      {
        contract: 'unique-translation',
        severity: 'error',
        path: '/frontmatter/group',
        message: `Another entry of this collection and locale, ${entry.id}, holds this translation group, so this entry cannot be published in it.`,
        fix: `Publish it once ${entry.id} leaves the group, in one publication with it if need be, or give "group" another value: a translation group publishes one entry per locale.`,
        code: 'unique-translation.publication',
        params: { holder: entry.id, field: 'group' },
      },
    ])
    expect(together.outcome).toBe('published')
  })

  it('is told in the checks of a ChangeSet, whose preview shows what it writes alone', async () => {
    const { world, entry, save, open } = await pages('event-groups-told')
    await save('one', 'elsewhere')
    const changeset = await open()
    const second = await save('two', 'a', changeset)
    const item = async () =>
      (await world.writer.getChangeset({ id: changeset, item: second.id })).items?.[0]?.verdict
    const shown = await agent({ ...world.reader, view: { changeset } }).getTranslations({
      collection: 'pages',
      translationGroup: 'a',
    })
    const taken = await item()
    await world.writer.unpublish({ id: entry.id, changeset })

    expect(errorsOf(taken)).toEqual(['unique-translation'])
    expect(errorsOf(await item())).toEqual([])
    expect(shown.entries?.map(({ slug }) => slug)).toEqual(['two'])
  })

  it('is not left by one whose draft keeps the group once a ChangeSet unpublishes it', async () => {
    const { world, entry, save, open } = await pages('event-groups-kept')
    const changeset = await open()
    await world.writer.unpublish({ id: entry.id, changeset })
    const second = await save('two', 'a', changeset)
    const verdict = async () =>
      (await world.writer.getChangeset({ id: changeset, item: second.id })).items?.[0]?.verdict
    const kept = await verdict()
    await save('one', 'elsewhere')

    expect(kept?.errors.map(({ params }) => params)).toEqual([{ holder: entry.id, field: 'group' }])
    expect(errorsOf(await verdict())).toEqual([])
  })

  it('is the one of the saved revision, whatever field names the group since', async () => {
    const { world, save } = await pages('event-groups-field')
    await save('one', 'h')
    const second = await save('two', 'a')
    const third = await save('three', 'c')
    const held = world.tenant.site.collections.get('pages')
    if (held === undefined) throw new Error('no pages')
    const collections = new Map(world.tenant.site.collections)
    collections.set('pages', { ...held, translationGroupField: 'title' })
    const context = world.context()

    const answer = await agent({ ...context, site: { ...context.site, collections } }).publish({
      id: second.id,
      version: second.version,
    })

    const ungrouped = new Map(world.tenant.site.collections)
    ungrouped.set('pages', { ...held, translationGroupField: null })
    const without = agent({ ...context, site: { ...context.site, collections: ungrouped } })
    const none = await without.publish({ id: second.id, version: second.version })
    const { entry: shown } = await without.getEntry({
      collection: 'pages',
      locale: 'en',
      slug: 'two',
    })
    const place = { id: second.id, collection: 'pages', locale: 'en', slug: 'two' }
    const checked = await without.validate({ ...place, markdown: shown?.markdown ?? '' })
    const spaced = await without.validate({ ...place, markdown: `${shown?.markdown}\n\n` })
    const edited = await without.validate({ ...place, markdown: `${shown?.markdown}\nMore.\n` })
    const grouped = await agent({ ...context, site: { ...context.site, collections } }).publish({
      id: second.id,
      version: second.version,
      group: [{ id: third.id, version: third.version }],
    })

    expect(none.verdict?.errors.map(({ path }) => path)).toEqual(['/frontmatter/translationGroup'])
    expect([checked, spaced, edited].map(({ verdict }) => errorsOf(verdict))).toEqual([
      ['unique-translation'],
      ['unique-translation'],
      [],
    ])
    expect([answer, none, grouped].map((one) => [one.outcome, errorsOf(one.verdict)])).toEqual([
      ['blocked', ['unique-translation']],
      ['blocked', ['unique-translation']],
      ['blocked', ['unique-translation']],
    ])
  })

  it('is the one of the revision it publishes, whatever the entry says', async () => {
    const { world, save, last } = await pages('event-groups-drifted')
    await save('one', 'elsewhere')
    const second = await save('two', 'a')
    const third = await save('three', 'c')
    const drift = (id: string, group: string) =>
      routed(env.DB, world.tenant.key)
        .prepare('UPDATE entries SET translation_group = ?3 WHERE site_id = ?1 AND id = ?2')
        .bind(world.tenant.key, id, group)
        .run()
    await drift(second.id, 'z')
    const { id, version } = second
    const alone = await world.writer.publish({ id, version })
    const together = await world.writer.publish({
      id: third.id,
      version: third.version,
      group: [{ id, version }],
    })
    await drift(third.id, 'y')
    const released = await world.writer.publish({ id: third.id, version: third.version })
    const shown = await world.plain.findEntryById(world.tenant.key, third.id, 'published')

    expect([alone, together].map((one) => [one.outcome, errorsOf(one.verdict)])).toEqual([
      ['blocked', ['unique-translation']],
      ['blocked', ['unique-translation']],
    ])
    expect(await last()).toEqual(['entry.published', 'c', [expect.stringMatching(/:c$/)]])
    expect([released.entry?.translationGroup, shown?.revision.translationGroup]).toEqual(['c', 'c'])
    const fourth = await save('four', 'd')
    const fifth = await save('five', 'e')
    await drift(fourth.id, 'x')
    await world.writer.publish({
      id: fifth.id,
      version: fifth.version,
      group: [{ id: fourth.id, version: fourth.version }],
    })
    expect(
      (
        await routed(env.DB, world.tenant.key)
          .prepare(
            "SELECT json_extract(payload, '$.entry.translationGroup') AS held FROM outbox WHERE site_id = ?1 AND entry_id = ?2",
          )
          .bind(world.tenant.key, fourth.id)
          .all()
      ).results,
    ).toEqual([{ held: 'd' }])
  })

  it('is no matter for an entry the ChangeSet only moves, whose draft is elsewhere', async () => {
    const { world, entry, save, publish, open } = await pages('event-groups-moved')
    await publish(await save('two', 'h'))
    await save('one', 'elsewhere')
    await save('two', 'a')
    const { version } = await save('one', 'h')
    const changeset = await open()
    await world.writer.moveEntry({ id: entry.id, version, slug: 'uno', changeset })

    const { items } = await world.writer.getChangeset({ id: changeset, item: entry.id })

    expect(items?.map(({ changes, verdict }) => [changes, errorsOf(verdict)])).toEqual([
      [['moved'], []],
    ])
  })

  it('is named in the review that a release cancels', async () => {
    const { world, entry, save, open, goLive } = await pages('event-groups-cancelled')
    const edited = await save('one', 'b')
    await world.writer.requestReview({ id: entry.id, version: edited.version })
    const changeset = await open()
    await save('one', 'c', changeset)

    await goLive(changeset)

    const row = await routed(env.DB, world.tenant.key)
      .prepare("SELECT payload FROM outbox WHERE site_id = ?1 AND kind = 'review.decided'")
      .bind(world.tenant.key)
      .first<{ payload: string }>()
    const { review, entry: named } = JSON.parse(row?.payload ?? '{}')
    expect([review?.status, named?.translationGroup]).toEqual(['cancelled', 'b'])
  })

  it('goes to another in the release that swaps the groups of two, and back in its rollback', async () => {
    const { world, save, publish, open, goLive } = await pages('event-groups-swap')
    await publish(await save('two', 'b'))
    const before = await open()
    await save('three', 'c', before)
    const release = await goLive(before)
    const changeset = await open()
    await save('one', 'b', changeset)
    await save('two', 'a', changeset)

    await goLive(changeset)

    const groupOf = async (slug: string) =>
      (await agent(world.reader).getEntry({ collection: 'pages', locale: 'en', slug })).entry
        ?.translationGroup
    const live = [await groupOf('one'), await groupOf('two')]
    const rolled = await world.approver.rollbackRelease({ id: release, seen: await world.base() })

    expect(live).toEqual(['b', 'a'])
    expect([rolled.outcome, await groupOf('one'), await groupOf('two')]).toEqual([
      'rolled_back',
      'a',
      'b',
    ])
  })

  it('goes to another in one publication or one review that swaps two', async () => {
    const { world, entry, save, publish } = await pages('event-groups-swaps')
    const two = await save('two', 'b')
    await publish(two)
    const groups = async () =>
      (
        await routed(env.DB, world.tenant.key)
          .prepare(
            'SELECT published_translation_group AS live FROM entries WHERE site_id = ?1 ORDER BY slug',
          )
          .bind(world.tenant.key)
          .all<{ live: string }>()
      ).results.map(({ live }) => live)
    const swap = async (first: string, second: string) => {
      await save('one', 'aside')
      const other = await save('two', second)
      const left = await save('one', first)
      return {
        id: two.id,
        version: other.version,
        group: [{ id: entry.id, version: left.version }],
      }
    }

    const published = await world.writer.publish(await swap('b', 'a'))
    const afterPublication = await groups()
    const asked = await world.writer.requestReview(await swap('a', 'b'))
    const approved = await world.approver.approveReview({ id: asked.review?.id ?? '' })

    expect([published.outcome, afterPublication]).toEqual(['published', ['b', 'a']])
    expect([approved.outcome, await groups()]).toEqual(['published', ['a', 'b']])
  })

  it('goes in a release to an entry made before the page that leaves it', async () => {
    const { world, save, publish, open, goLive } = await pages('event-groups-left')
    const first = await save('first', 'elsewhere')
    const second = await save('second', 'g')
    await publish(second)
    await save('second', 'h')
    const changeset = await open()
    await save('first', 'g', changeset)
    await world.writer.unpublish({ id: second.id, changeset })

    await goLive(changeset)

    const held = async (id: string) => {
      const view = await world.plain.findEntryById(world.tenant.key, id, 'head')
      return [view?.entry.status, view?.entry.translationGroup, view?.entry.publishedGroup]
    }
    expect([await held(first.id), await held(second.id)]).toEqual([
      ['published', 'g', 'g'],
      ['draft', 'h', null],
    ])
  })

  it('is kept for one draft, so a ChangeSet takes in no page of its own that shares it', async () => {
    const { world, save, open, goLive } = await pages('event-groups-retired-new')
    await save('holder', 'g')
    const changeset = await open()
    const rivals = [
      await save('rival', 'g', changeset),
      await save('twin', 'z', changeset),
      await save('other', 'y', changeset),
    ]
    for (const { id } of rivals) await world.writer.unpublish({ id, changeset })
    const refused = async () => {
      const asked = await world.writer.requestReview({ changeset })
      return [asked.outcome, asked.failedEntry, errorsOf(asked.verdict)]
    }
    const first = await refused()
    await save('holder', 'h')

    expect(first).toEqual(['blocked', rivals[0]?.id, ['unique-translation']])
    await goLive(changeset)
    const held = await Promise.all(
      rivals.map(({ id }) => world.plain.findEntryById(world.tenant.key, id, 'head')),
    )
    expect(held.map((view) => [view?.entry.status, view?.entry.translationGroup])).toEqual([
      ['draft', 'g'],
      ['draft', 'z'],
      ['draft', 'y'],
    ])
  })

  it('is the one a page was created in, for a ChangeSet that regroups it and then does not publish it', async () => {
    const { world, save, open } = await pages('event-groups-first-draft')
    await save('holder', 'g')
    const changeset = await open()
    const rival = await save('rival', 'h', changeset)
    await save('rival', 'g', changeset)
    await world.writer.unpublish({ id: rival.id, changeset })
    const free = await world.writer.requestReview({ changeset })
    await save('holder', 'h')

    const taken = await world.writer.requestReview({ changeset })

    expect(free.outcome).toBe('pending_review')
    expect([taken.outcome, taken.failedEntry, errorsOf(taken.verdict)]).toEqual([
      'blocked',
      rival.id,
      ['unique-translation'],
    ])
  })

  it('is no matter for one of two that had it before, when a ChangeSet only moves it', async () => {
    const { world, save, publish, open } = await pages('event-groups-moves')
    const two = await save('two', 'b')
    await publish(two)
    await routed(env.DB, world.tenant.key)
      .prepare("UPDATE entries SET published_translation_group = 'a' WHERE id = ?1")
      .bind(two.id)
      .run()
    const changeset = await open()
    await world.writer.moveEntry({ id: two.id, version: 2, slug: 'second', changeset })

    const asked = await world.writer.requestReview({ changeset })

    expect(asked.outcome).toBe('pending_review')
  })

  it('is held by the store when another takes the place after the checks', async () => {
    const { world, entry, save } = await pages('event-groups-race')
    await save('one', 'b')
    const next = await save('two', 'a')
    const write = {
      entryId: next.id,
      expectedVersion: next.version,
      verdict: {
        ok: true,
        phase: 'publish' as const,
        errors: [],
        warnings: [],
        contractsHash: 'stored',
      },
      acknowledged: [],
      actor: { kind: 'user' as const, userId: 'usr_a', tokenId: null, meta: null },
      sortKey: '2026-12-17',
    }
    const site = world.tenant.key

    const alone = await world.plain.publish(site, write)
    const grouped = await world.plain.publishGroup(site, [write])

    const held = await world.plain.findEntryById(site, next.id, 'head')
    const there = await world.plain.findEntryById(site, entry.id, 'published')
    expect([alone, grouped]).toEqual([{ outcome: 'tree_changed' }, { outcome: 'tree_changed' }])
    expect([held?.entry.status, there?.entry.publishedGroup]).toEqual(['draft', 'a'])
  })

  it('is held by the store when a review is approved once another took the place', async () => {
    const { world, save } = await pages('event-groups-review-race')
    const next = await save('two', 'free')
    const asked = await world.writer.requestReview({ id: next.id, version: next.version })
    const site = world.tenant.key
    await routed(env.DB, site)
      .prepare("UPDATE revisions SET translation_group = 'a' WHERE entry_id = ?1")
      .bind(next.id)
      .run()

    const answer = await world.plain.approveReview(site, {
      reviewId: asked.review?.id ?? '',
      userId: world.tenant.userId,
      publishes: [
        {
          entryId: next.id,
          expectedVersion: next.version,
          verdict: {
            ok: true,
            phase: 'publish',
            errors: [],
            warnings: [],
            contractsHash: 'stored',
          },
          acknowledged: [],
          actor: { kind: 'user', userId: world.tenant.userId, tokenId: null, meta: null },
          sortKey: '2026-12-17',
        },
      ],
      unpublishes: [],
      excluded: [],
    })

    const held = await world.plain.findEntryById(site, next.id, 'head')
    expect([answer.outcome, held?.entry.status]).toEqual(['tree_changed', 'draft'])
  })

  it('is shared by two that had it before, until one leaves, and a rollback gives it back to both', async () => {
    const { world, entry, save, publish, open, goLive } = await pages('event-groups-duplicates')
    const site = world.tenant.key
    const two = await save('two', 'b')
    await publish(two)
    const sql = routed(env.DB, site)
    await sql.batch([
      sql.prepare("UPDATE revisions SET translation_group = 'a' WHERE entry_id = ?1").bind(two.id),
      sql
        .prepare("UPDATE entries SET published_translation_group = 'a' WHERE id = ?1")
        .bind(two.id),
    ])
    const changeset = await open()
    await save('three', 'c', changeset)
    const release = await goLive(changeset)
    await publish(await save('one', 'd'))
    await publish(await save('two', 'e'))

    const rolled = await world.approver.rollbackRelease({ id: release, seen: await world.base() })

    const groupOf = async (id: string) =>
      (await world.plain.findEntryById(site, id, 'published'))?.entry.publishedGroup
    expect([rolled.outcome, await groupOf(two.id), await groupOf(entry.id)]).toEqual([
      'rolled_back',
      'a',
      'a',
    ])
  })

  it('is answered by the first of two that had it before, wherever the store keeps it', async () => {
    const { world, entry, save, publish } = await pages('event-groups-first')
    const two = await save('two', 'b')
    await publish(two)
    const [first, second] = [entry.id, two.id].toSorted()
    const sql = routed(env.DB, world.tenant.key)
    await sql.batch([
      sql
        .prepare("UPDATE entries SET published_translation_group = 'a' WHERE id = ?1")
        .bind(two.id),
      sql
        .prepare(
          "UPDATE entries SET rowid = 1000000, slug = 'zero', slug_path = 'zero', published_sort_key = '9999', updated_at = '9999' WHERE id = ?1",
        )
        .bind(first),
    ])
    const { entry: spanish } = await world.writer.createDraft({
      collection: 'pages',
      locale: 'es',
      slug: 'uno',
      markdown: inGroup('a'),
    })
    await publish({ id: spanish?.id ?? '', version: 1 })

    const listed = await world.plain.listTranslations(world.tenant.key, 'pages', 'a', 'published')
    const [target] = await world.plain.menuTargets(
      world.tenant.key,
      { locale: 'en', links: [{ entry: spanish?.id ?? '', collection: 'pages' }] },
      'published',
    )

    expect(listed.map((member) => member.entry.id)).toEqual([first, second, spanish?.id])
    expect(target?.target.entry.id).toBe(first)
  })

  it('is apart in each locale, for one publication of both and in the order of a listing', async () => {
    const { world, save } = await pages('event-groups-locales')
    const made = await world.writer.createDraft({
      collection: 'pages',
      locale: 'es',
      slug: 'uno',
      markdown: inGroup('z'),
    })
    const spanish = made.entry?.id ?? ''
    const english = await save('two', 'z')

    const answer = await world.writer.publish({
      id: spanish,
      version: 1,
      group: [{ id: english.id, version: 1 }],
    })
    const listed = await world.plain.listTranslations(world.tenant.key, 'pages', 'z', 'published')

    expect(answer.outcome).toBe('published')
    expect(listed.map((member) => member.entry.id)).toEqual([english.id, spanish])
  })

  it('is refused to two that had it before when one publication or one review names both', async () => {
    const { world, entry, save, publish } = await pages('event-groups-both')
    const two = await save('two', 'b')
    await publish(two)
    const sql = routed(env.DB, world.tenant.key)
    await sql.batch([
      sql.prepare("UPDATE revisions SET translation_group = 'a' WHERE entry_id = ?1").bind(two.id),
      sql
        .prepare("UPDATE entries SET published_translation_group = 'a' WHERE id = ?1")
        .bind(two.id),
    ])
    const both = { id: entry.id, version: 2, group: [{ id: two.id, version: 2 }] }

    const published = await world.writer.publish(both)
    const asked = await world.writer.requestReview(both)

    expect(
      [published, asked].map(({ outcome, failedEntry, verdict }) => [
        outcome,
        failedEntry,
        verdict?.errors.map(({ contract, params }) => [contract, params]),
      ]),
    ).toEqual([
      ['blocked', two.id, [['unique-translation', { holder: entry.id, field: 'group' }]]],
      ['blocked', two.id, [['unique-translation', { holder: entry.id, field: 'group' }]]],
    ])
  })

  it('is the one a page publishes while its parent moves, in the event of the move', async () => {
    let meanwhile: (() => Promise<void>) | null = null
    const world = await newHelp(
      'event-groups-parent',
      (store) => ({
        ...store,
        moveEntry: async (site, write) => {
          const first = meanwhile
          meanwhile = null
          await first?.()
          return store.moveEntry(site, write)
        },
      }),
      undefined,
      { pages: { ...pagesCollection, nesting: { maxDepth: 3 } } },
    )
    const ref = { collection: 'pages', locale: 'en' }
    const parent = await world.writer.createDraft({ ...ref, slug: 'one', markdown: inGroup('p') })
    await world.writer.publish({ id: parent.entry?.id ?? '', version: 1 })
    const child = await world.writer.createDraft({
      ...ref,
      slug: 'two',
      parent: 'one',
      markdown: inGroup('a'),
    })
    const id = child.entry?.id ?? ''
    await world.writer.publish({ id, version: 1 })
    await world.writer.updateDraft({ id, version: 2, markdown: inGroup('b') })
    meanwhile = async () => {
      await world.writer.publish({ id, version: 3 })
    }

    const moved = await world.writer.moveEntry({
      id: parent.entry?.id ?? '',
      version: 2,
      slug: 'first',
    })
    const row = await routed(env.DB, world.tenant.key)
      .prepare('SELECT payload FROM outbox WHERE entry_id = ?1 ORDER BY rowid DESC LIMIT 1')
      .bind(id)
      .first<{ payload: string }>()
    const { entry: told, path } = JSON.parse(row?.payload ?? '{}')

    expect([moved.outcome, path, told.translationGroup]).toEqual(['moved', '/en/first/two/', 'b'])
  })

  it('is told to have left the group it was in when it left, though it moved while it was read', async () => {
    let meanwhile: (() => Promise<void>) | null = null
    const world = await newHelp(
      'event-groups-leaves',
      (store) => ({
        ...store,
        unpublish: async (site, write) => {
          const first = meanwhile
          meanwhile = null
          await first?.()
          return store.unpublish(site, write)
        },
      }),
      undefined,
      { pages: pagesCollection },
    )
    const ref = { collection: 'pages', locale: 'en', slug: 'one' }
    const created = await world.writer.createDraft({ ...ref, markdown: inGroup('a') })
    const id = created.entry?.id ?? ''
    await world.writer.publish({ id, version: 1 })
    meanwhile = async () => {
      await world.writer.updateDraft({ id, version: 2, markdown: inGroup('b') })
      await world.writer.publish({ id, version: 3 })
    }

    const answer = await world.writer.unpublish({ id })

    expect(answer.outcome).toBe('unpublished')
    expect(await lastEvent(world.tenant.key)).toEqual(['entry.unpublished', 'b', ['group:pages:b']])
  })
})
