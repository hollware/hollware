import { generationHash } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { newHelp } from './help.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const EMPTY = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'

const page = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`

type Help = Awaited<ReturnType<typeof newHelp>>

async function generation(world: Help, id: string) {
  const read = await world.writer.getChangeset({ id })
  return [read.changeset?.generation, read.hash]
}

describe('generations of a ChangeSet', () => {
  it('takes one more with each change in it, and hashes what the ChangeSet does', async () => {
    const world = await newHelp('changeset-generations')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    await world.page('facturacion')
    await world.publishAll('pagos', 'envios', 'facturacion')
    const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
    const opened = await generation(world, id)
    const read = await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })
    const version = read.entry?.version ?? 0

    const first = page('Pagos', 'Con tarjeta.')
    await world.writer.updateDraft({ id: pagos.id, version, markdown: first, changeset: id })
    const revised = await generation(world, id)
    await world.writer.updateDraft({
      id: pagos.id,
      version: version + 1,
      markdown: page('Pagos', 'Con transferencia.'),
      changeset: id,
    })
    const second = await generation(world, id)
    await world.writer.updateDraft({
      id: pagos.id,
      version: version + 2,
      markdown: first,
      changeset: id,
    })
    const back = await generation(world, id)
    const refused = await world.writer.updateDraft({
      id: pagos.id,
      version,
      markdown: page('Pagos', 'Tarde.'),
      changeset: id,
    })
    await world.writer.updateDraft({
      id: envios.id,
      version:
        (await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'envios' })).entry
          ?.version ?? 0,
      markdown: page('Envíos', 'Fuera del ChangeSet.'),
    })
    const untouched = await generation(world, id)
    await world.writer.moveEntry({
      id: pagos.id,
      version: version + 3,
      slug: 'cobros',
      parent: 'facturacion',
      changeset: id,
    })
    const moved = await generation(world, id)
    await world.writer.unpublish({ id: envios.id, changeset: id })
    const both = await generation(world, id)

    const facturacion = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'facturacion',
    })
    const pagosItem = {
      entry: pagos.id,
      collection: 'help',
      locale: 'es',
      born: false,
      place: null,
      unpublish: false,
      markdown: first,
    }
    expect(opened).toEqual([0, EMPTY])
    expect(revised).toEqual([1, await generationHash([pagosItem])])
    expect(second[0]).toBe(2)
    expect(second[1]).not.toBe(revised[1])
    expect(back).toEqual([3, revised[1]])
    expect(refused.outcome).toBe('conflict')
    expect(untouched).toEqual(back)
    const movedItem = {
      ...pagosItem,
      place: {
        slug: 'cobros',
        slugPath: 'facturacion/cobros',
        parentId: facturacion.entry?.id ?? '',
      },
    }
    expect(moved).toEqual([4, await generationHash([movedItem])])
    const unpublished = {
      entry: envios.id,
      collection: 'help',
      locale: 'es',
      born: false,
      place: null,
      unpublish: true,
      markdown: null,
    }
    expect(both).toEqual([5, await generationHash([movedItem, unpublished])])
  })

  it('hashes an entry born in the ChangeSet with its place', async () => {
    const world = await newHelp('changeset-generations-born')
    const id = (await world.writer.createChangeset({ title: 'New' })).changeset.id
    const markdown = page('Devoluciones', 'Hasta 30 días.')

    const created = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'devoluciones',
      markdown,
      changeset: id,
    })

    expect(await generation(world, id)).toEqual([
      1,
      await generationHash([
        {
          entry: created.entry?.id ?? '',
          collection: 'help',
          locale: 'es',
          born: true,
          place: { slug: 'devoluciones', slugPath: 'devoluciones', parentId: null },
          unpublish: false,
          markdown,
        },
      ]),
    ])
  })
})

describe('reading a generation', () => {
  it('reads again when a change lands while the items are read, and gives up after three', async () => {
    let writes = 0
    let target = ''
    const world = await newHelp('changeset-generations-race', (store) => ({
      ...store,
      changesetItems: async (site, changeset) => {
        const items = await store.changesetItems(site, changeset)
        if (writes > 0) {
          writes -= 1
          await store.unpublishIn(site, changeset, target)
        }
        return items
      },
    }))
    const nota = await world.page('nota')
    await world.publishAll('nota')
    target = nota.id
    const id = (await world.writer.createChangeset({ title: 'Race' })).changeset.id

    writes = 1
    const read = await generation(world, id)
    writes = 3
    const busy = world.writer.getChangeset({ id })

    expect(read).toEqual([
      1,
      await generationHash([
        {
          entry: nota.id,
          collection: 'help',
          locale: 'es',
          born: false,
          place: null,
          unpublish: true,
          markdown: null,
        },
      ]),
    ])
    await expect(busy).rejects.toMatchObject({ code: 'unavailable' })
  })
})
