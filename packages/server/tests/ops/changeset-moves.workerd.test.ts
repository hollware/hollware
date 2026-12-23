import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { changesetPlan } from '../../src/ops/changeset-plan.ts'
import { generationOf } from '../../src/ops/generation.ts'
import type { ContentStore } from '../../src/ports.ts'
import { newHelp } from './help.ts'
import { agent, blogFrontmatter, warmUpComark } from './support.ts'
import { createPost, newWorld, publishPost } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const post = (title: string, body = 'Text.') =>
  `${blogFrontmatter({ title, translationGroup: title.toLowerCase() })}\n${body}\n`

type Help = Awaited<ReturnType<typeof newHelp>>

async function opened(world: Help): Promise<string> {
  return (await world.writer.createChangeset({ title: 'Reorganize help' })).changeset.id
}

const inside = (world: Help, changeset: string, slug: string) =>
  world.writer.getEntry({ collection: 'help', locale: 'es', slug, changeset })

const outside = (world: Help, slug: string) =>
  world.writer.getEntry({ collection: 'help', locale: 'es', slug })

function writerOnly(world: Help) {
  return agent(
    world.context({
      principal: {
        kind: 'token',
        userId: world.tenant.userId,
        tokenId: world.tenant.tokenId,
        site: world.tenant.key,
        scopes: ['content:read', 'content:write'],
      },
    }),
  )
}

