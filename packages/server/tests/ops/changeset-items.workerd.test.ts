import { beforeAll, describe, expect, it, vi } from 'vitest'

import { newHelp } from './help.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

type Help = Awaited<ReturnType<typeof newHelp>>

const wholeItems = async (world: Help, id: string) => {
  const read = await world.writer.getChangeset({ id })
  return Promise.all(
    (read.items ?? []).map(
      async (item) => (await world.writer.getChangeset({ id, item: item.entry.id })).items?.[0],
    ),
  )
}

const versionOf = async (world: Help, slug: string) =>
  (await world.writer.getEntry({ collection: 'help', locale: 'es', slug })).entry?.version ?? 0

describe('the items of get_changeset', () => {
  it('say what the ChangeSet does to each entry, with the diff from what the site publishes', async () => {
    const world = await newHelp('changeset-items')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    const contacto = await world.page('contacto')
    await world.page('facturacion')
    await world.publishAll('pagos', 'envios', 'contacto', 'facturacion')
    const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
    const edited = page('Página pagos', 'Texto de pagos, con tarjeta.')

    await world.writer.updateDraft({
      id: pagos.id,
      version: await versionOf(world, 'pagos'),
      markdown: edited,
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
    const born = page('Devoluciones', 'Hasta 30 días.')
    await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'devoluciones',
      markdown: born,
      changeset: id,
    })
    const bySlug = new Map((await wholeItems(world, id)).map((item) => [item?.entry.slug, item]))
    const shape = (slug: string) => {
      const item = bySlug.get(slug)
      return [
        item?.changes,
        item?.movedFrom,
        item?.published,
        item?.proposed,
        item?.diff,
        item?.verdict?.ok,
      ]
    }
    expect(shape('pagos')).toEqual([
      ['edited'],
      null,
      page('Página pagos', 'Texto de pagos.'),
      edited,
      '@@ -2,4 +2,4 @@\n title: Página pagos\n ---\n \n-Texto de pagos.\n+Texto de pagos, con tarjeta.\n',
      true,
    ])
    expect(shape('despachos')).toEqual([
      ['moved'],
      'envios',
      page('Página envios', 'Texto de envios.'),
      null,
      '',
      true,
    ])
    expect(shape('contacto')).toEqual([
      ['unpublished'],
      null,
      page('Página contacto', 'Texto de contacto.'),
      null,
      '',
      undefined,
    ])
    expect(bySlug.get('contacto')?.verdict).toBeNull()
    expect(shape('devoluciones')).toEqual([
      ['created'],
      null,
      null,
      born,
      '@@ -0,0 +1,5 @@\n+---\n+title: Devoluciones\n+---\n+\n+Hasta 30 días.\n',
      true,
    ])
  })

  it('check the contracts again on the site as the ChangeSet has it now', async () => {
    const world = await newHelp('changeset-items-verdicts')
    const indice = await world.page('indice')
    const envios = await world.page('envios')
    await world.publishAll('indice', 'envios')
    const id = (await world.writer.createChangeset({ title: 'Shipping' })).changeset.id

    const saved = await world.writer.updateDraft({
      id: indice.id,
      version: await versionOf(world, 'indice'),
      markdown: page('Índice', '[Envíos](/ayuda/envios/).'),
      changeset: id,
    })
    await world.writer.unpublish({ id: envios.id, changeset: id })
    const item = (await world.writer.getChangeset({ id, item: indice.id })).items?.[0]
    const summary = (await world.writer.getChangeset({ id })).items?.map((one) => [
      one.entry.slug,
      one.checks,
    ])
    expect(saved.verdict?.errors).toEqual([])
    expect(summary?.toSorted()).toEqual([
      ['envios', null],
      ['indice', { errors: 1, warnings: 0 }],
    ])
    expect(item?.verdict?.errors.map((error) => error.code)).toEqual([
      'internal-links-resolve.unpublished',
    ])
  })
})

