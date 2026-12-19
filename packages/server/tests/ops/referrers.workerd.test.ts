import { catalogRule, contracts, defineCollection } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { ContentStore } from '../../src/ports.ts'
import { newHelp } from './help.ts'
import { handlers } from '../../src/ops/index.ts'
import { runDueUnpublishes } from '../../src/schedule/run.ts'
import { ALL_SCOPES, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const referenceRule = catalogRule('reference')
if (referenceRule === undefined) throw new Error('no reference rule')
const authorOf = referenceRule.make({ field: 'author', collection: 'authors' }, 'error')
const spanishAuthorOf = referenceRule.make(
  { field: 'author', collection: 'authors', locale: 'es' },
  'error',
)

const more = {
  authors: defineCollection({
    schema: z.looseObject({ title: z.string().min(1) }),
    routes: { es: '/autores/:slug/', en: '/en/authors/:slug/' },
  }),
  books: defineCollection({
    schema: z.looseObject({ title: z.string().min(1), author: z.string() }),
    routes: { es: '/libros/:slug/', en: '/en/books/:slug/' },
    contracts: [authorOf],
  }),
  quotes: defineCollection({
    schema: z.looseObject({ title: z.string().min(1), author: z.string() }),
    routes: { es: '/citas/:slug/', en: '/en/quotes/:slug/' },
    contracts: [spanishAuthorOf, contracts.internalLinksResolve({ severity: 'warning' })],
  }),
  home: defineCollection({
    singleton: true,
    schema: z.looseObject({ title: z.string().min(1) }),
    routes: { es: '/', en: '/en/' },
  }),
  memos: defineCollection({
    schema: z.looseObject({ title: z.string().min(1) }),
    routes: { es: '/memos/:slug/', en: '/en/memos/:slug/' },
    contracts: [contracts.internalLinksResolve({ severity: 'warning' })],
  }),
}

const reading =
  (read: string[], pages: number[], asked: (readonly string[])[]) =>
  (store: ContentStore): ContentStore => ({
    ...store,
    referrers: async (...args) => {
      asked.push(args[2])
      const found = await store.referrers(...args)
      read.push(...found.map(({ id }) => id))
      pages.push(found.length)
      return found
    },
    redirectsTo: async (...args) => {
      asked.push(args[1])
      return store.redirectsTo(...args)
    },
    referencingIn: async (...args) => {
      asked.push(args[2])
      const found = await store.referencingIn(...args)
      read.push(...found.map(({ id }) => id))
      return found
    },
  })

async function linked(
  label: string,
  read: string[] = [],
  pages: number[] = [],
  asked: (readonly string[])[] = [],
) {
  const world = await newHelp(label, reading(read, pages, asked), undefined, more)
  const write = async (collection: string, slug: string, markdown: string) => {
    const created = await world.writer.createDraft({ collection, locale: 'es', slug, markdown })
    const entry = created.entry
    if (entry === undefined) throw new Error(`${slug}: ${JSON.stringify(created)}`)
    const published = await world.writer.publish({ id: entry.id, version: entry.version })
    if (published.outcome !== 'published') throw new Error(`${slug}: ${JSON.stringify(published)}`)
    return published.entry ?? entry
  }
  const pagos = await write('help', 'pagos', '---\ntitle: Pagos\n---\n\nCon tarjeta.\n')
  const indice = await write(
    'help',
    'indice',
    '---\ntitle: Índice\n---\n\n[Pagos](/ayuda/pagos/).\n',
  )
  const ana = await write('authors', 'ana', '---\ntitle: Ana\n---\n\nEscribe.\n')
  await write('books', 'libro', '---\ntitle: Libro\nauthor: ana\n---\n\nUn libro.\n')
  await write('memos', 'memo', '---\ntitle: Memo\n---\n\n[Pagos](/ayuda/pagos/).\n')
  const live = async (collection: string, slug: string) =>
    (await world.writer.getEntry({ collection, locale: 'es', slug })).entry
  return { world, pagos, indice, ana, live }
}

describe('a published entry another published entry links to or names', () => {
  it('is not unpublished while a link of error severity would break, and is once the link goes', async () => {
    const { world, pagos, indice, live } = await linked('referrers-unpublish')

    const refused = await world.writer.unpublish({ id: pagos.id })

    expect(refused.outcome).toBe('blocked')
    expect(
      refused.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.ok,
        verdict.errors.map((error) => error.code),
        verdict.warnings.map((warning) => warning.code),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['indice', false, ['internal-links-resolve.unpublished'], []],
        ['memo', true, [], ['internal-links-resolve.unpublished']],
      ]),
    )
    expect(refused.referrers).toHaveLength(2)
    expect((await live('help', 'pagos'))?.status).toBe('published')

    const current = await live('help', 'indice')
    await world.writer.updateDraft({
      id: indice.id,
      version: current?.version ?? 0,
      markdown: '---\ntitle: Índice\n---\n\nSin enlaces.\n',
    })
    await world.publishAll('indice')
    const asked = await world.writer.unpublish({ id: pagos.id })
    expect(asked.outcome).toBe('needs_acknowledgement')
    expect(asked.referrers?.map(({ entry }) => entry.slug)).toEqual(['memo'])
    expect((await live('help', 'pagos'))?.status).toBe('published')

    const done = await world.writer.unpublish({
      id: pagos.id,
      acknowledgeWarnings: [{ contract: 'internal-links-resolve', path: '/body' }],
    })
    expect(done.outcome).toBe('unpublished')
    expect((await live('help', 'pagos'))?.status).toBe('draft')
  })

  it('is not unpublished while a link of error severity would break, past pages of warnings it reads by twenty', async () => {
    const pages: number[] = []
    const { world, pagos } = await linked('referrers-paged', [], pages)
    const outcomes = new Set<string>()
    const slugs = Array.from({ length: 21 }, (_, at) => `memo-${String(at).padStart(2, '0')}`)
    for (const slug of slugs) {
      const created = await world.writer.createDraft({
        collection: 'memos',
        locale: 'es',
        slug,
        markdown: '---\ntitle: Memo\n---\n\n[Pagos](/ayuda/pagos/).\n',
      })
      const published = await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
      outcomes.add(published.outcome)
    }
    pages.length = 0

    const refused = await world.writer.unpublish({ id: pagos.id })

    expect([[...outcomes], refused.outcome, pages]).toEqual([['published'], 'blocked', [20, 3]])
    expect(refused.referrers?.map(({ entry }) => entry.slug).toSorted()).toEqual(
      ['indice', 'memo', ...slugs].toSorted(),
    )
  })

  it('is not scheduled off the site while a link of error severity would break, and the cron accepts a warning at its time', async () => {
    const { world, pagos, indice, live } = await linked('referrers-schedule')
    const refused = await world.writer.scheduleUnpublish({
      id: pagos.id,
      unpublishAt: '2026-12-31T00:00:00.000Z',
    })
    expect(refused.outcome).toBe('blocked')
    expect(refused.referrers?.map(({ entry }) => entry.slug)).toEqual(['indice'])

    await world.writer.updateDraft({
      id: indice.id,
      version: (await live('help', 'indice'))?.version ?? 0,
      markdown: '---\ntitle: Índice\n---\n\nSin enlaces.\n',
    })
    await world.publishAll('indice')
    const scheduled = await world.writer.scheduleUnpublish({
      id: pagos.id,
      unpublishAt: '2026-12-31T00:00:00.000Z',
    })
    expect(scheduled.outcome).toBe('scheduled')
    world.time.set('2027-01-01T00:00:00.000Z')
    await runDueUnpublishes({
      key: world.tenant.site.key,
      site: async () => world.tenant.site,
      store: world.plain,
      handlers,
      clock: world.time.clock,
      log: () => {},
      scopesOf: () => Promise.resolve(ALL_SCOPES),
    })
    expect((await live('help', 'pagos'))?.status).toBe('draft')
  })

  it('leaves the site at once for a time that passed, with the warnings of what links to it', async () => {
    const { world, pagos, indice, live } = await linked('referrers-past')
    await world.writer.updateDraft({
      id: indice.id,
      version: (await live('help', 'indice'))?.version ?? 0,
      markdown: '---\ntitle: Índice\n---\n\nSin enlaces.\n',
    })
    await world.publishAll('indice')

    const asked = await world.writer.unpublish({ id: pagos.id })
    const answer = await world.writer.scheduleUnpublish({
      id: pagos.id,
      unpublishAt: '2000-01-01T00:00:00.000Z',
    })

    expect([asked.outcome, answer.outcome]).toEqual(['needs_acknowledgement', 'unpublished'])
  })

  it('keeps its slug while a reference by slug of error severity names it, as a redirect does not serve a reference', async () => {
    const read: string[] = []
    const pages: number[] = []
    const asked: (readonly string[])[] = []
    const { world, ana, live } = await linked('referrers-move', read, pages, asked)
    const refused = await world.writer.moveEntry({
      id: ana.id,
      version: ana.version,
      slug: 'anita',
    })
    expect(refused.outcome).toBe('blocked')
    expect(
      refused.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map((error) => error.code),
      ]),
    ).toEqual([['libro', ['reference.missing']]])
    expect((await live('authors', 'ana'))?.slug).toBe('ana')

    const pagos = await live('help', 'pagos')
    read.length = 0
    pages.length = 0
    asked.length = 0
    const moved = await world.writer.moveEntry({
      id: pagos?.id ?? '',
      version: pagos?.version ?? 0,
      slug: 'cobros',
    })
    const renamed = [moved.outcome, [...read], [...pages], [...asked]]
    const off = await world.writer.unpublish({ id: pagos?.id ?? '' })
    expect(renamed).toEqual(['moved', [], [], []])
    expect([
      off.outcome,
      off.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map((error) => error.code),
        verdict.warnings.map((warning) => warning.code),
      ]),
    ]).toEqual([
      'blocked',
      [
        ['indice', ['internal-links-resolve.missing'], []],
        ['memo', [], ['internal-links-resolve.missing']],
      ],
    ])
  })

  it('keeps its slug while a reference fixed to its locale names it from another', async () => {
    const { world, ana } = await linked('referrers-fixed-locale')
    const created = await world.writer.createDraft({
      collection: 'quotes',
      locale: 'en',
      slug: 'quote',
      markdown: '---\ntitle: Quote\nauthor: ana\n---\n\nSaid.\n',
    })
    const published = await world.writer.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })

    const refused = await world.writer.moveEntry({
      id: ana.id,
      version: ana.version,
      slug: 'anita',
    })
    const kept = await world.writer.unpublish({ id: ana.id })

    expect([
      published.outcome,
      refused.outcome,
      refused.referrers?.map(({ entry }) => entry.slug),
      kept.outcome,
      kept.referrers?.map(({ entry }) => entry.slug),
    ]).toEqual(['published', 'blocked', ['libro', 'quote'], 'blocked', ['quote', 'libro']])
  })

  it('leaves the site reading none of the pages that name its slug in another locale', async () => {
    const read: string[] = []
    const { world } = await linked('referrers-locale', read)
    const outcomes = new Set<string>()
    const publish = async (collection: string, locale: string, slug: string, markdown: string) => {
      const created = await world.writer.createDraft({ collection, locale, slug, markdown })
      const published = await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
      outcomes.add(published.outcome)
      return created.entry?.id ?? ''
    }
    const english = await publish('authors', 'en', 'ana', '---\ntitle: Ana\n---\n\nWrites.\n')
    for (const index of Array.from({ length: 21 }, (_, at) => at)) {
      await publish(
        'books',
        'es',
        `libro-${index}`,
        '---\ntitle: Libro\nauthor: ana\n---\n\nUno.\n',
      )
    }
    read.length = 0

    const off = await world.writer.unpublish({ id: english })

    expect([[...outcomes], off.outcome, read]).toEqual([['published'], 'unpublished', []])
  })

  it('is not taken off by a review that leaves a link of error severity behind', async () => {
    const { world, pagos, indice } = await linked('referrers-group')
    const nueva = await world.page('nueva')
    const asked = await world.writer.requestReview({
      id: nueva.id,
      version: nueva.version,
      unpublish: [{ id: pagos.id, version: pagos.version }],
    })
    expect([asked.outcome, asked.failedEntry]).toEqual(['blocked', indice.id])
    expect(asked.verdict?.errors.map((error) => error.code)).toEqual([
      'internal-links-resolve.unpublished',
    ])

    const both = await world.writer.requestReview({
      id: nueva.id,
      version: nueva.version,
      unpublish: [
        { id: pagos.id, version: pagos.version },
        { id: indice.id, version: indice.version },
      ],
      acknowledgeWarnings: [{ contract: 'internal-links-resolve', path: '/body' }],
    })
    expect(both.outcome).toBe('pending_review')
  })

  it('is not unpublished while a link to its fixed path would break, with its last slash or without, the home page a singleton holds', async () => {
    const { world } = await linked('referrers-singleton')
    const write = async (collection: string, slug: string, markdown: string) => {
      const created = await world.writer.createDraft({ collection, locale: 'es', slug, markdown })
      const published = await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
      return [published.outcome, created.entry?.id ?? '']
    }
    const [home = '', inicio = ''] = await write(
      'home',
      'inicio',
      '---\ntitle: Inicio\n---\n\nHola.\n',
    )
    const [portada = ''] = await write(
      'help',
      'portada',
      '---\ntitle: Portada\n---\n\nVuelve al [comienzo](/).\n',
    )
    const english = await world.writer.createDraft({
      collection: 'home',
      locale: 'en',
      slug: 'welcome',
      markdown: '---\ntitle: Welcome\n---\n\nHello.\n',
    })
    const welcome = await world.writer.publish({
      id: english.entry?.id ?? '',
      version: english.entry?.version ?? 0,
    })
    const [bare = ''] = await write('help', 'sin-barra', '---\ntitle: Sin\n---\n\n[Home](/en)\n')
    const [slashed = ''] = await write(
      'help',
      'con-barra',
      '---\ntitle: Con\n---\n\n[Home](/en/)\n',
    )

    const refused = await world.writer.unpublish({ id: inicio })
    const kept = await world.writer.unpublish({ id: english.entry?.id ?? '' })

    expect([
      home,
      portada,
      welcome.outcome,
      bare,
      slashed,
      refused.outcome,
      refused.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map((error) => error.code),
      ]),
      kept.outcome,
      kept.referrers?.map(({ entry }) => entry.slug).toSorted(),
    ]).toEqual([
      'published',
      'published',
      'published',
      'published',
      'published',
      'blocked',
      [['portada', ['internal-links-resolve.unpublished']]],
      'blocked',
      ['con-barra', 'sin-barra'],
    ])
  })

  it('lets a ChangeSet unpublish a page and rename another that an old link reaches through a redirect', async () => {
    const { world, pagos, live } = await linked('referrers-redirect-kept')
    const moved = await world.writer.moveEntry({
      id: pagos.id,
      version: pagos.version,
      slug: 'cobros',
    })
    const created = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'suelto',
      markdown: '---\ntitle: Suelto\n---\n\nSolo.\n',
    })
    const loose = await world.writer.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    const id = (await world.writer.createChangeset({ title: 'Tidy' })).changeset.id
    const cobros = await live('help', 'cobros')
    const renamed = await world.writer.moveEntry({
      id: pagos.id,
      version: cobros?.version ?? 0,
      slug: 'tarifas',
      changeset: id,
    })
    await world.writer.unpublish({ id: created.entry?.id ?? '', changeset: id })

    const read = await world.writer.getChangeset({ id })

    expect([moved.outcome, loose.outcome, renamed.outcome, read.referrers]).toEqual([
      'moved',
      'published',
      'moved',
      [],
    ])
  })

  it('searches the text once for a slug that a ChangeSet unpublishes in two locales, and judges each locale', async () => {
    const asked: (readonly string[])[] = []
    const { world, ana } = await linked('referrers-two-locales', [], [], asked)
    const english = await world.writer.createDraft({
      collection: 'authors',
      locale: 'en',
      slug: 'ana',
      markdown: '---\ntitle: Ana\n---\n\nWrites.\n',
    })
    const published = await world.writer.publish({
      id: english.entry?.id ?? '',
      version: english.entry?.version ?? 0,
    })
    const id = (await world.writer.createChangeset({ title: 'Ana leaves' })).changeset.id
    await world.writer.unpublish({ id: ana.id, changeset: id })
    await world.writer.unpublish({ id: english.entry?.id ?? '', changeset: id })
    asked.length = 0

    const read = await world.writer.getChangeset({ id })

    expect([
      published.outcome,
      asked.filter((one) => !one.some((text) => text.includes('/') || text.startsWith('ent_'))),
      read.referrers?.map(({ entry }) => `${entry.locale}/${entry.slug}`),
    ]).toEqual(['published', [['ana']], ['es/libro']])
  })

  it('blocks the activation of a ChangeSet that unpublishes it, and get_changeset names the referrers', async () => {
    const { world, pagos, ana, live } = await linked('referrers-changeset')
    const id = (await world.writer.createChangeset({ title: 'Cleanup' })).changeset.id
    await world.writer.unpublish({ id: pagos.id, changeset: id })
    const memo = await world.writer.getEntry({
      collection: 'memos',
      locale: 'es',
      slug: 'memo',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: memo.entry?.id ?? '',
      version: memo.entry?.version ?? 0,
      markdown: '---\ntitle: Memo\n---\n\nSin enlaces.\n',
      changeset: id,
    })
    const current = await world.writer.getEntry({
      collection: 'authors',
      locale: 'es',
      slug: 'ana',
      changeset: id,
    })
    await world.writer.moveEntry({
      id: ana.id,
      version: current.entry?.version ?? 0,
      slug: 'anita',
      changeset: id,
    })

    const read = await world.writer.getChangeset({ id })
    expect(
      read.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map((error) => error.code),
        verdict.warnings.map((warning) => warning.code),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['indice', ['internal-links-resolve.unpublished'], []],
        ['libro', ['reference.missing'], []],
      ]),
    )
    expect(read.referrers).toHaveLength(2)

    const asked = await world.writer.requestReview({ changeset: id })
    const decided = await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(id),
    })
    expect(decided.outcome).toBe('approved')
    const generation = (await world.writer.getChangeset({ id })).changeset?.generation ?? -1
    const refused = await world.approver.activateChangeset({ id, generation })
    expect(refused.outcome).toBe('blocked')
    expect(['indice', 'libro']).toContain(
      read.referrers?.find(({ entry }) => entry.id === refused.failedEntry)?.entry.slug,
    )
    expect((await live('help', 'pagos'))?.status).toBe('published')
    expect((await live('authors', 'ana'))?.slug).toBe('ana')
  })

  it('is named by the slug the site publishes when a ChangeSet renames it and takes it off', async () => {
    const { world, ana } = await linked('referrers-renamed-off')
    const id = (await world.writer.createChangeset({ title: 'Off' })).changeset.id
    await world.writer.moveEntry({
      id: ana.id,
      version: ana.version,
      slug: 'anita',
      changeset: id,
    })
    await world.writer.unpublish({ id: ana.id, changeset: id })

    const read = await world.writer.getChangeset({ id })

    expect(
      read.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map((error) => error.code),
      ]),
    ).toEqual([['libro', ['reference.missing']]])
  })
})