describe('move_entry in a ChangeSet', () => {
  it('moves a published entry there with content:write, and plans its redirect for when it goes live', async () => {
    const world = await newHelp('changeset-move')
    await world.page('facturacion')
    const pagos = await world.page('pagos')
    await world.publishAll('facturacion', 'pagos')
    const changeset = await opened(world)
    const published = await outside(world, 'pagos')

    const moved = await writerOnly(world).moveEntry({
      id: pagos.id,
      version: published.entry?.version ?? 0,
      slug: 'cobros',
      parent: 'facturacion',
      changeset,
    })

    expect([
      moved.outcome,
      moved.entry?.slugPath,
      moved.entry?.parent,
      moved.entry?.position,
      moved.entry?.version,
    ]).toEqual(['moved', 'facturacion/cobros', 'facturacion', null, 3])
    expect(moved.redirect).toEqual({
      collection: 'help',
      locale: 'es',
      from: 'pagos',
      to: 'cobros',
      fromPath: '/ayuda/pagos/',
      toPath: '/ayuda/facturacion/cobros/',
      entryId: pagos.id,
    })
    expect((await inside(world, changeset, 'cobros')).entry?.id).toBe(pagos.id)
    expect((await inside(world, changeset, 'pagos')).outcome).toBe('not_found')
    const site = await outside(world, 'pagos')
    expect([site.entry?.slugPath, site.entry?.version]).toEqual(['pagos', 2])
    expect((await outside(world, 'cobros')).outcome).toBe('not_found')
    expect((await world.writer.listRedirects()).redirects).toEqual([])
    expect((await world.writer.listRedirects({ changeset })).redirects).toEqual([moved.redirect])
    const linking = async (href: string, inChangeset?: string) =>
      (
        await world.writer.validate({
          collection: 'help',
          locale: 'es',
          slug: 'indice',
          markdown: `---\ntitle: Índice\n---\n\n[Cobros](${href}).\n`,
          ...(inChangeset === undefined ? {} : { changeset: inChangeset }),
        })
      ).verdict.errors.map((error) => error.code)
    expect(await linking('/ayuda/facturacion/cobros/', changeset)).toEqual([])
    expect(await linking('/ayuda/pagos/', changeset)).toEqual(['internal-links-resolve.missing'])
    expect(await linking('/ayuda/pagos/')).toEqual([])
    expect(
      (await world.writer.listRedirects({ changeset, collection: 'notes' })).redirects,
    ).toEqual([])
  })

  it('plans no move of a collection the site no longer has, and the redirect of one it has', async () => {
    const world = await newHelp('changeset-move-gone')
    const pagos = await world.page('pagos')
    await world.publishAll('pagos')
    const changeset = await opened(world)
    const published = await outside(world, 'pagos')
    await world.writer.moveEntry({
      id: pagos.id,
      version: published.entry?.version ?? 0,
      slug: 'cobros',
      changeset,
    })
    const context = world.context()
    const generation = await generationOf(context, changeset)
    if (generation === null) throw new Error('no generation')
    const without = {
      ...context,
      site: {
        ...context.site,
        collections: new Map([...context.site.collections].filter(([name]) => name !== 'help')),
      },
    }
    const planned = async (at: typeof context) => [
      ...((
        await changesetPlan(at, changeset, generation, '2026-12-21T00:00:00.000Z')
      )?.redirects.keys() ?? []),
    ]

    expect([await planned(context), await planned(without)]).toEqual([['help/es/pagos'], []])
  })

  it('plans no redirect for an entry never published, or one moved back to where the site has it', async () => {
    const world = await newHelp('changeset-move-back')
    const borrador = await world.page('borrador')
    const vivo = await world.page('vivo')
    await world.publishAll('vivo')
    const changeset = await opened(world)
    const live = (await outside(world, 'vivo')).entry

    const draft = await world.writer.moveEntry({
      id: borrador.id,
      version: borrador.version,
      slug: 'otro',
      changeset,
    })
    const away = await world.writer.moveEntry({
      id: vivo.id,
      version: live?.version ?? 0,
      slug: 'lejos',
      changeset,
    })
    const back = await world.writer.moveEntry({
      id: vivo.id,
      version: away.entry?.version ?? 0,
      slug: 'vivo',
      changeset,
    })

    expect([draft.outcome, draft.redirect]).toEqual(['moved', undefined])
    expect([away.outcome, away.redirect?.from, away.redirect?.to]).toEqual([
      'moved',
      'vivo',
      'lejos',
    ])
    expect([back.outcome, back.redirect, back.entry?.slug, back.entry?.version]).toEqual([
      'moved',
      undefined,
      'vivo',
      4,
    ])
    expect((await world.writer.listRedirects({ changeset })).redirects).toEqual([])
  })

  it('pages the redirects it plans, the latest move first', async () => {
    const world = await newHelp('changeset-move-pages')
    await world.page('uno')
    await world.page('dos')
    await world.page('tres')
    await world.publishAll('uno', 'dos', 'tres')
    const changeset = await opened(world)
    for (const [slug, to, at] of [
      ['uno', 'uno-nuevo', '2026-10-13T11:00:00.000Z'],
      ['dos', 'dos-nuevo', '2026-10-13T12:00:00.000Z'],
      ['tres', 'tres-nuevo', '2026-10-13T12:00:00.000Z'],
    ] as const) {
      const entry = (await outside(world, slug)).entry
      world.time.set(at)
      await world.writer.moveEntry({
        id: entry?.id ?? '',
        version: entry?.version ?? 0,
        slug: to,
        changeset,
      })
    }

    const pages: string[][] = []
    let cursor: string | null | undefined
    do {
      const page = await world.writer.listRedirects({
        changeset,
        limit: 1,
        ...(cursor === undefined || cursor === null ? {} : { cursor }),
      })
      pages.push(page.redirects.map((redirect) => redirect.to))
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(pages).toEqual([['tres-nuevo'], ['dos-nuevo'], ['uno-nuevo']])
  })

  it('refuses an index, an entry with children, a slug the ChangeSet holds and a parent that cannot take it', async () => {
    const world = await newHelp('changeset-move-refuse')
    await world.page('cuenta')
    const perfil = await world.page('perfil', 'cuenta')
    const suelto = await world.page('suelto')
    const borrador = await world.page('borrador')
    await world.page('a')
    await world.page('b', 'a')
    await world.page('c', 'b')
    await world.publishAll('cuenta', 'perfil', 'suelto')
    const changeset = await opened(world)
    const live = (await outside(world, 'suelto')).entry
    const move = (input: { slug?: string; parent?: string | null; index?: number }) =>
      world.writer.moveEntry({ id: suelto.id, version: live?.version ?? 0, changeset, ...input })
    await world.writer.moveEntry({
      id: borrador.id,
      version: borrador.version,
      slug: 'ocupado',
      changeset,
    })

    await expect(move({ index: 0 })).rejects.toThrow('moves without index')
    const cuenta = (await outside(world, 'cuenta')).entry
    await expect(
      world.writer.moveEntry({
        id: cuenta?.id ?? '',
        version: cuenta?.version ?? 0,
        slug: 'mi-cuenta',
        changeset,
      }),
    ).rejects.toThrow('In a ChangeSet an entry moves without children, and cuenta has 1.')
    expect((await move({ slug: 'ocupado' })).outcome).toBe('taken')
    expect((await move({ slug: 'perfil' })).outcome).toBe('taken')
    expect((await move({ slug: 'borrador' })).outcome).toBe('moved')
    expect(
      (
        await world.writer.moveEntry({
          id: perfil.id,
          version: (await outside(world, 'perfil')).entry?.version ?? 0,
          parent: 'perfil',
          changeset,
        })
      ).reason,
    ).toBe('cycle')
    const now = (await inside(world, changeset, 'borrador')).entry
    const again = (parent: string) =>
      world.writer.moveEntry({ id: suelto.id, version: now?.version ?? 0, parent, changeset })
    expect((await again('nadie')).reason).toBe('missing')
    expect((await again('c')).reason).toBe('too_deep')
    expect((await again('b')).reason).toBe('unpublished')
    expect(
      (
        await world.writer.moveEntry({
          id: suelto.id,
          version: 1,
          slug: 'tarde',
          changeset,
        })
      ).outcome,
    ).toBe('conflict')
    expect(
      (
        await world.writer.moveEntry({
          id: suelto.id,
          version: now?.version ?? 0,
          slug: 'nota',
          parent: 'cuenta',
          changeset,
        })
      ).entry?.slugPath,
    ).toBe('cuenta/nota')
    const under = await world.writer.unpublish({ id: cuenta?.id ?? '', changeset })
    expect(under.children?.map((child) => child.slug)).toEqual(['perfil', 'nota'])
  })

  it('takes a parent the ChangeSet changes as live, and answers unchanged and not_found', async () => {
    const world = await newHelp('changeset-move-parent')
    const guia = await world.page('guia')
    const vivo = await world.page('vivo')
    await world.publishAll('vivo')
    const changeset = await opened(world)
    await world.writer.updateDraft({
      id: guia.id,
      version: guia.version,
      markdown: '---\ntitle: Guía\n---\n\nLista para salir.\n',
      changeset,
    })
    const live = (await outside(world, 'vivo')).entry

    const same = await world.writer.moveEntry({
      id: vivo.id,
      version: live?.version ?? 0,
      slug: 'vivo',
      changeset,
    })
    const under = await world.writer.moveEntry({
      id: vivo.id,
      version: live?.version ?? 0,
      parent: 'guia',
      changeset,
    })
    const gone = await world.writer.moveEntry({
      id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
      version: 1,
      slug: 'x',
      changeset,
    })

    expect(same.outcome).toBe('unchanged')
    expect([under.outcome, under.entry?.slugPath]).toEqual(['moved', 'guia/vivo'])
    expect(gone.outcome).toBe('not_found')
  })

  it('refuses a ChangeSet that is not open', async () => {
    const world = await newHelp('changeset-move-closed')
    const nota = await world.page('nota')
    const changeset = await opened(world)
    await world.writer.abandonChangeset({ id: changeset })

    await expect(
      world.writer.moveEntry({ id: nota.id, version: nota.version, slug: 'otra', changeset }),
    ).rejects.toThrow(`The ChangeSet ${changeset} is not open in this site.`)
    await expect(world.writer.unpublish({ id: nota.id, changeset })).rejects.toThrow(
      `The ChangeSet ${changeset} is not open in this site.`,
    )
    await expect(world.writer.listRedirects({ changeset })).rejects.toThrow(
      `The ChangeSet ${changeset} is not open in this site.`,
    )
  })
})

describe('a move or an unpublish in a ChangeSet that loses a race', () => {
  it('renames a child in its place, and refuses a parent in a flat collection', async () => {
    const world = await newHelp('changeset-move-place')
    await world.page('cuenta')
    await world.page('a', 'cuenta')
    const b = await world.page('b', 'cuenta')
    const nota = await world.page('nota', undefined, 'notes')
    const changeset = await opened(world)

    const renamed = await world.writer.moveEntry({
      id: b.id,
      version: b.version,
      slug: 'be',
      changeset,
    })
    const flat = await world.writer.moveEntry({
      id: nota.id,
      version: nota.version,
      parent: null,
      changeset,
    })

    expect([renamed.entry?.slugPath, renamed.entry?.parent, renamed.entry?.position]).toEqual([
      'cuenta/be',
      'cuenta',
      1,
    ])
    expect(flat.reason).toBe('not_nested')
  })

  it('writes nothing when the entry changed, the ChangeSet closed or the entry left after it was read', async () => {
    let race: (store: ContentStore) => Promise<void> = async () => {}
    const world = await newHelp('changeset-move-race', (store) => ({
      ...store,
      moveIn: async (site, changeset, write) => {
        await race(store)
        return store.moveIn(site, changeset, write)
      },
      unpublishIn: async (site, changeset, entryId) => {
        await race(store)
        return store.unpublishIn(site, changeset, entryId)
      },
    }))
    const nota = await world.page('nota')
    const otra = await world.page('otra')
    const changeset = await opened(world)
    const key = world.tenant.key

    race = async (store) => {
      race = async () => {}
      await store.moveIn(key, changeset, {
        entryId: nota.id,
        expectedVersion: nota.version,
        slug: 'primera',
        slugPath: 'primera',
        parentId: null,
      })
    }
    const late = await world.writer.moveEntry({
      id: nota.id,
      version: nota.version,
      slug: 'segunda',
      changeset,
    })
    race = async (store) => {
      race = async () => {}
      await store.trashEntry(key, { entryId: otra.id, expectedVersion: otra.version })
    }
    const trashed = await world.writer.unpublish({ id: otra.id, changeset })
    race = async (store) => {
      race = async () => {}
      await store.abandonChangeset(key, changeset)
    }
    const closed = world.writer.unpublish({ id: nota.id, changeset })

    expect([late.outcome, late.conflict?.currentVersion]).toEqual(['conflict', 2])
    expect(trashed.outcome).toBe('not_found')
    await expect(closed).rejects.toThrow(`The ChangeSet ${changeset} is not open in this site.`)
    expect(
      (await world.writer.getChangeset({ id: changeset })).items?.map((item) => [
        item.entry.slug,
        item.entry.status,
      ]),
    ).toEqual([['primera', 'draft']])
  })

  it('moves nothing into a ChangeSet that closed after it was read', async () => {
    let race: (store: ContentStore) => Promise<void> = async () => {}
    const world = await newHelp('changeset-move-closed-race', (store) => ({
      ...store,
      moveIn: async (site, changeset, write) => {
        await race(store)
        return store.moveIn(site, changeset, write)
      },
    }))
    const nota = await world.page('nota')
    const changeset = await opened(world)
    race = async (store) => {
      await store.abandonChangeset(world.tenant.key, changeset)
    }

    await expect(
      world.writer.moveEntry({ id: nota.id, version: nota.version, slug: 'otra', changeset }),
    ).rejects.toThrow(`The ChangeSet ${changeset} is not open in this site.`)
    expect((await world.writer.getChangeset({ id: changeset })).items).toEqual([])
  })
})

describe('unpublish in a ChangeSet', () => {
  it('makes the entry a draft there only, once the ChangeSet has none of its children live', async () => {
    const world = await newHelp('changeset-unpublish')
    await world.page('facturacion')
    const pagos = await world.page('pagos', 'facturacion')
    const perfil = await world.page('perfil')
    await world.publishAll('facturacion', 'pagos', 'perfil')
    const changeset = await opened(world)
    const facturacion = (await outside(world, 'facturacion')).entry
    const live = (await outside(world, 'perfil')).entry
    await world.writer.moveEntry({
      id: perfil.id,
      version: live?.version ?? 0,
      parent: 'facturacion',
      changeset,
    })

    const blocked = await world.writer.unpublish({ id: facturacion?.id ?? '', changeset })
    const child = await world.writer.unpublish({ id: pagos.id, changeset })
    const still = await world.writer.unpublish({ id: facturacion?.id ?? '', changeset })
    await world.writer.unpublish({ id: perfil.id, changeset })
    const done = await world.writer.unpublish({ id: facturacion?.id ?? '', changeset })

    expect([blocked.outcome, blocked.children?.map((one) => one.slug)]).toEqual([
      'has_children',
      ['pagos', 'perfil'],
    ])
    expect([child.outcome, child.entry?.status]).toEqual(['unpublished', 'draft'])
    expect(still.children?.map((one) => one.slug)).toEqual(['perfil'])
    expect([done.outcome, done.entry?.status, done.entry?.version]).toEqual([
      'unpublished',
      'draft',
      (facturacion?.version ?? 0) + 1,
    ])
    expect((await outside(world, 'facturacion')).entry?.status).toBe('published')
    expect((await outside(world, 'pagos')).entry?.status).toBe('published')
    expect(
      (await world.writer.unpublish({ id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', changeset })).outcome,
    ).toBe('not_found')
  })

  it('checks links on the site as the ChangeSet has it: an unpublished entry is a draft, a moved one is at its new slug', async () => {
    const world = await newWorld(env.DB, 'changeset-unpublish-links')
    const write = async (slug: string) => {
      const en = await createPost(world, { slug })
      await createPost(world, { slug: `${slug}-es`, locale: 'es', group: slug })
      return publishPost(world, en)
    }
    const old = await write('old')
    const moving = await write('moving')
    const changeset = (await world.agent.createChangeset({ title: 'Tidy' })).changeset.id
    await world.agent.unpublish({ id: old.id, changeset })
    await world.agent.moveEntry({
      id: moving.id,
      version: moving.version,
      slug: 'moved',
      changeset,
    })
    const linking = (...hrefs: string[]) => ({
      collection: 'blog',
      locale: 'en',
      slug: 'index',
      markdown: post('Index', hrefs.map((href) => `[link](${href})`).join(' and ')),
    })
    const links = async (hrefs: string[], inChangeset?: string) =>
      (
        await world.agent.validate({
          ...linking(...hrefs),
          ...(inChangeset === undefined ? {} : { changeset: inChangeset }),
        })
      ).verdict.errors
        .filter((error) => error.contract === 'internal-links-resolve')
        .map((error) => error.message)

    expect(await links(['/en/blog/old/', '/en/blog/moving/'], changeset)).toEqual([
      'The link "/en/blog/old/" points at the entry blog/en/old, which is not published yet (draft).',
      'The link "/en/blog/moving/" points at the entry blog/en/moving, which does not exist.',
    ])
    expect(await links(['/en/blog/moved/'], changeset)).toEqual([])
    expect(await links(['/en/blog/old/', '/en/blog/moving/', '/en/blog/moved/'])).toEqual([
      'The link "/en/blog/moved/" points at the entry blog/en/moved, which does not exist.',
    ])
  })
})
