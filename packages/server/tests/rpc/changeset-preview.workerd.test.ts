import { HollwareError, type ResolvedSite } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { PreviewScope } from '../../src/index.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { compiledAtVersion } from '../../src/structure/compiling.ts'
import { previewGrantsOf } from '../../src/preview/grants.ts'
import { dropExpired } from '../../src/identity/store.ts'
import { connect } from '../../src/db/d1.ts'
import { createPreviewRpc, createRpc } from '../../src/rpc/index.ts'
import { helpSite, newHelp } from '../ops/help.ts'
import { agent, warmUpComark } from '../ops/support.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const SECRET = 'c'.repeat(32)
const ORIGIN = 'https://ayuda.example'

const page = (body: string) => `---\ntitle: Pagos\n---\n\n${body}\n`

async function refusal(promise: Promise<unknown>): Promise<HollwareError> {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  )
  if (!(error instanceof HollwareError)) throw new Error('the call was not refused')
  return error
}

async function previewWorld(
  label: string,
  {
    secret = SECRET,
    localeFallbacks,
  }: { secret?: string; localeFallbacks?: Record<string, string[]> } = {},
) {
  const world = await newHelp(label, undefined, ORIGIN)
  const pagos = await world.page('pagos')
  await world.publishAll('pagos')
  const version = async () =>
    (await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })).entry
      ?.version ?? 0
  const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
  await world.writer.updateDraft({
    id: pagos.id,
    version: await version(),
    markdown: page('Con tarjeta.'),
    changeset: id,
  })
  await world.writer.createDraft({
    collection: 'help',
    locale: 'es',
    slug: 'devoluciones',
    markdown: '---\ntitle: Devoluciones\n---\n\nHasta 30 días.\n',
    changeset: id,
  })
  const minter = agent({
    ...world.context(),
    previews: previewGrantsOf(env.DB, world.time.clock, secret),
  })
  const sites = new Map<string, ResolvedSite>()
  const deps = {
    sites,
    refresh: () => {
      sites.set(
        world.tenant.key,
        localeFallbacks === undefined
          ? world.tenant.site
          : helpSite(world.tenant.key, ORIGIN, {}, localeFallbacks),
      )
      return Promise.resolve()
    },
    handlers,
    clock: world.time.clock,
    log: () => {},
  }
  const rpcEnv = { DB: env.DB, SITES: env.SITES, HOLLWARE_SECRET: secret }
  const preview = createPreviewRpc(deps, rpcEnv)
  const published = createRpc(deps, rpcEnv)
  const unsigned = createPreviewRpc(deps, { DB: env.DB, SITES: env.SITES })
  const short = createPreviewRpc(deps, {
    DB: env.DB,
    SITES: env.SITES,
    HOLLWARE_SECRET: 'c'.repeat(31),
  })
  const site = world.tenant.key
  const ticketOf = async (path?: string) => {
    const made = await minter.previewChangeset({ id, ...(path === undefined ? {} : { path }) })
    const url = new URL(made.url ?? ORIGIN)
    return { made, url, ticket: url.searchParams.get('hollware-preview') ?? '' }
  }
  const textOf = async (scope: PreviewScope) =>
    (await preview.getEntry(scope, 'help', 'pagos', 'es')).entry?.markdown
  const editAgain = async () =>
    world.writer.updateDraft({
      id: pagos.id,
      version:
        (
          await world.writer.getEntry({
            collection: 'help',
            locale: 'es',
            slug: 'pagos',
            changeset: id,
          })
        ).entry?.version ?? 0,
      markdown: page('Con tarjeta o transferencia.'),
      changeset: id,
    })
  const entryTicketOf = async (entry: string) => {
    const made = await minter.previewEntry({ id: entry })
    return new URL(made.url ?? ORIGIN).searchParams.get('hollware-preview') ?? ''
  }
  return {
    world,
    id,
    pagos,
    site,
    preview,
    published,
    unsigned,
    short,
    ticketOf,
    entryTicketOf,
    textOf,
    editAgain,
    version,
  }
}

