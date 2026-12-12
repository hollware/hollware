import { beforeAll, describe, expect, it, vi } from 'vitest'

import { getNavigation } from '../../src/ops/navigation.ts'
import { resolvePath } from '../../src/ops/resolve.ts'
import { newHelp } from './help.ts'
import { agent, BINDING, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`
const post = (title: string, date: string) =>
  `---\ntitle: ${title}\ndate: ${date}\n---\n\n${title}.\n`

type Help = Awaited<ReturnType<typeof newHelp>>

const versionOf = async (world: Help, slug: string, collection = 'help') =>
  (await world.writer.getEntry({ collection, locale: 'es', slug })).entry?.version ?? 0

async function candidateWorld(label: string) {
  const world = await newHelp(label)
  const pagos = await world.page('pagos')
  const envios = await world.page('envios')
  const contacto = await world.page('contacto')
  const facturacion = await world.page('facturacion')
  for (const [minute, slug] of ['pagos', 'envios', 'contacto', 'facturacion'].entries()) {
    world.time.set(`2026-10-13T10:0${minute}:00.000Z`)
    await world.publishAll(slug)
  }
  await world.page('borrador')
  const suelto = await world.page('suelto')
  await world.writer.updateDraft({
    id: facturacion.id,
    version: await versionOf(world, 'facturacion'),
    markdown: page('Página facturacion', 'Un borrador fuera del ChangeSet.'),
  })
  const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
  await world.writer.updateDraft({
    id: pagos.id,
    version: await versionOf(world, 'pagos'),
    markdown: page('Página pagos', 'Texto de pagos, con tarjeta.'),
    changeset: id,
  })
  await world.writer.moveEntry({
    id: envios.id,
    version: await versionOf(world, 'envios'),
    slug: 'despachos',
    parent: 'facturacion',
    changeset: id,
  })
  await world.writer.unpublish({ id: contacto.id, changeset: id })
  await world.writer.moveEntry({
    id: suelto.id,
    version: await versionOf(world, 'suelto'),
    slug: 'suelta',
    changeset: id,
  })
  await world.writer.createDraft({
    collection: 'help',
    locale: 'es',
    slug: 'devoluciones',
    markdown: page('Devoluciones', 'Hasta 30 días.'),
    changeset: id,
  })
  const other = (await world.writer.createChangeset({ title: 'Other' })).changeset.id
  await world.writer.createDraft({
    collection: 'help',
    locale: 'es',
    slug: 'ajena',
    markdown: page('Ajena', 'De otro ChangeSet.'),
    changeset: other,
  })
  const context = {
    ...world.context({ view: { changeset: id }, principal: BINDING }),
    reader: true,
  }
  return { world, id, context, candidate: agent(context) }
}

describe('the candidate of a ChangeSet', () => {
  it('reads the published site with the items of the ChangeSet over it', async () => {
    const { candidate } = await candidateWorld('candidate-entries')
    const read = async (slug: string) => {
      const answer = await candidate.getEntry({
        collection: 'help',
        locale: 'es',
        slug,
        formats: ['markdown'],
      })
      return answer.entry === undefined
        ? null
        : [answer.entry.status, answer.entry.path, answer.entry.markdown]
    }

    expect(await read('pagos')).toEqual([
      'published',
      '/ayuda/pagos/',
      page('Página pagos', 'Texto de pagos, con tarjeta.'),
    ])
    expect(await read('facturacion')).toEqual([
      'published',
      '/ayuda/facturacion/',
      page('Página facturacion', 'Texto de facturacion.'),
    ])
    expect(await read('despachos')).toEqual([
      'published',
      '/ayuda/facturacion/despachos/',
      page('Página envios', 'Texto de envios.'),
    ])
    expect(await read('devoluciones')).toEqual([
      'published',
      '/ayuda/devoluciones/',
      page('Devoluciones', 'Hasta 30 días.'),
    ])
    expect(await read('suelta')).toBeNull()
    expect(await read('envios')).toBeNull()
    expect(await read('contacto')).toBeNull()
    expect(await read('borrador')).toBeNull()
    expect(await read('ajena')).toBeNull()
  })

  it('gives the ancestors that the ChangeSet renames', async () => {
    const world = await newHelp('candidate-ancestors')
    const facturacion = await world.page('facturacion')
    const envios = await world.page('envios')
    await world.publishAll('facturacion', 'envios')
    const id = (await world.writer.createChangeset({ title: 'Cobros' })).changeset.id
    await world.writer.moveEntry({
      id: facturacion.id,
      version: await versionOf(world, 'facturacion'),
      slug: 'cobros',
      changeset: id,
    })
    await world.writer.moveEntry({
      id: envios.id,
      version: await versionOf(world, 'envios'),
      parent: 'cobros',
      changeset: id,
    })
    const candidate = agent({
      ...world.context({ view: { changeset: id }, principal: BINDING }),
      reader: true,
    })
    const answer = await candidate.getEntry({ collection: 'help', locale: 'es', slug: 'envios' })

    expect(answer.entry?.path).toBe('/ayuda/cobros/envios/')
    expect(answer.ancestors).toEqual([
      { slug: 'cobros', title: 'Página facturacion', path: '/ayuda/cobros/' },
    ])
  })

  it('puts an entry the ChangeSet moves under a parent after the children it had', async () => {
    const world = await newHelp('candidate-positions')
    await world.page('a')
    const b = await world.page('b')
    for (const child of ['a1', 'a2', 'a3']) await world.page(child, 'a')
    await world.publishAll('a', 'b', 'a1', 'a2', 'a3')
    const id = (await world.writer.createChangeset({ title: 'Under a' })).changeset.id
    await world.writer.moveEntry({
      id: b.id,
      version: await versionOf(world, 'b'),
      parent: 'a',
      changeset: id,
    })
    const context = {
      ...world.context({ view: { changeset: id }, principal: BINDING }),
      reader: true,
    }
    const navigation = await getNavigation({ collection: 'help', locale: 'es' }, context)

    expect(
      navigation.groups
        .flatMap((group) => group.entries)
        .map((entry) => [entry.slug, entry.children.map((child) => child.slug)]),
    ).toEqual([['a', ['a1', 'a2', 'a3', 'b']]])
  })

  it('shows before its activation what the site reads after it, a draft it only moves left out', async () => {
    const { world, id, context, candidate } = await candidateWorld('candidate-equals-live')
    const published = {
      ...world.context({ view: 'published', principal: BINDING }),
      reader: true,
    }
    const siteOf = async (read: typeof context) => {
      const listed = await agent(read).listEntries({ collection: 'help', locale: 'es' })
      const pages = await Promise.all(
        (listed.entries ?? []).map(async ({ slug }) => {
          const answer = await agent(read).getEntry({
            collection: 'help',
            locale: 'es',
            slug,
            formats: ['markdown'],
          })
          return [slug, answer.entry?.path, answer.entry?.markdown]
        }),
      )
      const navigation = await getNavigation({ collection: 'help', locale: 'es' }, read)
      return {
        pages: pages.sort(([a], [b]) => String(a).localeCompare(String(b))),
        navigation: navigation.groups
          .flatMap((group) => group.entries)
          .map((entry) => [entry.slug, entry.children.map((child) => child.path)])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      }
    }
    const before = await siteOf(context)
    const asked = await world.writer.requestReview({ changeset: id })
    await world.approver.approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: await world.seen(id),
    })
    const activated = await world.approver.activateChangeset({
      id,
      generation: (await world.writer.getChangeset({ id })).changeset?.generation ?? -1,
    })

    expect(activated.outcome).toBe('activated')
    expect(await candidate.getEntry({ collection: 'help', locale: 'es', slug: 'suelta' })).toEqual({
      outcome: 'not_found',
    })
    expect(await siteOf(published)).toEqual(before)
  })

  it('lists, navigates and resolves paths in the candidate', async () => {
    const { context, candidate } = await candidateWorld('candidate-lists')
    const listed = await candidate.listEntries({ collection: 'help', locale: 'es' })
    const navigation = await getNavigation({ collection: 'help', locale: 'es' }, context)
    const outcome = async (path: string) => (await resolvePath({ path }, context)).outcome

    expect(
      listed.entries
        ?.slice(0, 1)
        .map((entry) => entry.slug)
        .sort(),
    ).toEqual(['devoluciones'])
    expect(listed.entries?.slice(1).map((entry) => entry.slug)).toEqual([
      'facturacion',
      'despachos',
      'pagos',
    ])
    expect(
      navigation.groups
        .flatMap((group) => group.entries)
        .map((entry) => [entry.slug, entry.children.map((child) => child.path)])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ['devoluciones', []],
      ['facturacion', ['/ayuda/facturacion/despachos/']],
      ['pagos', []],
    ])
    expect(await outcome('/ayuda/facturacion/despachos/')).toBe('ok')
    expect(await outcome('/ayuda/devoluciones/')).toBe('ok')
    expect(await outcome('/ayuda/contacto/')).toBe('not_found')
    expect(await outcome('/ayuda/borrador/')).toBe('not_found')
    expect(await outcome('/ayuda/suelta/')).toBe('not_found')
  })

  it('pages through the candidate with its own cursor', async () => {
    const { world, candidate } = await candidateWorld('candidate-pages')
    const first = await candidate.listEntries({ collection: 'help', locale: 'es', limit: 3 })
    const rest = await candidate.listEntries({
      collection: 'help',
      locale: 'es',
      limit: 3,
      cursor: first.nextCursor ?? undefined,
    })
    const published = agent(world.context({ view: 'published', principal: BINDING }))

    expect(
      [...(first.entries ?? []), ...(rest.entries ?? [])].map((entry) => entry.slug).sort(),
    ).toEqual(['despachos', 'devoluciones', 'facturacion', 'pagos'])
    expect(rest.nextCursor).toBeNull()
    await expect(
      published.listEntries({
        collection: 'help',
        locale: 'es',
        limit: 3,
        cursor: first.nextCursor ?? undefined,
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('orders a revision of its own by the date of its frontmatter, as publishing would', async () => {
    const world = await newHelp('candidate-order')
    for (const [slug, date] of [
      ['enero', '2026-01-10'],
      ['marzo', '2026-03-10'],
    ] as const) {
      await world.writer.createDraft({
        collection: 'posts',
        locale: 'es',
        slug,
        markdown: post(slug, date),
      })
      const entry = await world.writer.getEntry({ collection: 'posts', locale: 'es', slug })
      await world.writer.publish({ id: entry.entry?.id ?? '', version: entry.entry?.version ?? 0 })
    }
    const id = (await world.writer.createChangeset({ title: 'Dates' })).changeset.id
    const enero = await world.writer.getEntry({ collection: 'posts', locale: 'es', slug: 'enero' })
    await world.writer.updateDraft({
      id: enero.entry?.id ?? '',
      version: await versionOf(world, 'enero', 'posts'),
      markdown: post('enero', '2026-05-10'),
      changeset: id,
    })
    await world.writer.createDraft({
      collection: 'posts',
      locale: 'es',
      slug: 'febrero',
      markdown: post('febrero', '2026-02-10'),
      changeset: id,
    })
    const candidate = agent({
      ...world.context({ view: { changeset: id }, principal: BINDING }),
      reader: true,
    })
    const published = agent(world.context({ view: 'published', principal: BINDING }))
    const slugs = async (reader: typeof candidate) =>
      (await reader.listEntries({ collection: 'posts', locale: 'es' })).entries?.map(
        (entry) => entry.slug,
      )

    expect(await slugs(candidate)).toEqual(['enero', 'marzo', 'febrero'])
    expect(await slugs(published)).toEqual(['marzo', 'enero'])
  })
})
