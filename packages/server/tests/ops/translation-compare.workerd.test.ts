import { defineCollection, defineConfig, HollwareError, resolveConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { D1Like } from '../../src/db/d1.ts'
import { routed, siteSql, sqlStore } from '../support/store.ts'
import { newHelp } from './help.ts'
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
  extra: {
    readonly changeset?: string
    readonly translatedFrom?: { locale: string; revision?: string }
  } = {},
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

const at = ({ id, version }: { readonly id: string; readonly version: number }) => ({ id, version })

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
    const cancelling = (await world.agent.createChangeset({ title: 'Never' })).changeset.id
    await world.agent.unpublish({ id: source.id, changeset: cancelling })
    const cancelled = await world.agent.compareTranslation({
      id: translation.id,
      changeset: cancelling,
    })
    const named = await edit(world, translation.id, 'Source', body('One'), {
      changeset: cancelling,
      translatedFrom: { locale: 'es', revision: head?.id ?? '' },
    }).then(
      () => 'saved',
      (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
    )

    expect([cancelled.source?.id, cancelled.source?.against, named]).toEqual([
      source.id,
      null,
      'saved',
    ])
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

  it('compares against the next one that waits for its time, when the ChangeSet takes the first off, and a translation may name it', async () => {
    const { world, source, translation } = await pair('compare-waiting')
    const publishAt = '2099-01-01T00:00:00.000Z'
    const unreserved = (id: string) =>
      routed(env.DB, world.tenant.key)
        .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
        .bind(id)
        .run()
    const off = await world.agent.unpublish({ id: source.id })
    await world.agent.publish({ id: source.id, version: off.entry?.version ?? 0, publishAt })
    await unreserved(source.id)
    const second = await write(world, 'es', 'segundo', 'Segundo', body('Uno', 'Dos'))
    await world.agent.publish({ ...at(second), publishAt })
    await unreserved(second.id)
    const draft = await write(world, 'es', 'tercero', 'Tercero', body('Uno', 'Dos'))
    await world.agent.publish({ ...at(translation), publishAt })
    const changeset = (await world.agent.createChangeset({ title: 'Never' })).changeset.id
    const first = await world.agent.compareTranslation({ id: translation.id, changeset })
    await world.agent.unpublish({ id: source.id, changeset })
    const headOf = async (id: string) =>
      (await world.store.findEntryById(world.tenant.key, id, 'head'))?.revision.id
    const naming = async (id: string, within?: { changeset: string }) => {
      const revision = await headOf(id)
      return edit(world, translation.id, 'Source', body('One'), {
        translatedFrom: { locale: 'es', ...(revision === undefined ? {} : { revision }) },
        ...within,
      }).then(
        () => 'saved',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )
    }

    const next = await world.agent.compareTranslation({ id: translation.id, changeset })

    expect(first.source?.id).toBe(source.id)
    expect([next.source?.id, next.source?.against]).toEqual([second.id, await headOf(second.id)])
    expect([await naming(translation.id), await naming(draft.id)]).toEqual([
      'invalid_input',
      'invalid_input',
    ])
    expect(await naming(second.id, { changeset })).toBe('saved')
    await world.agent.unpublish({ id: second.id, changeset })
    expect([
      await naming(source.id, { changeset }),
      await naming(second.id, { changeset }),
      await naming(draft.id, { changeset }),
    ]).toEqual(['invalid_input', 'invalid_input', 'saved'])
    const moving = (await world.agent.createChangeset({ title: 'Elsewhere' })).changeset.id
    const held = await world.store.findEntryById(world.tenant.key, second.id, 'head')
    await world.agent.moveEntry({
      id: second.id,
      version: held?.entry.version ?? 0,
      slug: 'otro',
      changeset: moving,
    })
    await world.agent.unpublish({ id: source.id, changeset: moving })
    const left = await world.agent.compareTranslation({ id: translation.id, changeset: moving })
    expect([left.source?.id, await naming(second.id, { changeset: moving })]).toEqual([
      draft.id,
      'invalid_input',
    ])
    const none = await world.agent.compareTranslation({ id: translation.id, changeset })
    expect([none.source?.id, none.source?.against]).toEqual([draft.id, null])
    expect(await naming(second.id)).toBe('saved')
  })

  it('takes the revision a write names of the source that goes live once it is saved, outside a ChangeSet', async () => {
    const { world, source, translation } = await pair('compare-named-after')
    const sql = routed(env.DB, world.tenant.key)
    const off = await world.agent.unpublish({ id: source.id })
    await world.agent.publish({
      id: source.id,
      version: off.entry?.version ?? 0,
      group: [at(translation)],
      publishAt: '2099-01-01T00:00:00.000Z',
    })
    await sql
      .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
      .bind(source.id)
      .run()
    const draft = await write(world, 'es', 'tercero', 'Tercero', body('Uno'))
    const revision = await sql
      .prepare('SELECT head_rev FROM entries WHERE id = ?1')
      .bind(draft.id)
      .first<string>('head_rev')

    const named = await world.agent.updateDraft({
      id: translation.id,
      version: translation.version + 1,
      markdown: blogPost(
        { title: 'Source', translationGroup: 'pair' },
        body('One', 'Two', 'Three'),
      ),
      translatedFrom: { locale: 'es', ...(revision === null ? {} : { revision }) },
    })
    const compared = await world.agent.compareTranslation({ id: translation.id })

    expect([named.outcome, compared.source?.id, compared.source?.from]).toEqual([
      'saved',
      draft.id,
      revision,
    ])
  })

  it('takes no source by locale alone, but the revision a write names, of a source it takes off its time with it', async () => {
    const { world, source, translation } = await pair('compare-only-scheduled')
    const sql = routed(env.DB, world.tenant.key)
    const off = await world.agent.unpublish({ id: source.id })
    await world.agent.publish({
      id: source.id,
      version: off.entry?.version ?? 0,
      group: [at(translation)],
      publishAt: '2099-01-01T00:00:00.000Z',
    })
    await sql
      .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
      .bind(source.id)
      .run()
    const revision = await sql
      .prepare('SELECT head_rev FROM entries WHERE id = ?1')
      .bind(source.id)
      .first<string>('head_rev')
    const writing = (translatedFrom: { locale: 'es'; revision?: string }) =>
      world.agent
        .updateDraft({
          id: translation.id,
          version: translation.version + 1,
          markdown: blogPost(
            { title: 'Source', translationGroup: 'pair' },
            body('One', 'Two', 'Three'),
          ),
          translatedFrom,
        })
        .then(
          ({ outcome }) => outcome,
          (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
        )

    const byLocale = await writing({ locale: 'es' })
    const named = await writing({ locale: 'es', ...(revision === null ? {} : { revision }) })

    expect([byLocale, named]).toEqual(['invalid_input', 'saved'])
  })

  it('compares against the draft that holds the group, not a source scheduled with its translation once the ChangeSet takes the translation off its time', async () => {
    const { world, source, translation } = await pair('compare-group-taken')
    const sql = routed(env.DB, world.tenant.key)
    const off = await world.agent.unpublish({ id: source.id })
    await world.agent.publish({
      id: source.id,
      version: off.entry?.version ?? 0,
      group: [at(translation)],
      publishAt: '2099-01-01T00:00:00.000Z',
    })
    await sql
      .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
      .bind(source.id)
      .run()
    const draft = await write(world, 'es', 'tercero', 'Tercero', body('Uno'))
    const changeset = (await world.agent.createChangeset({ title: 'Translation' })).changeset.id
    const revision = await sql
      .prepare('SELECT head_rev FROM entries WHERE id = ?1')
      .bind(source.id)
      .first<string>('head_rev')
    const naming = (within: { changeset?: string }) =>
      edit(world, translation.id, 'Source', body('One'), {
        translatedFrom: { locale: 'es', ...(revision === null ? {} : { revision }) },
        ...within,
      }).then(
        () => 'saved',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )
    const original = await world.agent.updateDraft({
      id: translation.id,
      version: translation.version + 1,
      markdown: blogPost({ title: 'Source', translationGroup: 'pair' }, body('One', 'Two')),
      translatedFrom: { locale: 'es', ...(revision === null ? {} : { revision }) },
      changeset,
    })
    const first = await naming({ changeset })
    const replacement = await sql
      .prepare('SELECT head_rev FROM entries WHERE id = ?1')
      .bind(draft.id)
      .first<string>('head_rev')
    const renamed = await world.agent.updateDraft({
      id: translation.id,
      version: translation.version + 1,
      markdown: blogPost({ title: 'Source', translationGroup: 'pair' }, body('One', 'Two')),
      translatedFrom: { locale: 'es', ...(replacement === null ? {} : { revision: replacement }) },
      changeset,
    })
    await edit(world, translation.id, 'Source', body('One', 'Two', 'Three'), { changeset })

    const outside = await world.agent.compareTranslation({ id: translation.id })
    const inside = await world.agent.compareTranslation({ id: translation.id, changeset })

    expect([
      outside.outcome,
      outside.source?.id,
      outside.source?.from,
      outside.source?.against,
    ]).toEqual(['ok', source.id, revision, revision])
    expect([inside.outcome, inside.source?.id, inside.source?.against]).toEqual([
      'ok',
      draft.id,
      null,
    ])
    expect([original.outcome, renamed.outcome]).toEqual(['unchanged', 'saved'])
    expect([first, await naming({ changeset }), await naming({})]).toEqual([
      'invalid_input',
      'invalid_input',
      'saved',
    ])
  })

  it('keeps unchanged a translation whose source is the one its write would record, while a source scheduled with it would come first', async () => {
    const { world, source, translation } = await pair('compare-kept-source')
    const sql = routed(env.DB, world.tenant.key)
    const off = await world.agent.unpublish({ id: source.id })
    await sql
      .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
      .bind(source.id)
      .run()
    const draft = await write(world, 'es', 'tercero', 'Tercero', body('Uno'))
    const replacement = await sql
      .prepare('SELECT head_rev FROM entries WHERE id = ?1')
      .bind(draft.id)
      .first<string>('head_rev')
    const markdown = blogPost({ title: 'Source', translationGroup: 'pair' }, body('One', 'Two'))
    const named = await world.agent.updateDraft({
      id: translation.id,
      version: translation.version,
      markdown,
      translatedFrom: { locale: 'es', ...(replacement === null ? {} : { revision: replacement }) },
    })
    const scheduled = await world.agent.publish({
      id: source.id,
      version: off.entry?.version ?? 0,
      group: [{ id: translation.id, version: named.entry?.version ?? 0 }],
      publishAt: '2099-01-01T00:00:00.000Z',
    })
    const changeset = (await world.agent.createChangeset({ title: 'Same' })).changeset.id

    const again = await world.agent.updateDraft({
      id: translation.id,
      version: (named.entry?.version ?? 0) + 1,
      markdown,
      translatedFrom: { locale: 'es' },
      changeset,
    })

    expect([named.outcome, scheduled.outcome, again.outcome]).toEqual([
      'saved',
      'scheduled',
      'unchanged',
    ])
  })

  it.for([
    ['the ChangeSet breaks', true],
    ['the write breaks outside of a ChangeSet', false],
  ] as const)(
    'records and compares against the source that waits for its time alone, not one whose group %s',
    async ([, inChangeset]) => {
      const { world, source, translation } = await pair(`compare-group-broken-${inChangeset}`)
      const sql = routed(env.DB, world.tenant.key)
      const publishAt = '2099-01-01T00:00:00.000Z'
      const reserve = (id: string, group: string | null) =>
        sql.prepare('UPDATE entries SET translation_group = ?2 WHERE id = ?1').bind(id, group).run()
      const off = await world.agent.unpublish({ id: source.id })
      await world.agent.publish({
        id: source.id,
        version: off.entry?.version ?? 0,
        group: [at(translation)],
        publishAt,
      })
      await reserve(source.id, null)
      const other = await write(world, 'es', 'otro', 'Otro', body('Uno'))
      await world.agent.publish({ ...at(other), publishAt })
      await reserve(other.id, null)
      await reserve(source.id, 'pair')
      const revision = await sql
        .prepare('SELECT head_rev FROM entries WHERE id = ?1')
        .bind(other.id)
        .first<string>('head_rev')
      const changeset = inChangeset
        ? (await world.agent.createChangeset({ title: 'Broken' })).changeset.id
        : undefined
      const within = changeset === undefined ? {} : { changeset }
      await edit(world, translation.id, 'Source', body('One', 'Two', 'Three'), {
        ...within,
        translatedFrom: { locale: 'es' },
      })

      const inside = await world.agent.compareTranslation({ id: translation.id, ...within })

      expect([
        inside.outcome,
        inside.source?.id,
        inside.source?.from,
        inside.source?.against,
      ]).toEqual(['ok', other.id, revision, revision])
    },
  )

  it.each([
    ['unpublishes', 'origen'],
    ['moves', 'movido'],
  ])(
    'compares against nothing once a release that %s its scheduled source is live',
    async (change, slug) => {
      const world = await newHelp(`compare-${change}`, undefined, undefined, {
        blog: defineCollection({
          schema: z.looseObject({ title: z.string(), group: z.string() }),
          routes: { es: '/pares/:slug/', en: '/en/pairs/:slug/' },
          translations: { groupBy: 'group' },
        }),
      })
      const draft = async (locale: string, slug: string) => {
        const { entry } = await world.writer.createDraft({
          collection: 'blog',
          locale,
          slug,
          markdown: `---\ntitle: ${slug}\ngroup: pair\n---\n\nText.\n`,
        })
        if (entry === undefined) throw new Error(`no ${slug}`)
        return entry
      }
      const source = await draft('es', 'origen')
      const translation = await draft('en', 'source')
      await world.writer.publish({ ...at(source), publishAt: '2099-01-01T00:00:00.000Z' })
      const changeset = (await world.writer.createChangeset({ title: 'Never' })).changeset.id
      await (change === 'moves'
        ? world.writer.moveEntry({ id: source.id, version: source.version + 1, slug, changeset })
        : world.writer.unpublish({ id: source.id, changeset }))
      const asked = await world.writer.requestReview({ changeset })
      const seen = await world.seen(changeset)
      await world.approver.approveReview({ id: asked.changesetReview?.id ?? '', seen })
      const { generation } = seen
      const live = await world.approver.activateChangeset({ id: changeset, generation })

      const answer = await world.writer.compareTranslation({ id: translation.id })
      const after = (await world.writer.getEntry({ collection: 'blog', locale: 'es', slug })).entry

      expect([live.outcome, after?.status]).toEqual(['activated', 'draft'])
      expect([answer.source?.id, answer.source?.against]).toEqual([source.id, null])
    },
  )

  it('reads a revision a write names once, and looks for the source once when the write makes the entry', async () => {
    const { world, source, translation } = await pair('compare-reads-once')
    const content = siteSql(world.tenant.key)
    const asked: string[] = []
    const counting: D1Like = {
      prepare: (query) => {
        asked.push(query)
        return content.prepare(query)
      },
      batch: (statements) => content.batch(statements),
    }
    const writer = agent(world.context({}, sqlStore(counting, { clock: world.time.clock })))
    const foreign = await routed(env.DB, world.tenant.key)
      .prepare('SELECT head_rev FROM entries WHERE id = ?1')
      .bind(translation.id)
      .first<string>('head_rev')
    const named = { locale: 'es', revision: foreign ?? '' }
    const refusal = (write: Promise<unknown>) =>
      write.then(
        () => 'saved',
        (error: unknown) => (error instanceof HollwareError ? error.code : String(error)),
      )
    const counted = (part: string) => {
      const count = asked.filter((query) => query.includes(part)).length
      asked.length = 0
      return count
    }

    const updated = await refusal(
      writer.updateDraft({
        id: translation.id,
        version: translation.version,
        markdown: blogPost(
          { title: 'Source', translationGroup: 'pair' },
          body('One', 'Two', 'Three'),
        ),
        translatedFrom: named,
      }),
    )
    const revisionReads = counted('"revisions"."changeset_id" is null')
    const created = await refusal(
      writer.createDraft({
        collection: 'blog',
        locale: 'en',
        slug: 'alone',
        markdown: blogPost({ title: 'Alone', translationGroup: 'alone' }, body('One')),
        translatedFrom: named,
      }),
    )

    expect(asked.filter((query) => query.includes('"revisions"."changeset_id" is null'))).toEqual(
      [],
    )
    expect([updated, revisionReads, created, counted('"entries"."translation_group"')]).toEqual([
      'invalid_input',
      1,
      'invalid_input',
      2,
    ])
    await edit(world, source.id, 'Segundo', body('Dos'))
    const middle = await world.store.findEntryById(world.tenant.key, source.id, 'head')
    await edit(world, source.id, 'Tercero', body('Tres'))
    const original = await world.store.findEntryById(world.tenant.key, translation.id, 'head')
    const aligned = await writer.updateDraft({
      ...at(translation),
      markdown: original?.revision.markdown ?? '',
      translatedFrom: { locale: 'es', revision: middle?.revision.id ?? '' },
    })
    expect([aligned.outcome, counted('"revisions"."changeset_id" is null')]).toEqual(['saved', 1])
    const head = await world.store.findEntryById(world.tenant.key, source.id, 'head')
    const current = await writer.updateDraft({
      id: translation.id,
      version: aligned.entry?.version ?? 0,
      markdown: original?.revision.markdown ?? '',
      translatedFrom: { locale: 'es', revision: head?.revision.id ?? '' },
    })
    expect([current.outcome, counted('"revisions"."changeset_id" is null')]).toEqual(['saved', 0])
  })

  it('fails, and says no unchanged, when the read of the source its write would keep fails', async () => {
    const { world, translation } = await pair('compare-unreachable')
    const out = new Error('D1 is out of reach for now.')
    const content = siteSql(world.tenant.key)
    const failing = (statement: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(statement, {
        get: (target, name) => {
          if (name === 'bind') {
            return (...values: unknown[]) => failing(target.bind(...values))
          }
          if (name === 'all' || name === 'first' || name === 'raw' || name === 'run') {
            return async () => Promise.reject(out)
          }
          const value: unknown = Reflect.get(target, name)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    const unreachable: D1Like = {
      prepare: (query) =>
        query.includes('"translation_group"') && query.includes(' is not ?')
          ? failing(content.prepare(query))
          : content.prepare(query),
      batch: (statements) => content.batch(statements),
    }
    const writer = agent(world.context({}, sqlStore(unreachable, { clock: world.time.clock })))
    const again = {
      id: translation.id,
      version: translation.version,
      markdown: blogPost({ title: 'Source', translationGroup: 'pair' }, body('One', 'Two')),
      translatedFrom: { locale: 'es' },
    }

    const reached = await world.agent.updateDraft(again)
    const unreached = await writer.updateDraft(again).then(
      ({ outcome }) => outcome,
      (error: unknown) => (error instanceof Error ? error.cause : error),
    )

    expect([reached.outcome, unreached]).toEqual(['unchanged', out])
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

describe('get_translations', () => {
  const unreserve = (world: World, id: string) =>
    routed(env.DB, world.tenant.key)
      .prepare('UPDATE entries SET translation_group = NULL WHERE id = ?1')
      .bind(id)
      .run()

  it('answers a translation that waits for its time and reserves no group in the group it goes live in, with whether it is outdated', async () => {
    const { world, translation } = await pair('translations-waiting')
    await world.agent.publish({ ...at(translation), publishAt: '2099-01-01T00:00:00.000Z' })
    await unreserve(world, translation.id)

    const answer = await world.agent.getTranslations({
      collection: 'blog',
      translationGroup: 'pair',
    })

    const waiting = answer.entries?.find(({ id }) => id === translation.id)
    expect([waiting?.status, waiting?.translationGroup, waiting?.translationOutdated]).toEqual([
      'scheduled',
      'pair',
      false,
    ])
  })

  it('lists the entry a preview shows by the group of the revision it shows, when it reserves none', async () => {
    const { world, source, translation } = await pair('translations-preview')
    await unreserve(world, translation.id)
    const preview = agent(world.context({ view: { entry: translation.id } }))

    const answer = await preview.getTranslations({ collection: 'blog', translationGroup: 'pair' })

    expect(answer.entries?.map(({ id, translationGroup }) => [id, translationGroup])).toEqual([
      [translation.id, 'pair'],
      [source.id, 'pair'],
    ])
  })
})
