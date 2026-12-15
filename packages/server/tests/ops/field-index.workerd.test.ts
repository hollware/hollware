import { defineCollection, hollware, type FieldFilter } from '@hollware/core'
import { env } from 'cloudflare:workers'
import * as z from 'zod'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { fillFieldIndex } from '../../src/derived/field-index.ts'
import { routed } from '../support/store.ts'
import { helpSite, newHelp } from './help.ts'
import { agent, BINDING, contextFor, warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const AT = '2026-12-13T09:00:00.000Z'

const products = defineCollection({
  schema: z.looseObject({
    title: z.string().min(1),
    price: z
      .number()
      .optional()
      .meta(hollware({ index: true })),
    category: z
      .string()
      .optional()
      .meta(hollware({ index: true })),
    released: z.iso.date().meta(hollware({ index: true })),
    inStock: z.boolean().meta(hollware({ index: true })),
    labels: z
      .array(z.string())
      .optional()
      .meta(hollware({ index: true })),
    note: z.string().optional(),
  }),
  routes: { es: '/productos/:slug/', en: '/en/products/:slug/' },
})

const unindexed = defineCollection({
  schema: z.looseObject({ title: z.string().min(1), price: z.number().optional() }),
  routes: { es: '/productos/:slug/', en: '/en/products/:slug/' },
})

interface Product {
  readonly price?: number
  readonly category?: string
  readonly released?: string
  readonly inStock?: boolean
  readonly labels?: readonly string[]
  readonly note?: string
}

function markdownOf(slug: string, product: Product): string {
  const lines = [
    `title: Producto ${slug}`,
    ...(product.price === undefined ? [] : [`price: ${product.price}`]),
    ...(product.category === undefined ? [] : [`category: ${product.category}`]),
    `released: ${product.released ?? '2026-11-01'}`,
    `inStock: ${product.inStock ?? true}`,
    ...(product.labels === undefined
      ? []
      : ['labels:', ...product.labels.map((label) => `  - ${label}`)]),
    ...(product.note === undefined ? [] : [`note: ${product.note}`]),
  ]
  return `---\n${lines.join('\n')}\n---\n\nTexto de ${slug}.\n`
}

async function catalog(label: string) {
  const world = await newHelp(label, undefined, undefined, { products })
  const db = routed(env.DB, world.tenant.key)
  const fill = (limit?: number) => fillFieldIndex(db, world.tenant.site, AT, limit)
  const write = async (slug: string, product: Product, changeset?: string) => {
    const found = await world.writer
      .getEntry({
        collection: 'products',
        locale: 'es',
        slug,
        ...(changeset === undefined ? {} : { changeset }),
      })
      .catch(() => null)
    const markdown = markdownOf(slug, product)
    const saved =
      found?.entry === undefined
        ? await world.writer.createDraft({
            collection: 'products',
            locale: 'es',
            slug,
            markdown,
            ...(changeset === undefined ? {} : { changeset }),
          })
        : await world.writer.updateDraft({
            id: found.entry.id,
            version: found.entry.version,
            markdown,
            ...(changeset === undefined ? {} : { changeset }),
          })
    if (saved.outcome === 'refused' || saved.entry === undefined) {
      throw new Error(`${slug} was not saved: ${JSON.stringify(saved)}`)
    }
    return saved.entry
  }
  const publish = async (slug: string, product: Product) => {
    const saved = await write(slug, product)
    const published = await world.writer.publish({ id: saved.id, version: saved.version })
    if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    return saved.id
  }
  const list = async (
    where?: Readonly<Record<string, FieldFilter>>,
    more: {
      readonly orderBy?: { readonly field: string; readonly direction?: 'asc' | 'desc' }
      readonly limit?: number
      readonly cursor?: string
    } = {},
  ) => {
    const page = await world.writer.listEntries({
      collection: 'products',
      published: true,
      ...(where === undefined ? {} : { where }),
      ...more,
    })
    return { slugs: page.entries.map((entry) => entry.slug), nextCursor: page.nextCursor }
  }
  const slugs = async (where?: Readonly<Record<string, FieldFilter>>) =>
    (await list(where)).slugs.toSorted()
  const rows = async () => {
    const { results } = await db
      .prepare(
        `SELECT e.slug, f.field, f.value_text, f.value_number FROM field_index AS f
          JOIN entries AS e ON e.id = f.entry_id AND e.site_id = f.site_id
          WHERE f.site_id = ?1 ORDER BY e.slug, f.field, f.value_text, f.value_number`,
      )
      .bind(world.tenant.key)
      .all()
    return results
  }
  return { world, db, fill, write, publish, list, slugs, rows }
}

const lampRows = [
  { slug: 'lampara', field: 'category', value_text: 'luz', value_number: null },
  { slug: 'lampara', field: 'inStock', value_text: null, value_number: 1 },
  { slug: 'lampara', field: 'labels', value_text: 'escritorio', value_number: null },
  { slug: 'lampara', field: 'labels', value_text: 'led', value_number: null },
  { slug: 'lampara', field: 'price', value_text: null, value_number: 25.5 },
  { slug: 'lampara', field: 'released', value_text: '2026-11-02', value_number: null },
]

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => {
      const { code, message, fix } = Object(error)
      return { code, message, fix }
    },
  )