describe('the preview of a ChangeSet', () => {
  it('links to its page on the url of the site, with a ticket that opens for 15 minutes', async () => {
    const { world, id, ticketOf } = await previewWorld('preview-link')

    const { made, url, ticket } = await ticketOf('/ayuda/pagos/')

    expect(made).toMatchObject({
      outcome: 'ok',
      expiresAt: '2026-10-13T10:15:00.000Z',
      changeset: { id, generation: 2 },
    })
    expect([url.origin, url.pathname, [...url.searchParams.keys()]]).toEqual([
      ORIGIN,
      '/ayuda/pagos/',
      ['hollware-preview'],
    ])
    expect(ticket).toMatch(/^hw_pvt_[0-9a-z]{52}$/)
    expect(world.tenant.site.url).toBe(ORIGIN)
  })

  it('opens once, on its origin, and reads the candidate where the site reads what it publishes', async () => {
    const { site, preview, published, ticketOf, textOf } = await previewWorld('preview-once')
    const { ticket } = await ticketOf()

    const elsewhere = await refusal(preview.redeem(site, ticket, 'https://otro.example'))
    const opened = await preview.redeem(site, ticket, ORIGIN)
    const again = await refusal(preview.redeem(site, ticket, ORIGIN))
    const scope = { site, session: opened.session, origin: ORIGIN }

    expect([elsewhere.code, again.code]).toEqual(['invalid_preview', 'invalid_preview'])
    expect(opened.expiresAt).toBe('2026-10-13T11:00:00.000Z')
    expect(await textOf(scope)).toContain('Con tarjeta.')
    expect((await published.getEntry(site, 'help', 'pagos', 'es')).entry?.markdown).toContain(
      'Texto de pagos.',
    )
    expect((await refusal(textOf({ ...scope, origin: 'https://otro.example' }))).code).toBe(
      'invalid_preview',
    )
  })

  it('opens its link once, though the site changes its definition while it opens', async () => {
    const { world, id, site, preview, ticketOf } = await previewWorld('preview-moving')
    compiledAtVersion(world.tenant.site, -1)

    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)

    expect(opened.changeset).toBe(id)
  })

  it('falls back to the locales of localeFallbacks, in what the ChangeSet would publish', async () => {
    const { site, preview, published, ticketOf } = await previewWorld('preview-fallbacks', {
      localeFallbacks: { en: ['es'] },
    })
    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const scope = { site, session: opened.session, origin: ORIGIN }

    const read = await preview.getEntry(scope, 'help', 'devoluciones', 'en')
    const path = await preview.resolvePath(scope, '/en/help/devoluciones/')

    expect([read.outcome, read.entry?.locale, read.fallbackFor]).toEqual(['ok', 'es', 'en'])
    expect(read.entry?.markdown).toContain('Hasta 30 días.')
    expect(path).toMatchObject({ outcome: 'ok', locale: 'es', fallbackFor: 'en' })
    expect((await published.getEntry(site, 'help', 'devoluciones', 'en')).outcome).toBe('not_found')
  })

  it('refuses a ticket of another site, one opened at the second it expires, and a session after its hour', async () => {
    const first = await previewWorld('preview-site-a')
    const second = await previewWorld('preview-site-b')
    const ours = await first.ticketOf()
    const late = await first.ticketOf()

    const across = await refusal(second.preview.redeem(second.site, ours.ticket, ORIGIN))
    first.world.time.set('2026-10-13T10:14:59.000Z')
    const inTime = await first.preview.redeem(first.site, ours.ticket, ORIGIN)
    first.world.time.set('2026-10-13T10:15:00.000Z')
    const expired = await refusal(first.preview.redeem(first.site, late.ticket, ORIGIN))

    const scope = { site: first.site, session: inTime.session, origin: ORIGIN }
    first.world.time.set('2026-10-13T11:14:58.000Z')
    const lastSecond = await first.textOf(scope)
    first.world.time.set('2026-10-13T11:14:59.000Z')
    const over = await refusal(first.textOf(scope))

    expect([across.message, expired.code]).toEqual([
      'This preview link is not valid here: it was opened already, it expired, or it is of another site or origin.',
      'invalid_preview',
    ])
    expect(inTime).toMatchObject({ changeset: first.id, expiresAt: '2026-10-13T11:14:59.000Z' })
    expect(lastSecond).toContain('Con tarjeta.')
    expect(over.message).toBe('This preview has expired.')
  })

  it('refuses a session of another site', async () => {
    const first = await previewWorld('preview-session-a')
    const second = await previewWorld('preview-session-b')
    const opened = await first.preview.redeem(first.site, (await first.ticketOf()).ticket, ORIGIN)

    const across = await refusal(
      second.textOf({ site: second.site, session: opened.session, origin: ORIGIN }),
    )

    expect(across.message).toBe('This preview is not valid.')
  })

  it('stops reading once the ChangeSet changes, and a new link reads the change', async () => {
    const { site, preview, ticketOf, textOf, editAgain } = await previewWorld('preview-changed')
    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const unopened = await ticketOf()

    await editAgain()
    const stale = await refusal(textOf({ site, session: opened.session, origin: ORIGIN }))
    const late = await refusal(preview.redeem(site, unopened.ticket, ORIGIN))
    const fresh = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)

    expect([stale.code, late.code]).toEqual(['invalid_preview', 'invalid_preview'])
    expect(stale.message).toMatch(/has changed since this preview was opened/)
    expect(await textOf({ site, session: fresh.session, origin: ORIGIN })).toContain(
      'Con tarjeta o transferencia.',
    )
  })

  it('stops reading once the ChangeSet is abandoned, and links to it no more', async () => {
    const { world, id, site, preview, ticketOf, textOf } = await previewWorld('preview-abandoned')
    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)

    await world.writer.abandonChangeset({ id })
    const closed = await refusal(textOf({ site, session: opened.session, origin: ORIGIN }))

    expect(closed.message).toMatch(/is no longer open/)
    expect((await ticketOf()).made.outcome).toBe('not_open')
  })

  it('answers not_found for a ChangeSet the site does not have', async () => {
    const { world } = await previewWorld('preview-unknown')
    const minter = agent({
      ...world.context(),
      previews: previewGrantsOf(env.DB, world.time.clock, SECRET),
    })

    expect(await minter.previewChangeset({ id: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VW' })).toEqual({
      outcome: 'not_found',
    })
  })

  it('makes no link for a site without a url, nor without a secret to sign the session', async () => {
    const bare = await newHelp('preview-no-url')
    const id = (await bare.writer.createChangeset({ title: 'Payments' })).changeset.id
    const noUrl = agent({
      ...bare.context(),
      previews: previewGrantsOf(env.DB, bare.time.clock, SECRET),
    })
    const { world, id: other } = await previewWorld('preview-no-secret', { secret: 'short' })
    const noSecret = agent({
      ...world.context(),
      previews: previewGrantsOf(env.DB, world.time.clock, 'short'),
    })

    expect((await refusal(noUrl.previewChangeset({ id }))).code).toBe('invalid_input')
    expect((await refusal(noSecret.previewChangeset({ id: other }))).code).toBe('unavailable')
  })

  it('refuses a path that leads off the origin of the site', async () => {
    const { ticketOf } = await previewWorld('preview-path')

    const refused = await Promise.all(
      ['//otro.example/', '/\\otro.example/', '/\t/otro.example/'].map(
        async (path) => (await refusal(ticketOf(path))).message,
      ),
    )

    expect(refused).toEqual([
      'The path //otro.example/ leads off the site, to https://otro.example.',
      'The path /\\otro.example/ leads off the site, to https://otro.example.',
      'The path /\t/otro.example/ leads off the site, to https://otro.example.',
    ])
  })

  it('lists a redirect to where the ChangeSet moves its page', async () => {
    const { world, id, site, preview, published, ticketOf } =
      await previewWorld('preview-redirects')
    const move = async (slug: string, changeset?: string) => {
      const at = changeset === undefined ? {} : { changeset }
      const read = await world.writer.getEntry({
        collection: 'help',
        locale: 'es',
        slug: changeset === undefined ? 'pagos' : 'cobros',
        ...at,
      })
      const { id, version } = read.entry ?? { id: '', version: 0 }
      return (await world.writer.moveEntry({ id, version, slug, ...at })).outcome
    }
    const moved = [await move('cobros'), await move('abonos', id)]
    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const scope = { site, session: opened.session, origin: ORIGIN }

    const paths = (answer: Awaited<ReturnType<typeof preview.listRedirects>>) =>
      answer.redirects.map(({ to, fromPath, toPath }) => [to, fromPath, toPath])

    expect(moved).toEqual(['moved', 'moved'])
    expect(await preview.resolvePath(scope, '/ayuda/pagos/')).toMatchObject({
      outcome: 'redirect',
      path: '/ayuda/abonos/',
    })
    expect(paths(await preview.listRedirects(scope))).toEqual([
      ['abonos', '/ayuda/pagos/', '/ayuda/abonos/'],
    ])
    expect(paths(await published.listRedirects(site))).toEqual([
      ['cobros', '/ayuda/pagos/', '/ayuda/cobros/'],
    ])
  })

  it('lists no redirect from a path the ChangeSet gives back to a page', async () => {
    const { world, id, site, preview, published, ticketOf } = await previewWorld('preview-return')
    const move = async (slug: string, to: string, changeset?: string) => {
      const at = changeset === undefined ? {} : { changeset }
      const ref = { collection: 'help', locale: 'es', slug }
      const { entry } = await world.writer.getEntry({ ...ref, ...at })
      const moved = { id: entry?.id ?? '', version: entry?.version ?? 0, slug: to }
      return (await world.writer.moveEntry({ ...moved, ...at })).outcome
    }
    const moved = [await move('pagos', 'cobros'), await move('cobros', 'pagos', id)]
    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const scope = { site, session: opened.session, origin: ORIGIN }

    expect(moved).toEqual(['moved', 'moved'])
    expect(await preview.resolvePath(scope, '/ayuda/pagos/')).toMatchObject({
      outcome: 'ok',
      path: '/ayuda/pagos/',
    })
    expect((await preview.listRedirects(scope)).redirects).toEqual([])
    expect((await published.listRedirects(site)).redirects.map(({ toPath }) => toPath)).toEqual([
      '/ayuda/cobros/',
    ])
  })

  it('checks the session on every read, and reads each in the candidate', async () => {
    const { site, preview, published, ticketOf } = await previewWorld('preview-every-read')
    const opened = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const scope = { site, session: opened.session, origin: ORIGIN }
    const reads = (rpc: typeof preview, at: PreviewScope) => [
      rpc.getEntry(at, 'help', 'devoluciones', 'es'),
      rpc.listEntries(at, 'help', { locale: 'es' }),
      rpc.getNavigation(at, 'help', { locale: 'es' }),
      rpc.resolvePath(at, '/ayuda/devoluciones/'),
      rpc.getTranslations(at, 'help', 'nadie'),
      rpc.describeSite(at),
      rpc.search(at, 'pagos'),
      rpc.listRedirects(at),
    ]

    const [entry, list, navigation, resolved, translations, ...rest] = reads(preview, scope)
    const untranslated = refusal(translations ?? Promise.resolve())
    const answers = await Promise.all([entry, list, navigation, resolved, ...rest])
    const forged = await Promise.all(
      reads(preview, { ...scope, session: `${opened.session.slice(0, -2)}AA` }).map(
        async (read) => (await refusal(read)).message,
      ),
    )

    expect(answers.map((answer) => answer?.outcome)).toEqual(Array(7).fill('ok'))
    expect((await untranslated).code).toBe('invalid_input')
    expect(answers[1]).toMatchObject({ entries: [{ slug: 'devoluciones' }, { slug: 'pagos' }] })
    expect(answers[3]).toMatchObject({ slug: 'devoluciones' })
    expect((await published.resolvePath(site, '/ayuda/devoluciones/')).outcome).toBe('not_found')
    expect(forged).toEqual(Array(8).fill('This preview is not valid.'))
  })

  it('refuses a preview that is not a site, a session and an origin', async () => {
    const { site, preview, ticketOf } = await previewWorld('preview-shape')
    const { session } = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const shapes: PreviewScope[] = JSON.parse(
      JSON.stringify([
        null,
        { session, origin: ORIGIN },
        { site, origin: ORIGIN },
        { site, session },
      ]),
    )

    const refused = await Promise.all(
      shapes.map(async (shape) => (await refusal(preview.describeSite(shape))).message),
    )

    expect(refused).toEqual(
      Array(4).fill('The preview of the call is not a site, a session and an origin.'),
    )
  })

  it('opens nothing without a secret, and names a site it does not serve', async () => {
    const { site, preview, unsigned, short, ticketOf } = await previewWorld('preview-unsigned')
    const { ticket } = await ticketOf()
    const { session } = await preview.redeem(site, (await ticketOf()).ticket, ORIGIN)
    const message =
      'This Hollware cannot open previews: it has no HOLLWARE_SECRET of 32 characters or more.'

    const redeemed = await refusal(unsigned.redeem(site, ticket, ORIGIN))
    const shortly = await refusal(short.redeem(site, ticket, ORIGIN))
    const read = await refusal(unsigned.describeSite({ site, session, origin: ORIGIN }))
    const unknown = await refusal(preview.redeem('nadie', ticket, ORIGIN))

    expect([redeemed.message, shortly.message, read.message]).toEqual([message, message, message])
    expect(unknown.code).toBe('invalid_input')
    expect((await preview.redeem(site, ticket, ORIGIN)).changeset).toMatch(/^chs_/)
  })

  it('drops the tickets of a site once they expire', async () => {
    const { world, site, ticketOf } = await previewWorld('preview-dropped')
    await ticketOf()
    const count = async () =>
      (
        await env.DB.prepare('SELECT count(*) AS n FROM preview_grants WHERE site_id = ?1')
          .bind(site)
          .first<{ n: number }>()
      )?.n

    await dropExpired(connect(env.DB), new Date('2026-10-13T10:14:59.000Z'))
    const kept = await count()
    await dropExpired(connect(env.DB), new Date('2026-10-13T10:15:00.000Z'))

    expect([kept, await count()]).toEqual([1, 0])
    expect(world.tenant.key).toBe(site)
  })
})