describe('the verdict of an item', () => {
  it('checks the Markdown that goes live: the published one when the ChangeSet only moves it, and none of a draft it only moves', async () => {
    const world = await newHelp('changeset-items-live')
    const envios = await world.page('envios')
    await world.page('facturacion')
    await world.publishAll('envios', 'facturacion')
    await world.writer.updateDraft({
      id: envios.id,
      version: await versionOf(world, 'envios'),
      markdown: page('Envíos', '[Nada](/ayuda/nada/).'),
    })
    const id = (await world.writer.createChangeset({ title: 'Shipping' })).changeset.id

    await world.writer.moveEntry({
      id: envios.id,
      version: await versionOf(world, 'envios'),
      slug: 'despachos',
      parent: 'facturacion',
      changeset: id,
    })
    const borrador = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'borrador',
      markdown: page('Borrador', '[Nada](/ayuda/nada/).'),
    })
    await world.writer.moveEntry({
      id: borrador.entry?.id ?? '',
      version: 1,
      slug: 'boceto',
      changeset: id,
    })
    const items = await wholeItems(world, id)
    const verdicts = new Map(
      items.map((item) => [
        item?.entry.slug,
        [item?.changes, item?.verdict?.errors.map((error) => error.code)],
      ]),
    )

    expect(verdicts.get('despachos')).toEqual([['moved'], []])
    expect(verdicts.get('boceto')).toEqual([['moved'], undefined])
  })

  it('refuses Markdown that no longer goes through the pipeline', async () => {
    let broken = false
    const world = await newHelp('changeset-items-broken', (store) => ({
      ...store,
      changesetItems: async (site, changeset) => {
        const items = await store.changesetItems(site, changeset)
        return broken
          ? items.map((item) => ({
              ...item,
              revision: { ...item.revision, markdown: '---\ntitle: [\n---\n\nRoto.\n' },
            }))
          : items
      },
    }))
    const id = (await world.writer.createChangeset({ title: 'Broken' })).changeset.id
    await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'roto',
      markdown: page('Roto', 'Texto.'),
      changeset: id,
    })

    broken = true
    const [item] = await wholeItems(world, id)

    expect([item?.verdict?.ok, item?.verdict?.contractsHash]).toEqual([false, ''])
  })
})

describe('a ChangeSet larger than one answer', () => {
  it('is read a page at a time, and each entry whole on its own', async () => {
    const world = await newHelp('changeset-items-large')
    const id = (await world.writer.createChangeset({ title: 'Campaign' })).changeset.id
    const body = 'Una línea de la campaña de verano. '.repeat(1400)
    for (let index = 0; index < 12; index += 1) {
      await world.writer.createDraft({
        collection: 'help',
        locale: 'es',
        slug: `campana-${index}`,
        markdown: page(`Campaña ${index}`, body),
        changeset: id,
      })
    }
    const sizes: number[] = []
    const referred: boolean[] = []
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const read = await world.writer.getChangeset({ id, limit: 5, ...(cursor ? { cursor } : {}) })
      sizes.push(new TextEncoder().encode(JSON.stringify(read)).length)
      referred.push('referrers' in read)
      seen.push(...(read.items ?? []).map((item) => item.entry.slug))
      cursor = read.nextCursor ?? undefined
    } while (cursor !== undefined)
    const whole = await world.writer.getChangeset({
      id,
      limit: 1,
      item: (await world.writer.getChangeset({ id })).items?.[0]?.entry.id,
    })

    expect(seen.toSorted()).toEqual(
      Array.from({ length: 12 }, (_, index) => `campana-${index}`).toSorted(),
    )
    expect(sizes.every((size) => size < 64 * 1024)).toBe(true)
    expect([referred, whole.nextCursor, 'referrers' in whole]).toEqual([
      [true, false, false],
      null,
      false,
    ])
    expect([whole.items?.length, whole.items?.[0]?.proposed?.length, whole.total]).toEqual([
      1, 49027, 12,
    ])
  })

  it('answers conflict to the cursor of a generation that is gone', async () => {
    const world = await newHelp('changeset-items-cursor')
    const id = (await world.writer.createChangeset({ title: 'Campaign' })).changeset.id
    for (const slug of ['uno', 'dos']) {
      await world.writer.createDraft({
        collection: 'help',
        locale: 'es',
        slug,
        markdown: page(slug, 'Texto.'),
        changeset: id,
      })
    }
    const first = await world.writer.getChangeset({ id, limit: 1 })
    await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'tres',
      markdown: page('tres', 'Texto.'),
      changeset: id,
    })

    expect(
      (await world.writer.getChangeset({ id, limit: 1, cursor: first.nextCursor ?? '' })).outcome,
    ).toBe('conflict')
  })
})