describe('the index of the published fields', () => {
  it('is written with every publication and unpublication, of indexed fields only', async () => {
    const { fill, publish, write, rows, world } = await catalog('fields-publish')
    await fill()

    const id = await publish('lampara', {
      price: 25.5,
      category: 'luz',
      released: '2026-11-02',
      labels: ['led', 'escritorio'],
      note: 'sin índice',
    })
    const published = await rows()
    await write('lampara', { price: 30, category: 'luz', released: '2026-11-02' })
    const drafted = await rows()
    await publish('lampara', { price: 30, category: 'luz', released: '2026-11-02' })
    const republished = await rows()
    await world.writer.unpublish({ id })

    expect(published).toEqual(lampRows)
    expect(drafted).toEqual(lampRows)
    expect(republished).toEqual([
      { slug: 'lampara', field: 'category', value_text: 'luz', value_number: null },
      { slug: 'lampara', field: 'inStock', value_text: null, value_number: 1 },
      { slug: 'lampara', field: 'price', value_text: null, value_number: 30 },
      { slug: 'lampara', field: 'released', value_text: '2026-11-02', value_number: null },
    ])
    expect(await rows()).toEqual([])
  })

  it('follows a ChangeSet that goes live and the rollback of a release, and keeps an entry that moves', async () => {
    const { fill, write, rows, slugs, world } = await catalog('fields-release')
    await fill()
    const goLive = async (products: Readonly<Record<string, Product>>) => {
      const changeset = (await world.writer.createChangeset({ title: 'Precios' })).changeset.id
      for (const [slug, product] of Object.entries(products)) await write(slug, product, changeset)
      const asked = await world.writer.requestReview({ changeset })
      await world.approver.approveReview({
        id: asked.changesetReview?.id ?? '',
        seen: await world.seen(changeset),
      })
      const generation = (await world.writer.getChangeset({ id: changeset })).changeset?.generation
      const activated = await world.approver.activateChangeset({
        id: changeset,
        generation: generation ?? -1,
      })
      if (activated.release === undefined) throw new Error(JSON.stringify(activated))
      return activated.release.id
    }
    const prices = async () => (await rows()).filter((row) => row.field === 'price')
    const first = await goLive({ silla: { price: 80, category: 'muebles' } })
    const live = await prices()
    await goLive({
      silla: { price: 60, category: 'oferta' },
      mesa: { price: 120, category: 'muebles' },
    })
    const changed = await prices()
    const muebles = await slugs({ category: { eq: 'muebles' } })
    await world.approver.rollbackRelease({ id: first, seen: await world.base() })
    const back = await prices()
    const silla = await world.writer.getEntry({
      collection: 'products',
      locale: 'es',
      slug: 'silla',
    })
    await world.writer.moveEntry({
      id: silla.entry?.id ?? '',
      version: silla.entry?.version ?? 0,
      slug: 'silla-alta',
    })

    expect(live).toEqual([{ slug: 'silla', field: 'price', value_text: null, value_number: 80 }])
    expect(changed).toEqual([
      { slug: 'mesa', field: 'price', value_text: null, value_number: 120 },
      { slug: 'silla', field: 'price', value_text: null, value_number: 60 },
    ])
    expect(muebles).toEqual(['mesa'])
    expect(back).toEqual([{ slug: 'silla', field: 'price', value_text: null, value_number: 80 }])
    expect(await slugs({ price: { eq: 80 } })).toEqual(['silla-alta'])
  })
})