describe('the preview of the draft of one entry', () => {
  it('links to the page of the entry with a ticket, and to nothing for an entry the site does not have', async () => {
    const { world, pagos } = await previewWorld('preview-entry-link')
    const minter = agent({
      ...world.context(),
      previews: previewGrantsOf(env.DB, world.time.clock, SECRET),
    })

    const made = await minter.previewEntry({ id: pagos.id })
    const missing = await minter.previewEntry({ id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' })
    const url = new URL(made.url ?? ORIGIN)

    expect(made).toMatchObject({ outcome: 'ok', expiresAt: '2026-10-13T10:15:00.000Z' })
    expect([url.origin, url.pathname, [...url.searchParams.keys()]]).toEqual([
      ORIGIN,
      '/ayuda/pagos/',
      ['hollware-preview'],
    ])
    expect(url.searchParams.get('hollware-preview')).toMatch(/^hw_pvt_[0-9a-z]{52}$/)
    expect(missing).toEqual({ outcome: 'not_found' })
  })

  it('opens once and reads the published site with the latest revision of that entry over it, and nothing of a ChangeSet', async () => {
    const { world, pagos, site, preview, published, entryTicketOf, textOf, version } =
      await previewWorld('preview-entry')
    await world.writer.updateDraft({
      id: pagos.id,
      version: await version(),
      markdown: page('En efectivo.'),
    })
    const ticket = await entryTicketOf(pagos.id)

    const opened = await preview.redeem(site, ticket, ORIGIN)
    const again = await refusal(preview.redeem(site, ticket, ORIGIN))
    const scope = { site, session: opened.session, origin: ORIGIN }
    const listed = await preview.listEntries(scope, 'help', { locale: 'es' })

    expect([opened.changeset, opened.entry, again.code]).toEqual([
      null,
      pagos.id,
      'invalid_preview',
    ])
    expect(await textOf(scope)).toContain('En efectivo.')
    expect(listed).toMatchObject({ entries: [{ slug: 'pagos' }] })
    expect(listed.entries).toHaveLength(1)
    expect((await published.getEntry(site, 'help', 'pagos', 'es')).entry?.markdown).toContain(
      'Texto de pagos.',
    )
  })

  it('shows an entry never published at its path, and only that one', async () => {
    const { world, site, preview, entryTicketOf } = await previewWorld('preview-entry-new')
    const draft = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'efectivo',
      markdown: '---\ntitle: Efectivo\n---\n\nEn caja.\n',
    })
    await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'cheques',
      markdown: '---\ntitle: Cheques\n---\n\nNo.\n',
    })
    const opened = await preview.redeem(site, await entryTicketOf(draft.entry?.id ?? ''), ORIGIN)
    const scope = { site, session: opened.session, origin: ORIGIN }

    expect(await preview.resolvePath(scope, '/ayuda/efectivo/')).toMatchObject({
      outcome: 'ok',
      slug: 'efectivo',
    })
    expect((await preview.getEntry(scope, 'help', 'efectivo', 'es')).entry?.markdown).toContain(
      'En caja.',
    )
    expect((await preview.resolvePath(scope, '/ayuda/cheques/')).outcome).toBe('not_found')
  })

  it('stops reading once the entry is deleted', async () => {
    const { world, site, preview, entryTicketOf } = await previewWorld('preview-entry-deleted')
    const draft = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'efectivo',
      markdown: '---\ntitle: Efectivo\n---\n\nEn caja.\n',
    })
    const id = draft.entry?.id ?? ''
    const opened = await preview.redeem(site, await entryTicketOf(id), ORIGIN)
    const scope = { site, session: opened.session, origin: ORIGIN }
    const before = await preview.resolvePath(scope, '/ayuda/efectivo/')

    await world.writer.deleteEntry({ id, version: draft.entry?.version ?? 0 })
    const gone = await refusal(preview.resolvePath(scope, '/ayuda/efectivo/'))

    expect(before.outcome).toBe('ok')
    expect(gone.message).toBe(`The entry ${id} is no longer there.`)
  })
})
