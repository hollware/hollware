import {
  catalogRule,
  contracts,
  defineCollection,
  defineConfig,
  resolveConfig,
} from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { recordLinks } from '../../src/db/links.ts'
import { linkKey } from '../../src/ops/referrers.ts'
import type { ContentStore } from '../../src/ports.ts'
import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { runDueUnpublishes } from '../../src/schedule/run.ts'
import { agent, ALL_SCOPES, warmUpComark } from './support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const referenceRule = catalogRule('reference')
if (referenceRule === undefined) throw new Error('no reference rule')
const authorOf = referenceRule.make({ field: 'author', collection: 'authors' }, 'error')
const spanishAuthorOf = referenceRule.make(
  { field: 'author', collection: 'authors', locale: 'es' },
  'error',
)
const loopOf = referenceRule.make({ field: 'again', collection: 'loops' }, 'error')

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
  loops: defineCollection({
    schema: z.looseObject({ title: z.string().min(1), again: z.string().optional() }),
    routes: { es: '/bucles/:slug/', en: '/en/loops/:slug/' },
    contracts: [loopOf],
  }),
}

function spanishOnly(key: string, books: ReturnType<typeof defineCollection>) {
  const plain = z.looseObject({ title: z.string().min(1) })
  const site = resolveConfig(
    defineConfig({
      sites: {
        [key]: {
          locales: ['es'],
          defaultLocale: 'es',
          collections: {
            authors: defineCollection({ schema: plain, routes: { es: '/autores/:slug/' } }),
            books,
            quotes: defineCollection({
              schema: z.looseObject({ title: z.string().min(1), author: z.string() }),
              routes: { es: '/citas/:slug/' },
              contracts: [spanishAuthorOf, contracts.internalLinksResolve()],
            }),
          },
        },
      },
    }),
  ).sites.get(key)
  if (site === undefined) throw new Error(`no site ${key}`)
  return site
}

const fails: {
  lookups: boolean
  race: (() => Promise<unknown>) | null
  unlinked: (() => Promise<unknown>) | null
} = {
  lookups: false,
  race: null,
  unlinked: null,
}