async function stocked(label: string) {
  const shop = await catalog(label)
  await shop.fill()
  await shop.publish('lampara', {
    price: 25.5,
    category: 'luz',
    released: '2026-11-02',
    labels: ['led', 'escritorio'],
  })
  await shop.publish('mesa', {
    price: 120,
    category: 'muebles',
    released: '2026-10-15',
    inStock: false,
    labels: ['roble'],
  })
  await shop.publish('silla', { price: 9, category: 'muebles', released: '2026-12-01' })
  await shop.publish('vela', { category: 'luz', released: '2026-09-30', labels: ['cera'] })
  await shop.write('borrador', { price: 10, category: 'luz' })
  return shop
}

describe('where on the published entries', () => {
  it('compares an indexed field with each operator', async () => {
    const { slugs } = await stocked('where-operators')

    expect({
      eq: await slugs({ category: { eq: 'luz' } }),
      ne: await slugs({ category: { ne: 'luz' } }),
      after: await slugs({ category: { gt: 'luz' } }),
      in: await slugs({ price: { in: [9, 120, 7] } }),
      lt: await slugs({ price: { lt: 25.5 } }),
      lte: await slugs({ price: { lte: 25.5 } }),
      gt: await slugs({ price: { gt: 25.5 } }),
      gte: await slugs({ price: { gte: 25.5 } }),
      numeric: await slugs({ price: { gt: 10 } }),
      dates: await slugs({ released: { gte: '2026-10-15', lt: '2026-12-01' } }),
      boolean: await slugs({ inStock: { eq: false } }),
      contains: await slugs({ labels: { contains: 'led' } }),
      exists: await slugs({ price: { exists: true } }),
      missing: await slugs({ labels: { exists: false } }),
    }).toEqual({
      eq: ['lampara', 'vela'],
      ne: ['mesa', 'silla'],
      after: ['mesa', 'silla'],
      in: ['mesa', 'silla'],
      lt: ['silla'],
      lte: ['lampara', 'silla'],
      gt: ['mesa'],
      gte: ['lampara', 'mesa'],
      numeric: ['lampara', 'mesa'],
      dates: ['lampara', 'mesa'],
      boolean: ['mesa'],
      contains: ['lampara'],
      exists: ['lampara', 'mesa', 'silla'],
      missing: ['silla'],
    })
  })

  it('takes every condition at once, on one field and on several', async () => {
    const { slugs } = await stocked('where-and')

    expect([
      await slugs({ category: { eq: 'muebles' }, inStock: { eq: true } }),
      await slugs({ category: { eq: 'luz' }, labels: { contains: 'cera' } }),
      await slugs({ price: { gt: 9, lt: 120 } }),
      await slugs({ price: { exists: false, gt: 1 } }),
      await slugs({ category: { in: ['luz', 'muebles'] }, price: { exists: false } }),
    ]).toEqual([['silla'], ['vela'], ['lampara'], [], ['vela']])
  })

  it('orders by an indexed field, either way, a page at a time, leaving out the entries without it', async () => {
    const { list } = await stocked('where-order')
    const pages = async (direction: 'asc' | 'desc') => {
      const first = await list(undefined, { orderBy: { field: 'price', direction }, limit: 2 })
      const second = await list(undefined, {
        orderBy: { field: 'price', direction },
        limit: 2,
        cursor: first.nextCursor ?? '',
      })
      return [first.slugs, second.slugs, second.nextCursor]
    }

    const ascending = await list(undefined, { orderBy: { field: 'price' }, limit: 1 })
    const turned = await reasonOf(
      list(undefined, {
        orderBy: { field: 'price', direction: 'desc' },
        cursor: ascending.nextCursor ?? '',
      }),
    )

    expect(turned).toMatchObject({ code: 'invalid_input' })
    expect(await pages('asc')).toEqual([['silla', 'lampara'], ['mesa'], null])
    expect(await pages('desc')).toEqual([['mesa', 'lampara'], ['silla'], null])
    expect(
      (await list({ category: { eq: 'luz' } }, { orderBy: { field: 'released' } })).slugs,
    ).toEqual(['vela', 'lampara'])
    expect((await list({ category: { eq: 'muebles' } }, { limit: 1 })).nextCursor).not.toBeNull()
  })

  it('orders by an indexed field over a locale and the one it falls back to, a page at a time, each path once', async () => {
    const shop = await stocked('where-fallback')
    const lamp = await shop.world.writer.createDraft({
      collection: 'products',
      locale: 'en',
      slug: 'lampara',
      markdown: markdownOf('lampara', { price: 30, category: 'luz' }),
    })
    if (lamp.entry === undefined) throw new Error('lampara was not saved in en')
    await shop.world.writer.publish({ id: lamp.entry.id, version: lamp.entry.version })
    const site = { ...shop.world.tenant.site, localeFallbacks: new Map([['en', ['es']]]) }
    const reader = agent({ ...shop.world.reader, site, reader: true })
    const page = async (cursor?: string) => {
      const listed = await reader.listEntries({
        collection: 'products',
        locale: 'en',
        where: { price: { exists: true } },
        orderBy: { field: 'price', direction: 'asc' },
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      })
      return {
        entries: listed.entries.map((entry) => `${entry.locale}:${entry.slug}`),
        nextCursor: listed.nextCursor,
      }
    }

    const first = await page()
    const second = await page(first.nextCursor ?? '')

    expect([first.entries, second.entries, second.nextCursor]).toEqual([
      ['es:silla', 'en:lampara'],
      ['es:mesa'],
      null,
    ])
  })

  it('pages a filtered listing newest first, as a listing without where', async () => {
    const { list } = await stocked('where-pages')
    const first = await list({ category: { eq: 'luz' } }, { limit: 1 })
    const second = await list(
      { category: { eq: 'luz' } },
      { limit: 1, cursor: first.nextCursor ?? '' },
    )

    expect([first.slugs, second.slugs, second.nextCursor]).toEqual([['vela'], ['lampara'], null])
    await expect(
      list(
        { category: { eq: 'luz' } },
        { orderBy: { field: 'price' }, cursor: first.nextCursor ?? '' },
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('refuses a field the collection does not index, a value of another type and an operator its kind has not', async () => {
    const { list, world } = await stocked('where-refused')

    expect(await reasonOf(list({ note: { eq: 'x' } }))).toEqual({
      code: 'invalid_input',
      message: 'The field "note" of "products" is not indexed, so where and orderBy cannot use it.',
      fix: 'Use an indexed field of "products": price, category, released, inStock, labels.',
    })
    expect(await reasonOf(list({ price: { eq: '9' } }))).toEqual({
      code: 'invalid_input',
      message: 'The field "price" is compared with "9", but it holds a number.',
      fix: 'Compare "price" with a number.',
    })
    expect(await reasonOf(list({ price: { in: [9, true] } }))).toMatchObject({
      message: 'The field "price" is compared with true, but it holds a number.',
    })
    expect(await reasonOf(list({ inStock: { gt: 0 } }))).toEqual({
      code: 'invalid_input',
      message: 'The field "inStock" is indexed as boolean, which gt does not compare.',
      fix: 'Use eq, ne, in, exists on "inStock".',
    })
    expect(await reasonOf(list({ labels: { eq: 'led' } }))).toMatchObject({
      fix: 'Use contains, exists on "labels".',
    })
    expect(await reasonOf(list(undefined, { orderBy: { field: 'labels' } }))).toEqual({
      code: 'invalid_input',
      message: 'The field "labels" holds a list of strings, which has no order.',
      fix: 'Order by an indexed field that holds one value.',
    })
    expect(await reasonOf(list(undefined, { orderBy: { field: 'title' } }))).toMatchObject({
      message:
        'The field "title" of "products" is not indexed, so where and orderBy cannot use it.',
    })
    expect(
      await reasonOf(
        world.writer.listEntries({ collection: 'products', where: { price: { gt: 1 } } }),
      ),
    ).toEqual({
      code: 'invalid_input',
      message: 'where and orderBy read what the site publishes or a preview shows, not drafts.',
      fix: 'Pass published: true, or leave where and orderBy out.',
    })
    expect(
      await reasonOf(
        world.writer.listEntries({
          collection: 'notes',
          published: true,
          where: { title: { eq: 'x' } },
        }),
      ),
    ).toEqual({
      code: 'invalid_input',
      message: 'The field "title" of "notes" is not indexed, so where and orderBy cannot use it.',
      fix: '"notes" indexes no field: declare one with .meta(hollware({ index: true })).',
    })
  })
})

async function staged(label: string, filled: boolean) {
  const shop = await catalog(label)
  if (filled) await shop.fill()
  await shop.publish('lampara', { price: 25.5, category: 'luz', released: '2026-11-02' })
  await shop.publish('mesa', { price: 120, category: 'muebles', released: '2026-10-15' })
  await shop.publish('silla', { price: 9, category: 'muebles', released: '2026-12-01' })
  const vela = await shop.publish('vela', { category: 'luz', released: '2026-09-30' })
  const borrador = await shop.write('borrador', { price: 10, category: 'luz' })
  const changeset = (await shop.world.writer.createChangeset({ title: 'Precios' })).changeset.id
  await shop.write('silla', { price: 200, category: 'oferta', released: '2026-12-01' }, changeset)
  await shop.write('nueva', { price: 50, category: 'luz', released: '2026-12-05' }, changeset)
  await shop.world.writer.createDraft({
    collection: 'products',
    locale: 'es',
    slug: 'sin-precio',
    markdown:
      '---\ntitle: Sin precio\nprice: null\nreleased: 2026-12-06\ninStock: true\n---\n\nTexto.\n',
    changeset,
  })
  await shop.world.writer.unpublish({ id: vela, changeset })
  const readerOf = (view: { readonly changeset: string } | { readonly entry: string }) => {
    const reader = agent({ ...shop.world.context({ view, principal: BINDING }), reader: true })
    return async (
      where?: Readonly<Record<string, FieldFilter>>,
      more: {
        readonly orderBy?: { readonly field: string; readonly direction?: 'asc' | 'desc' }
        readonly limit?: number
        readonly cursor?: string
      } = {},
    ) => {
      const page = await reader.listEntries({
        collection: 'products',
        ...(where === undefined ? {} : { where }),
        ...more,
      })
      return { slugs: page.entries.map((entry) => entry.slug), nextCursor: page.nextCursor }
    }
  }
  return {
    ...shop,
    candidate: readerOf({ changeset }),
    draft: readerOf({ entry: borrador.id }),
  }
}

describe('where on a preview', () => {
  it('filters what a ChangeSet would publish: its items over the published entries', async () => {
    const { candidate, slugs } = await staged('where-candidate', true)
    const sorted = async (where: Readonly<Record<string, FieldFilter>>) =>
      (await candidate(where)).slugs.toSorted()

    expect({
      luz: await sorted({ category: { eq: 'luz' } }),
      muebles: await sorted({ category: { eq: 'muebles' } }),
      over: await sorted({ price: { gt: 100 } }),
      between: await sorted({ price: { gte: 25.5, lte: 120 } }),
      priced: await sorted({ price: { exists: true } }),
      unpriced: await sorted({ price: { exists: false } }),
      both: await sorted({ category: { in: ['luz', 'oferta'] }, price: { lt: 100 } }),
    }).toEqual({
      luz: ['lampara', 'nueva'],
      muebles: ['mesa'],
      over: ['mesa', 'silla'],
      between: ['lampara', 'mesa', 'nueva'],
      priced: ['lampara', 'mesa', 'nueva', 'silla'],
      unpriced: ['sin-precio'],
      both: ['lampara', 'nueva'],
    })
    expect(await slugs({ price: { gt: 100 } })).toEqual(['mesa'])
  })

  it('filters what a preview of one entry shows: its latest revision over the published entries', async () => {
    const { draft } = await staged('where-draft', true)

    expect((await draft({ category: { eq: 'luz' } })).slugs.toSorted()).toEqual([
      'borrador',
      'lampara',
      'vela',
    ])
    expect((await draft({ price: { lte: 10 } })).slugs.toSorted()).toEqual(['borrador', 'silla'])
    expect((await draft({ price: { exists: false } })).slugs).toEqual(['vela'])
  })

  it('orders a ChangeSet by the values it would publish, a page at a time, either way', async () => {
    const { candidate } = await staged('where-candidate-order', true)
    const pages = async (direction: 'asc' | 'desc') => {
      const first = await candidate(undefined, { orderBy: { field: 'price', direction }, limit: 2 })
      const second = await candidate(undefined, {
        orderBy: { field: 'price', direction },
        limit: 2,
        cursor: first.nextCursor ?? '',
      })
      return [first.slugs, second.slugs, second.nextCursor]
    }
    const ascending = await candidate(undefined, { orderBy: { field: 'price' }, limit: 1 })

    expect(await pages('asc')).toEqual([['lampara', 'nueva'], ['mesa', 'silla'], null])
    expect(await pages('desc')).toEqual([['silla', 'mesa'], ['nueva', 'lampara'], null])
    expect(
      (await candidate({ category: { eq: 'luz' } }, { orderBy: { field: 'released' } })).slugs,
    ).toEqual(['lampara', 'nueva'])
    expect(
      await reasonOf(
        candidate(undefined, {
          orderBy: { field: 'price', direction: 'desc' },
          cursor: ascending.nextCursor ?? '',
        }),
      ),
    ).toMatchObject({ code: 'invalid_input' })
    expect(
      await reasonOf(candidate(undefined, { cursor: ascending.nextCursor ?? '' })),
    ).toMatchObject({ code: 'invalid_input' })
  })

  it('answers before the cron fills the index, which it does not read', async () => {
    const { candidate, slugs } = await staged('where-candidate-unfilled', false)

    expect((await candidate({ price: { gt: 100 } })).slugs.toSorted()).toEqual(['mesa', 'silla'])
    expect(await reasonOf(slugs({ price: { gt: 100 } }))).toMatchObject({ code: 'unavailable' })
  })
})

describe('the backfill of the index by the cron', () => {
  it('fills a field indexed after its entries were published, a page at a time, and answers unavailable until it is whole', async () => {
    const { fill, write, publish, list, slugs, rows, db, world } = await catalog('fields-backfill')
    await write('borrador', { price: 0 })
    for (const [slug, price] of [
      ['uno', 1],
      ['dos', 2],
      ['tres', 3],
    ] as const) {
      await publish(slug, { price })
    }
    const unfilled = await reasonOf(slugs({ price: { gte: 0 } }))
    const unordered = await reasonOf(list(undefined, { orderBy: { field: 'price' } }))
    const before = await rows()

    const filling = await fill(2)
    const partial = await reasonOf(slugs({ price: { gte: 0 } }))
    const half = (await rows()).filter((row) => row.field === 'price').length
    await publish('cuatro', { price: 4 })
    await fill(2)
    await fill(2)
    const { results: fields } = await db
      .prepare(
        "SELECT field, ready_at FROM indexed_fields WHERE site_id = ?1 AND collection = 'products' ORDER BY field",
      )
      .bind(world.tenant.key)
      .all()

    expect(unfilled).toEqual({
      code: 'unavailable',
      message: 'The index of "price" in "products" is still being filled.',
      fix: 'Try again in a few minutes: the cron fills the index of a field after it is declared indexed.',
    })
    expect(unordered).toMatchObject({ code: 'unavailable' })
    expect(before).toEqual([])
    expect(filling).toBe(5)
    expect(partial).toMatchObject({ code: 'unavailable' })
    expect(half).toBe(2)
    expect(await slugs({ price: { gte: 2 } })).toEqual(['cuatro', 'dos', 'tres'])
    expect(
      (await rows()).filter((row) => row.field === 'price').map((row) => row.value_number),
    ).toEqual([4, 2, 3, 1])
    expect(fields).toEqual(
      ['category', 'inStock', 'labels', 'price', 'released'].map((field) => ({
        field,
        ready_at: AT,
      })),
    )
    expect(await fill()).toBe(0)
  })

  it('keeps the index of a field apart per collection when two collections index a field of one name', async () => {
    const gadgets = defineCollection({
      schema: z.looseObject({
        title: z.string().min(1),
        price: z
          .number()
          .optional()
          .meta(hollware({ index: true })),
      }),
      routes: { es: '/aparatos/:slug/', en: '/en/gadgets/:slug/' },
    })
    const world = await newHelp('fields-shared', undefined, undefined, { products, gadgets })
    const db = routed(env.DB, world.tenant.key)
    const publishIn = async (collection: string, slug: string, markdown: string) => {
      const saved = await world.writer.createDraft({ collection, locale: 'es', slug, markdown })
      if (saved.outcome === 'refused' || saved.entry === undefined) throw new Error(slug)
      await world.writer.publish({ id: saved.entry.id, version: saved.entry.version })
    }
    await publishIn('products', 'lampara', markdownOf('lampara', { price: 25.5 }))
    await publishIn('gadgets', 'radio', '---\ntitle: Radio\nprice: 5\n---\n\nRadio.\n')
    await publishIn('gadgets', 'tele', '---\ntitle: Tele\nprice: 7\n---\n\nTele.\n')
    const gadgetsOver = (price: number) =>
      world.writer.listEntries({
        collection: 'gadgets',
        published: true,
        where: { price: { gt: price } },
      })
    const prices = async () => {
      const { results } = await db
        .prepare(
          `SELECT collection, value_number FROM field_index WHERE site_id = ?1 AND field = 'price'
            ORDER BY collection, value_number`,
        )
        .bind(world.tenant.key)
        .all()
      return results
    }

    await fillFieldIndex(db, helpSite(world.tenant.key, undefined, { products }), AT)
    await fillFieldIndex(db, world.tenant.site, AT, 2)
    const filling = await reasonOf(gadgetsOver(6))
    const products25 = await world.writer.listEntries({
      collection: 'products',
      published: true,
      where: { price: { gte: 25 } },
    })
    await fillFieldIndex(db, world.tenant.site, AT, 2)

    expect(filling).toMatchObject({ code: 'unavailable' })
    expect(products25.entries.map((entry) => entry.slug)).toEqual(['lampara'])
    expect((await gadgetsOver(6)).entries.map((entry) => entry.slug)).toEqual(['tele'])
    expect(await prices()).toEqual([
      { collection: 'gadgets', value_number: 5 },
      { collection: 'gadgets', value_number: 7 },
      { collection: 'products', value_number: 25.5 },
    ])
  })

  it('drops the index of a field no longer indexed, and orders only by values of the kind declared now', async () => {
    const { fill, rows, db, world } = await stocked('fields-dropped')
    const recast = defineCollection({
      schema: z.looseObject({
        title: z.string().min(1),
        category: z
          .number()
          .optional()
          .meta(hollware({ index: true })),
        price: z
          .number()
          .optional()
          .meta(hollware({ index: true })),
      }),
      routes: { es: '/productos/:slug/', en: '/en/products/:slug/' },
    })
    const site = helpSite(world.tenant.key, undefined, { products: recast })
    const reader = agent(
      contextFor({ ...world.tenant, site }, world.plain, { clock: world.time.clock }),
    )
    await fillFieldIndex(db, site, AT)
    const ordered = await reader.listEntries({
      collection: 'products',
      published: true,
      orderBy: { field: 'category' },
    })
    const left = new Set((await rows()).map((row) => row.field))
    await fillFieldIndex(db, helpSite(world.tenant.key, undefined, { products: unindexed }), AT)

    expect(ordered.entries).toEqual([])
    expect(left).toEqual(new Set(['category', 'price']))
    expect(await rows()).toEqual([])
    expect(await fill()).toBe(5)
  })
})
