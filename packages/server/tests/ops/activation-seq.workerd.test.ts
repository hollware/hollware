import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { d1Catalog, d1Uploads, r2Files } from '../../src/media/cloudflare.ts'
import { updateAsset, uploadAsset } from '../../src/ops/assets.ts'
import type { Media } from '../../src/ports.ts'
import { newHelp } from './help.ts'
import { blogPost, warmUpComark } from './support.ts'
import { createPost, newWorld, publishPost } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const page = (title: string, body: string, group?: string) =>
  `---\ntitle: ${title}\n${group === undefined ? '' : `translationGroup: ${group}\n`}---\n\n${body}\n`

describe('the activation of what a site publishes', () => {
  it('rises with each change to what the site publishes, and never with a draft or a ChangeSet', async () => {
    const world = await newHelp('activation-seq')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    await world.page('facturacion')
    const nota = await world.page('nota')
    const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
    const base = async () => (await world.writer.getChangeset({ id })).base
    const drafted = await base()

    await world.publishAll('pagos', 'envios', 'facturacion')
    const published = await base()
    const first = page('Pagos', 'Con tarjeta.')
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      markdown: first,
    })
    await world.writer.moveEntry({
      id: nota.id,
      version: (await world.current('nota')).version,
      slug: 'aviso',
      parent: 'facturacion',
    })
    const saved = await base()
    await world.writer.updateDraft({
      id: envios.id,
      version: (await world.current('envios')).version,
      markdown: page('Envíos', 'En el ChangeSet.'),
      changeset: id,
    })
    await world.writer.moveEntry({
      id: envios.id,
      version: (await world.current('envios')).version + 1,
      slug: 'despachos',
      parent: 'facturacion',
      changeset: id,
    })
    await world.writer.unpublish({ id: pagos.id, changeset: id })
    const inChangeset = await base()

    await world.publishAll('pagos')
    const a = await base()
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      markdown: page('Pagos', 'Con transferencia.'),
    })
    await world.publishAll('pagos')
    const b = await base()
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      markdown: first,
    })
    await world.publishAll('pagos')
    const backToA = await base()

    expect([drafted, published, saved, inChangeset]).toEqual([
      { releaseId: null, activationSeq: 0 },
      { releaseId: null, activationSeq: 3 },
      { releaseId: null, activationSeq: 3 },
      { releaseId: null, activationSeq: 3 },
    ])
    expect([a?.activationSeq, b?.activationSeq, backToA?.activationSeq]).toEqual([4, 5, 6])
  })

  it('rises when an entry the site publishes moves or is renamed, with its redirects, and when it is taken off the site', async () => {
    const world = await newHelp('activation-seq-moves')
    const pagos = await world.page('pagos')
    const envios = await world.page('envios')
    await world.page('facturacion')
    await world.publishAll('pagos', 'envios', 'facturacion')
    const id = (await world.writer.createChangeset({ title: 'Read' })).changeset.id
    const seq = async () => (await world.writer.getChangeset({ id })).base?.activationSeq
    const published = await seq()

    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      slug: 'cobros',
      parent: 'facturacion',
    })
    const moved = await seq()
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('cobros')).version,
      slug: 'abonos',
    })
    const renamed = await seq()
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('abonos')).version,
      slug: 'cobros',
    })
    const back = await seq()
    await world.writer.unpublish({ id: envios.id })
    const unpublished = await seq()

    expect([published, moved, renamed, back, unpublished]).toEqual([3, 7, 9, 12, 13])
  })
})

describe('the activation of the assets and translations a site publishes', () => {
  it('rises when an asset is uploaded or its alt changes, in any locale, and when an entry publishes another translation group, not when its draft names it', async () => {
    const world = await newWorld(env.DB, 'activation-seq-blog')
    const media: Media = {
      files: r2Files(env.MEDIA),
      images: null,
      catalog: d1Catalog(world.db),
      uploads: d1Uploads(world.db),
      baseUrl: 'https://cms.example.com/assets/',
      download: () => Promise.reject(new Error('no network in this test')),
    }
    const draft = await createPost(world, { slug: 'edge', group: 'edge' })
    await publishPost(
      world,
      await createPost(world, { slug: 'borde', locale: 'es', group: 'edge' }),
    )
    const post = await publishPost(world, draft)
    const id = (await world.agent.createChangeset({ title: 'Read' })).changeset.id
    const seq = async () => (await world.agent.getChangeset({ id })).base?.activationSeq
    const published = await seq()

    const uploaded = await uploadAsset(
      { filename: 'policy.pdf', alt: 'The policy', data: btoa('%PDF-1.7\n%%EOF\n') },
      { ...world.context(), media },
    )
    const afterUpload = await seq()
    await updateAsset(
      { id: uploaded.asset?.id ?? '', alt: 'The new policy' },
      {
        ...world.context(),
        media,
      },
    )
    const afterAlt = await seq()
    await updateAsset(
      { id: uploaded.asset?.id ?? '', locale: 'en', alt: 'The policy, in English' },
      { ...world.context(), media },
    )
    const afterLocaleAlt = await seq()
    const saved = await world.agent.updateDraft({
      id: post.id,
      version: post.version,
      markdown: blogPost({
        title: 'Edge',
        date: '2026-10-01',
        tags: '[a]',
        translationGroup: 'cache',
      }),
    })
    const pair = await createPost(world, { slug: 'cache', locale: 'es', group: 'cache' })
    const regrouped = await seq()
    await world.agent.publish({
      id: saved.entry?.id ?? '',
      version: saved.entry?.version ?? 0,
      group: [{ id: pair.id, version: pair.version }],
    })
    const republished = await seq()

    expect([published, afterUpload, afterAlt, afterLocaleAlt, regrouped, republished]).toEqual([
      2, 3, 4, 5, 5, 7,
    ])
  })
})