const reading =
  (read: string[], pages: number[], asked: (readonly string[])[]) =>
  (store: ContentStore): ContentStore => ({
    ...store,
    linksTo: async (...args) => {
      asked.push(args[1].keys)
      const found = await store.linksTo(...args)
      read.push(...found.map(({ id }) => id))
      pages.push(found.length)
      return found
    },
    unlinked: async (...args) => {
      const found = await store.unlinked(...args)
      const unlinked = found.length === 0 ? fails.unlinked : null
      if (unlinked !== null) fails.unlinked = null
      await unlinked?.()
      return found
    },
    referencingIn: async (...args) => {
      asked.push(args[2])
      const found = await store.referencingIn(...args)
      read.push(...found.map(({ id }) => id))
      const race = fails.race
      fails.race = null
      await race?.()
      return found
    },
    lookup: (...args) => {
      const lookup = store.lookup(...args)
      return {
        ...lookup,
        lookupMany: async (refs) => {
          if (fails.lookups) throw new Error('The site store did not answer')
          return lookup.lookupMany(refs)
        },
      }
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

  it('names in the verdict of each page that keeps it the rules that page is checked by', async () => {
    const { world, pagos } = await linked('referrers-hash')
    const checked = async (collection: string, slug: string) =>
      (
        await world.writer.validate({
          collection,
          locale: 'es',
          slug,
          markdown: '---\ntitle: Otra\n---\n\nSin enlaces.\n',
        })
      ).verdict.contractsHash

    const refused = await world.writer.unpublish({ id: pagos.id })

    const help = await checked('help', 'otra')
    const memos = await checked('memos', 'otra')
    expect(help).not.toBe(memos)
    expect(
      refused.referrers
        ?.map(({ entry, verdict }) => [entry.slug, verdict.contractsHash])
        .toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ['indice', help],
      ['memo', memos],
    ])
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
    ]).toEqual(['published', 'blocked', ['libro', 'quote'], 'blocked', ['libro', 'quote']])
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

  it('judges in each locale the pages that name a slug a ChangeSet unpublishes in two locales', async () => {
    const { world, ana } = await linked('referrers-two-locales')
    const publish = async (collection: string, locale: string, slug: string, markdown: string) => {
      const created = await world.writer.createDraft({ collection, locale, slug, markdown })
      const published = await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
      return [published.outcome, created.entry?.id ?? '']
    }
    const [english = '', anne = ''] = await publish(
      'authors',
      'en',
      'ana',
      '---\ntitle: Ana\n---\n\nWrites.\n',
    )
    const [book = ''] = await publish(
      'books',
      'en',
      'book',
      '---\ntitle: Book\nauthor: ana\n---\n\nA book.\n',
    )
    const id = (await world.writer.createChangeset({ title: 'Ana leaves' })).changeset.id
    await world.writer.unpublish({ id: ana.id, changeset: id })
    await world.writer.unpublish({ id: anne, changeset: id })

    const read = await world.writer.getChangeset({ id })

    expect([
      english,
      book,
      read.referrers
        ?.map(({ entry, verdict }) => [
          `${entry.locale}/${entry.slug}`,
          verdict.errors.map(({ code, path }) => `${code} ${path}`),
        ])
        .toSorted(),
    ]).toEqual([
      'published',
      'published',
      [
        ['en/book', ['reference.unpublished /frontmatter/author']],
        ['es/libro', ['reference.unpublished /frontmatter/author']],
      ],
    ])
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

  it('is not unpublished while a link spelled with percent-escapes would break', async () => {
    const { world, pagos } = await linked('referrers-encoded')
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
    const created = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'escapado',
      markdown: '---\ntitle: Escapado\n---\n\n[Home](/%65n/) y [Pagos](/ayuda/%70agos/).\n',
    })
    const escaped = await world.writer.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })

    const home = await world.writer.unpublish({ id: english.entry?.id ?? '' })
    const off = await world.writer.unpublish({ id: pagos.id })

    expect([
      welcome.outcome,
      escaped.outcome,
      home.outcome,
      home.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map(({ params }) => params?.['href']),
      ]),
      off.outcome,
      off.referrers
        ?.filter(({ entry }) => entry.slug === 'escapado')
        .map(({ verdict }) => verdict.errors.map(({ params }) => params?.['href'])),
    ]).toEqual([
      'published',
      'published',
      'blocked',
      [['escapado', ['/%65n/']]],
      'blocked',
      [['/ayuda/%70agos/']],
    ])
  })

  it('counts a nested link by its whole path and the redirect of that path before one of its slug', async () => {
    const { world, pagos, live } = await linked('referrers-nested')
    const page = async (slug: string, parent?: string, markdown?: string) => {
      const created = await world.writer.createDraft({
        collection: 'help',
        locale: 'es',
        slug,
        markdown: markdown ?? `---\ntitle: ${slug}\n---\n\nTexto.\n`,
        ...(parent === undefined ? {} : { parent }),
      })
      const published = await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
      if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
      return { id: created.entry?.id ?? '', version: published.entry?.version ?? 0 }
    }
    const move = async (entry: { id: string; version: number }, slug: string) =>
      (await world.writer.moveEntry({ id: entry.id, version: entry.version, slug })).outcome
    await page('a')
    const ax = await page('x', 'a')
    await page('n', 'a')
    const deep = await page('y', 'n')
    await page('lector', undefined, '---\ntitle: Lector\n---\n\n[X](/ayuda/a/x/).\n')
    for (const [slug, href] of [
      ['codificado', '/ayuda/a%2Fx/'],
      ['hondo', '/ayuda/a/n%2Fy/'],
    ] as const) {
      const memo = await world.writer.createDraft({
        collection: 'memos',
        locale: 'es',
        slug,
        markdown: `---\ntitle: ${slug}\n---\n\n[X](${href}).\n`,
      })
      const first = await world.writer.publish({
        id: memo.entry?.id ?? '',
        version: memo.entry?.version ?? 0,
      })
      await world.writer.publish({
        id: memo.entry?.id ?? '',
        version: memo.entry?.version ?? 0,
        acknowledgeWarnings:
          first.verdict?.warnings.map(({ contract, path }) => ({ contract, path })) ?? [],
      })
    }
    const renamed = [
      await move(ax, 'z'),
      await move(deep, 'w'),
      await move({ id: pagos.id, version: pagos.version }, 'cobros'),
    ]
    await page('b')
    const bx = await page('x', 'b')
    await page('cuenta')
    const child = await page('pagos', 'cuenta')
    const tarifas = await move(child, 'tarifas')

    const z = await world.writer.unpublish({ id: ax.id })
    const w = await world.writer.unpublish({ id: deep.id })
    const elsewhere = await world.writer.unpublish({ id: bx.id })
    const sibling = await world.writer.unpublish({ id: child.id })
    const cobros = await world.writer.unpublish({ id: pagos.id })

    expect([
      renamed,
      tarifas,
      [z.outcome, z.referrers?.map(({ entry }) => entry.slug).toSorted()],
      [w.outcome, w.referrers?.map(({ entry }) => entry.slug)],
      elsewhere.outcome,
      sibling.outcome,
      [cobros.outcome, cobros.referrers?.map(({ entry }) => entry.slug).toSorted()],
      (await live('help', 'cobros'))?.status,
    ]).toEqual([
      ['moved', 'moved', 'moved'],
      'moved',
      ['blocked', ['codificado', 'lector']],
      ['needs_acknowledgement', ['hondo']],
      'unpublished',
      'unpublished',
      ['blocked', ['indice', 'memo']],
      'published',
    ])
  })

  it('follows the redirect to a page republished by the same review', async () => {
    const { world, pagos, live } = await linked('referrers-republish')
    await world.writer.moveEntry({ id: pagos.id, version: pagos.version, slug: 'cobros' })
    const replacement = await world.page('pagos')
    const taken = await world.writer.publish({ id: replacement.id, version: replacement.version })
    const retired = await world.writer.unpublish({ id: pagos.id })
    expect([taken.outcome, retired.outcome]).toEqual(['published', 'unpublished'])
    const cobros = await live('help', 'cobros')
    const asked = await world.writer.requestReview({
      id: pagos.id,
      version: cobros?.version ?? 0,
      unpublish: [{ id: replacement.id, version: taken.entry?.version ?? 0 }],
    })
    expect(asked.outcome).toBe('pending_review')
  })

  it('unpublishes a page that took the path a renamed page left, past links the redirect of that path keeps', async () => {
    const { world, pagos } = await linked('referrers-redirect-kept')
    const moved = await world.writer.moveEntry({
      id: pagos.id,
      version: pagos.version,
      slug: 'cobros',
    })
    const created = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      markdown: '---\ntitle: Pagos nuevos\n---\n\nOtra página.\n',
    })
    const taken = await world.writer.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })

    const off = await world.writer.unpublish({ id: created.entry?.id ?? '' })
    const cobros = await world.writer.unpublish({ id: pagos.id })

    expect([
      moved.outcome,
      taken.outcome,
      [off.outcome, off.referrers ?? []],
      [cobros.outcome, cobros.referrers?.map(({ entry }) => entry.slug).toSorted()],
    ]).toEqual(['moved', 'published', ['unpublished', []], ['blocked', ['indice', 'memo']]])
  })

  it('keeps the loose redirect when a former publication would shadow it with a draft', async () => {
    const { world, pagos } = await linked('loose-shadow')
    await world.writer.moveEntry({ id: pagos.id, version: pagos.version, slug: 'cobros' })
    await routed(env.DB, world.tenant.site.key)
      .prepare(
        "UPDATE redirects SET from_path='antes/pagos' WHERE site_id=?1 AND from_slug='pagos'",
      )
      .bind(world.tenant.site.key)
      .run()
    const made = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      markdown: '---\ntitle: Nuevos\n---\n\nOtros.\n',
    })
    const id = made.entry?.id ?? ''
    await world.writer.publish({ id, version: made.entry?.version ?? 0 })
    const off = await world.writer.unpublish({ id })
    const read = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
    const moved = await world.writer.moveEntry({
      id,
      version: read.entry?.version ?? 0,
      slug: 'tarifas',
    })
    expect([off.outcome, moved.outcome]).toEqual(['unpublished', 'blocked'])
  })

  it('is unpublished though a redirect a link follows reaches it, in a locale the site no longer routes', async () => {
    const { world } = await linked('referrers-pathless')
    const anne = await world.writer.createDraft({
      collection: 'authors',
      locale: 'en',
      slug: 'anne',
      markdown: '---\ntitle: Anne\n---\n\nWrites.\n',
    })
    const shown = await world.writer.publish({
      id: anne.entry?.id ?? '',
      version: anne.entry?.version ?? 0,
    })
    await routed(env.DB, world.tenant.site.key)
      .prepare(
        `INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
          VALUES ('rdr_PATHLESS', ?1, 'authors', 'es', 'vieja', 'vieja', ?2, ?3, ?3)`,
      )
      .bind(world.tenant.site.key, anne.entry?.id ?? '', '2026-12-19T00:00:00.000Z')
      .run()
    const cita = await world.writer.createDraft({
      collection: 'quotes',
      locale: 'es',
      slug: 'cita',
      markdown: '---\ntitle: Cita\nauthor: ana\n---\n\nDe [la vieja](/autores/vieja/).\n',
    })
    const entry = { id: cita.entry?.id ?? '', version: cita.entry?.version ?? 0 }
    const first = await world.writer.publish(entry)
    const quoted = await world.writer.publish({
      ...entry,
      acknowledgeWarnings:
        first.verdict?.warnings.map(({ contract, path }) => ({ contract, path })) ?? [],
    })
    const spanish = agent({
      ...world.context(),
      site: spanishOnly(
        world.tenant.site.key,
        defineCollection({
          schema: z.looseObject({ title: z.string().min(1), author: z.string() }),
          routes: { es: '/libros/:slug/' },
          contracts: [authorOf],
        }),
      ),
    })

    const off = await spanish.unpublish({ id: anne.entry?.id ?? '' })

    expect([shown.outcome, quoted.outcome, off.outcome, off.referrers ?? []]).toEqual([
      'published',
      'published',
      'unpublished',
      [],
    ])
  })

  it('is not unpublished while a link breaks, though eleven thousand long slugs redirect to it', async () => {
    const { world, pagos } = await linked('referrers-many-redirects')
    await routed(env.DB, world.tenant.site.key)
      .prepare(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 11000)
          INSERT INTO redirects (id, site_id, collection, locale, from_slug, from_path, entry_id, created_at, updated_at)
          SELECT 'rdr_' || i, ?1, 'help', 'es', printf('%.190c-%d', 'a', i), printf('%.190c-%d', 'a', i), ?2, ?3, ?3 FROM n`,
      )
      .bind(world.tenant.site.key, pagos.id, '2026-12-19T00:00:00.000Z')
      .run()
    const alias = await world.writer.createDraft({
      collection: 'memos',
      locale: 'es',
      slug: 'alias',
      markdown: `---\ntitle: Alias\n---\n\n[Pagos](/ayuda/${'a'.repeat(190)}-10999/).\n`,
    })
    const entry = { id: alias.entry?.id ?? '', version: alias.entry?.version ?? 0 }
    const first = await world.writer.publish(entry)
    const aliased = await world.writer.publish({
      ...entry,
      acknowledgeWarnings:
        first.verdict?.warnings.map(({ contract, path }) => ({ contract, path })) ?? [],
    })

    const off = await world.writer.unpublish({ id: pagos.id })

    expect([
      aliased.outcome,
      off.outcome,
      off.referrers?.map(({ entry }) => entry.slug).toSorted(),
    ]).toEqual(['published', 'blocked', ['alias', 'indice', 'memo']])
  })

  it('takes nothing off while the store cannot say whether a page it names stays published', async () => {
    const { world, ana, live } = await linked('referrers-unanswered')
    fails.lookups = true
    const off = await world.writer.unpublish({ id: ana.id }).then(
      (answer) => answer.outcome,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
    fails.lookups = false

    expect([off, (await live('authors', 'ana'))?.status]).toEqual([
      'The site store did not answer',
      'published',
    ])
  })

  it('keeps the slug of a page whose own reference names it, and unpublishes it', async () => {
    const { world, live } = await linked('referrers-self')
    const created = await world.writer.createDraft({
      collection: 'loops',
      locale: 'es',
      slug: 'loop',
      markdown: '---\ntitle: Loop\n---\n\nUna vez.\n',
    })
    const id = created.entry?.id ?? ''
    const first = await world.writer.publish({ id, version: created.entry?.version ?? 0 })
    const again = await world.writer.updateDraft({
      id,
      version: first.entry?.version ?? 0,
      markdown: '---\ntitle: Loop\nagain: loop\n---\n\nOtra vez.\n',
    })
    const published = await world.writer.publish({ id, version: again.entry?.version ?? 0 })

    const renamed = await world.writer.moveEntry({
      id,
      version: published.entry?.version ?? 0,
      slug: 'loop-2',
    })
    const off = await world.writer.unpublish({ id })

    expect([
      published.outcome,
      renamed.outcome,
      renamed.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.map(({ code, path }) => `${code} ${path}`),
      ]),
      off.outcome,
      (await live('loops', 'loop'))?.status,
    ]).toEqual([
      'published',
      'blocked',
      [['loop', ['reference.missing /frontmatter/again']]],
      'unpublished',
      'draft',
    ])
  })

  it('is kept on the site by no page of a locale the site no longer has', async () => {
    const { world, ana } = await linked('referrers-gone-locale')
    const created = await world.writer.createDraft({
      collection: 'quotes',
      locale: 'en',
      slug: 'quote',
      markdown: '---\ntitle: Quote\nauthor: ana\n---\n\nSaid by [Ana](/autores/ana/).\n',
    })
    const quoted = await world.writer.publish({
      id: created.entry?.id ?? '',
      version: created.entry?.version ?? 0,
    })
    const spanish = agent({
      ...world.context(),
      site: spanishOnly(
        world.tenant.site.key,
        defineCollection({
          schema: z.looseObject({ title: z.string().min(1), author: z.string() }),
          routes: { es: '/libros/:slug/' },
          contracts: [authorOf],
        }),
      ),
    })

    const renamed = await spanish.moveEntry({ id: ana.id, version: ana.version, slug: 'anita' })
    const off = await spanish.unpublish({ id: ana.id })

    expect([
      quoted.outcome,
      renamed.outcome,
      renamed.referrers?.map(({ entry }) => entry.slug),
      off.outcome,
      off.referrers?.map(({ entry }) => entry.slug),
    ]).toEqual(['published', 'blocked', ['libro'], 'blocked', ['libro']])
  })

  it('rechecks a rename when another writer publishes a fallback link before the batch', async () => {
    const { world, pagos } = await linked('referrers-late-link')
    const context = world.context()
    const site = { ...context.site, localeFallbacks: new Map([['en', ['es']]]) }
    const writer = agent({ ...context, site })
    const english = await writer.createDraft({
      collection: 'help',
      locale: 'en',
      slug: 'pagos',
      markdown: '---\ntitle: Payments\n---\n\nEnglish.\n',
    })
    const target = { id: english.entry?.id ?? '', version: english.entry?.version ?? 0 }
    await writer.publish(target)
    const created = await writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'late',
      markdown: '---\ntitle: Late\n---\n\n[Pagos](/en/help/pagos/).\n',
    })
    const moving = agent({
      ...context,
      site,
      store: {
        ...context.store,
        moveEntry: async (...args) => {
          const published = await writer.publish({
            id: created.entry?.id ?? '',
            version: created.entry?.version ?? 0,
          })
          expect(published.outcome).toBe('published')
          expect((await writer.unpublish({ id: target.id })).outcome).toBe('unpublished')
          return context.store.moveEntry(...args)
        },
      },
    })
    const renamed = await moving.moveEntry({ id: pagos.id, version: pagos.version, slug: 'cobros' })
    expect(renamed).toMatchObject({ outcome: 'blocked', referrers: [{ entry: { slug: 'late' } }] })
  })

  it('is kept on the site by a link to a locale whose readers fall back to it, and taken off past one that falls back to another', async () => {
    const { world } = await linked('referrers-fallbacks')
    const fallen = agent({
      ...world.context(),
      site: { ...world.tenant.site, localeFallbacks: new Map([['en', ['es']]]) },
    })
    const publish = async (collection: string, locale: string, slug: string, body: string) => {
      const created = await world.writer.createDraft({
        collection,
        locale,
        slug,
        markdown: `---\ntitle: ${slug}\n---\n\n${body}\n`,
      })
      const entry = { id: created.entry?.id ?? '', version: created.entry?.version ?? 0 }
      const first = await world.writer.publish(entry)
      const warned = first.verdict?.warnings.map(({ contract, path }) => ({ contract, path }))
      return first.outcome === 'needs_acknowledgement'
        ? world.writer.publish({ ...entry, acknowledgeWarnings: warned ?? [] })
        : first
    }
    await publish('memos', 'es', 'puente', '[Pagos](/en/help/pagos/).')
    const english = await publish('help', 'en', 'pagos', 'With a card.')
    await publish('help', 'es', 'enlace', '[Payments](/en/help/pagos/).')
    const pagos = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })

    const withSpanish = await fallen.unpublish({ id: english.entry?.id ?? '' })
    const renamed = await fallen.moveEntry({
      id: pagos.entry?.id ?? '',
      version: pagos.entry?.version ?? 0,
      slug: 'cobros',
    })
    expect(renamed.referrers?.map(({ entry }) => entry.slug).toSorted()).toEqual(['enlace'])
    const spanish = await fallen.unpublish({ id: pagos.entry?.id ?? '' })

    expect([
      withSpanish.outcome,
      spanish.outcome,
      spanish.referrers?.map(({ entry }) => entry.slug).toSorted(),
    ]).toEqual(['unpublished', 'blocked', ['enlace', 'indice', 'memo', 'puente']])
  })

  it('asks to acknowledge a reference of warning severity, though its page no longer fits its schema', async () => {
    const { world, ana } = await linked('referrers-warning-schema')
    const spanish = agent({
      ...world.context(),
      site: spanishOnly(
        world.tenant.site.key,
        defineCollection({
          schema: z.looseObject({
            title: z.string().min(1),
            author: z.string(),
            pages: z.number(),
          }),
          routes: { es: '/libros/:slug/' },
          contracts: [referenceRule.make({ field: 'author', collection: 'authors' }, 'warning')],
        }),
      ),
    })

    const off = await spanish.unpublish({ id: ana.id })
    const renamed = await spanish.moveEntry({ id: ana.id, version: ana.version, slug: 'anita' })

    expect([
      off.outcome,
      off.referrers?.map(({ entry, verdict }) => [
        entry.slug,
        verdict.errors.length,
        verdict.warnings.map(({ contract, path }) => `${contract} ${path}`),
      ]),
      renamed.outcome,
    ]).toEqual([
      'needs_acknowledgement',
      [['libro', 0, ['reference /frontmatter/author']]],
      'moved',
    ])
  })

  it('keeps the links of a published revision that a late fill of the revision before it reads', async () => {
    const { world, indice } = await linked('referrers-late-fill')
    const { store } = world.context()
    const site = world.tenant.site.key
    const unread = async () =>
      (await store.unlinked(site, ['help'], 'r', 20)).filter(({ id }) => id === indice.id)
    const fill = (rows: Awaited<ReturnType<typeof unread>>) =>
      store.recordLinks(
        site,
        'r',
        rows.map((row) => ({
          ...row,
          links: [{ target: 'help/es/pagos', href: '/ayuda/pagos/' }],
        })),
      )
    const held = async () =>
      (
        await routed(env.DB, site)
          .prepare(
            'SELECT DISTINCT revision_id AS revision FROM published_links WHERE site_id = ?1 AND entry_id = ?2',
          )
          .bind(site, indice.id)
          .all()
      ).results
    const early = await unread()
    await fill(early)
    const saved = await world.writer.updateDraft({
      id: indice.id,
      version: indice.version,
      markdown: '---\ntitle: Índice\n---\n\n[Pagos](/ayuda/pagos/), otra vez.\n',
    })
    await world.writer.publish({ id: indice.id, version: saved.entry?.version ?? 0 })
    const dropped = await held()
    const late = await unread()

    await fill(late)
    await fill(early)

    expect([
      early.length,
      dropped,
      late.map(({ revision }) => revision === early[0]?.revision),
      await unread(),
      (
        await store.linksTo(site, {
          routes: 'r',
          keys: ['help/es/pagos'],
          to: [],
          after: '',
          limit: 20,
        })
      ).map(({ id }) => id),
      (await held()).map(({ revision }) => revision === late[0]?.revision),
    ]).toEqual([1, [], [false], [], [indice.id], [true]])
  })

  it('reads again the links of a revision the pipeline parses again, and keeps none a late fill read before', async () => {
    const { world, indice } = await linked('referrers-reparsed')
    const { store } = world.context()
    const site = world.tenant.site.key
    const unread = async () =>
      (await store.unlinked(site, ['help'], 'r', 20)).filter(({ id }) => id === indice.id)
    const fill = (rows: Awaited<ReturnType<typeof unread>>, target: string) =>
      store.recordLinks(
        site,
        'r',
        rows.map((row) => ({ ...row, links: [{ target, href: '/ayuda/pagos/' }] })),
      )
    const reparse = (set: string) =>
      routed(env.DB, site)
        .prepare(
          `UPDATE revisions SET document = json_set(document, '$.v', 1), ${set} WHERE site_id = ?1 AND id = ?2`,
        )
        .bind(site, read[0]?.revision ?? '')
        .run()
    const linking = async (target: string) =>
      (
        await store.linksTo(site, { routes: 'r', keys: [target], to: [], after: '', limit: 20 })
      ).map(({ id }) => id)
    const read = await unread()
    await fill(read, 'help/es/otra')
    const held = await unread()
    await reparse("comark_version = 'next'")
    const recomarked = await unread()
    await fill(recomarked, 'help/es/otra')
    await reparse("pipeline_version = 'next'")
    const reparsed = await unread()
    await fill(reparsed, 'help/es/pagos')

    await fill(read, 'help/es/otra')

    expect([
      held,
      recomarked.length,
      reparsed.length,
      await unread(),
      await linking('help/es/pagos'),
      await linking('help/es/otra'),
    ]).toEqual([[], 1, 1, [], [indice.id], []])
  })

  it('reads the links of a page again when the links it held go after it read them', async () => {
    const { world, pagos, indice } = await linked('referrers-held-race')
    const site = world.tenant.site.key
    const [held] = (await world.context().store.unlinked(site, ['help'], 'other', 20)).filter(
      ({ id }) => id === indice.id,
    )
    if (held === undefined) throw new Error('indice holds no links yet')
    fails.unlinked = () =>
      recordLinks(
        routed(env.DB, site),
        site,
        'other',
        [{ ...held, links: [] }],
        '2099-01-01T00:00:00.000Z',
      )

    const off = await world.writer.unpublish({ id: pagos.id })
    fails.unlinked = null

    expect([off.outcome, off.referrers?.map(({ entry }) => entry.slug).toSorted()]).toEqual([
      'blocked',
      ['indice', 'memo'],
    ])
  })

  it('counts the links of a page that an older pipeline parsed, by the pipeline that runs too', async () => {
    const { world, pagos, indice } = await linked('referrers-stale-parse')
    const site = world.tenant.site.key
    await routed(env.DB, site)
      .prepare(
        `UPDATE revisions SET document = json_set(document, '$.nodes', json('[]')), pipeline_version = 'older' WHERE site_id = ?1 AND id = (SELECT published_rev FROM entries WHERE site_id = ?1 AND id = ?2)`,
      )
      .bind(site, indice.id)
      .run()

    const off = await world.writer.unpublish({ id: pagos.id })

    expect([off.outcome, off.referrers?.map(({ entry }) => entry.slug).toSorted()]).toEqual([
      'blocked',
      ['indice', 'memo'],
    ])
  })

  it('reads the links of a page again under a pipeline other than the one that held them', async () => {
    const { world, pagos, indice } = await linked('referrers-other-pipeline')
    const site = world.tenant.site.key
    const db = routed(env.DB, site)
    await db
      .prepare(
        `UPDATE revisions SET document = json_set(document, '$.nodes', json('[]')), pipeline_version = 'older' WHERE site_id = ?1 AND id = (SELECT published_rev FROM entries WHERE site_id = ?1 AND id = ?2)`,
      )
      .bind(site, indice.id)
      .run()
    const older = await linkKey(world.context().site, 'older 0')
    const rows = (await world.context().store.unlinked(site, ['help'], older, 20)).filter(
      ({ id }) => id === indice.id,
    )
    await recordLinks(
      db,
      site,
      older,
      rows.map((row) => ({ ...row, links: [] })),
      '2026-12-19T00:00:00.000Z',
    )

    const off = await world.writer.unpublish({ id: pagos.id })

    expect([off.outcome, off.referrers?.map(({ entry }) => entry.slug).toSorted()]).toEqual([
      'blocked',
      ['indice', 'memo'],
    ])
  })

  it('forgets the links it read for other routes a day after it read them, as it reads a page again', async () => {
    const { world, indice } = await linked('referrers-pruned')
    const site = world.tenant.site.key
    const db = routed(env.DB, site)
    const rows = (await world.context().store.unlinked(site, ['help'], 'r', 20)).filter(
      ({ id }) => id === indice.id,
    )
    const fill = (routes: string, now: string) =>
      recordLinks(
        db,
        site,
        routes,
        rows.map((row) => ({
          ...row,
          links: [{ target: 'help/es/pagos', href: '/ayuda/pagos/' }],
        })),
        now,
      )
    const held = async () =>
      (
        await db
          .prepare(
            'SELECT DISTINCT routes FROM published_links WHERE site_id = ?1 AND entry_id = ?2 ORDER BY routes',
          )
          .bind(site, indice.id)
          .all<{ routes: string }>()
      ).results.map(({ routes }) => routes)
    await fill('r', '2026-12-19T00:00:00.000Z')
    await fill('s', '2026-12-19T12:00:00.000Z')
    const both = await held()

    await fill('t', '2026-12-20T06:00:00.000Z')

    expect([both, await held()]).toEqual([
      expect.arrayContaining(['r', 's']),
      expect.not.arrayContaining(['r']),
    ])
    expect(await held()).toEqual(expect.arrayContaining(['s', 't']))
  })

  it('unpublishes a renamed page past a link to its old path, once a page of a ChangeSet takes that path', async () => {
    const { world, pagos } = await linked('referrers-path-taken')
    const moved = await world.writer.moveEntry({
      id: pagos.id,
      version: pagos.version,
      slug: 'cobros',
    })
    const id = (await world.writer.createChangeset({ title: 'Pagos again' })).changeset.id
    const created = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      markdown: '---\ntitle: Pagos\n---\n\nDe nuevo.\n',
      changeset: id,
    })
    const off = await world.writer.unpublish({ id: pagos.id, changeset: id })

    const read = await world.writer.getChangeset({ id })

    expect([moved.outcome, created.outcome, off.outcome, read.referrers]).toEqual([
      'moved',
      'saved',
      'unpublished',
      [],
    ])
  })

  it('keeps the slug of a page that a page published while the rename read names', async () => {
    const { world } = await linked('referrers-rename-race')
    const write = async (collection: string, slug: string, markdown: string) => {
      const created = await world.writer.createDraft({ collection, locale: 'es', slug, markdown })
      const published = await world.writer.publish({
        id: created.entry?.id ?? '',
        version: created.entry?.version ?? 0,
      })
      return published.entry ?? created.entry
    }
    const beto = await write('authors', 'beto', '---\ntitle: Beto\n---\n\nEscribe.\n')
    fails.race = () =>
      write('books', 'tarde', '---\ntitle: Tarde\nauthor: beto\n---\n\nLlega tarde.\n')

    const renamed = await world.writer.moveEntry({
      id: beto?.id ?? '',
      version: beto?.version ?? 0,
      slug: 'roberto',
    })
    fails.race = null

    expect([renamed.outcome, renamed.referrers?.map(({ entry }) => entry.slug)]).toEqual([
      'blocked',
      ['tarde'],
    ])
  })
})
