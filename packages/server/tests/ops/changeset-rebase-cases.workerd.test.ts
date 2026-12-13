import { catalogRule, defineCollection, hollware } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import type { ContentStore } from '../../src/ports.ts'
import { newRevision, sectionsOfCount } from '../db/support.ts'
import { newHelp } from './help.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const guides = defineCollection({
  schema: z.looseObject({
    title: z.string().min(1),
    related: z
      .string()
      .optional()
      .meta(hollware({ reference: { collection: 'notes', by: 'slug' } })),
    owner: z
      .string()
      .optional()
      .meta(hollware({ reference: { collection: 'notes', by: 'id' } })),
    labels: z
      .array(z.string())
      .optional()
      .meta(hollware({ merge: 'union' })),
    group: z.string().optional(),
  }),
  routes: { es: '/guias/:slug/', en: '/en/guides/:slug/' },
  translations: { groupBy: 'group' },
})

const brief = defineCollection({
  schema: z.looseObject({ title: z.string().min(1) }),
  routes: { es: '/breves/:slug/', en: '/en/briefs/:slug/' },
  maxMarkdownBytes: 200,
})

const referenceRule = catalogRule('reference')
if (referenceRule === undefined) throw new Error('no reference rule')

const manuals = defineCollection({
  schema: z.looseObject({
    title: z.string().min(1),
    related: z
      .string()
      .optional()
      .meta(hollware({ reference: { collection: 'notes', by: 'slug' } })),
    author: z.string().optional(),
  }),
  routes: { es: '/manuales/:slug/', en: '/en/manuals/:slug/' },
  contracts: [
    referenceRule.make({ field: 'related', collection: 'notes' }, 'warning', 'related'),
    referenceRule.make({ field: 'author', collection: 'notes' }, 'warning', 'author'),
    referenceRule.make(
      { field: 'translator', collection: 'notes', locale: 'en' },
      'warning',
      'translator',
    ),
  ],
})

async function acknowledged(
  world: Awaited<ReturnType<typeof newHelp>>,
  id: string,
  version: number,
) {
  const warned = await world.writer.publish({ id, version })
  const published =
    warned.outcome === 'needs_acknowledgement'
      ? await world.writer.publish({
          id,
          version,
          acknowledgeWarnings: warned.verdict?.warnings ?? [],
        })
      : warned
  if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
}

async function referencing(label: string) {
  const world = await newHelp(label, undefined, undefined, { guides, brief, manuals })
  const note = await world.page('tarifas', undefined, 'notes')
  const published = await world.writer.publish({ id: note.id, version: note.version })
  if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
  const guide = (frontmatter: string, body: string) =>
    `---\ntitle: Guía\n${frontmatter}---\n\n${body}\n`
  const created = await world.writer.createDraft({
    collection: 'guides',
    locale: 'es',
    slug: 'pagos',
    markdown: guide(`related: tarifas\nowner: ${note.id}\n`, 'Primero.'),
  })
  if (created.entry === undefined) throw new Error(JSON.stringify(created))
  const live = await world.writer.publish({
    id: created.entry.id,
    version: created.entry.version,
  })
  if (live.outcome !== 'published') throw new Error(JSON.stringify(live))
  const id = (await world.writer.createChangeset({ title: 'Guides' })).changeset.id
  const read = async (changeset?: string) => {
    const found = await world.writer.getEntry({
      collection: 'guides',
      locale: 'es',
      slug: 'pagos',
      ...(changeset === undefined ? {} : { changeset }),
    })
    if (found.entry === undefined) throw new Error('pagos is gone')
    return found.entry
  }
  const ours = async (markdown: string) => {
    const entry = await read(id)
    await world.writer.updateDraft({
      id: entry.id,
      version: entry.version,
      markdown,
      changeset: id,
    })
  }
  const theirs = async (markdown: string) => {
    const entry = await read()
    const saved = await world.writer.updateDraft({ id: entry.id, version: entry.version, markdown })
    const version = saved.entry?.version ?? 0
    const answer = await world.writer.publish({ id: entry.id, version })
    if (answer.outcome !== 'published') throw new Error(JSON.stringify(answer))
  }
  return { world, note, guide, guideId: created.entry.id, id, ours, theirs }
}

describe('the dependency conflict of a reference', () => {
  it('names a field that references by slug an entry the site moved since', async () => {
    const { world, note, guide, guideId, id, ours, theirs } = await referencing('reference-slug')
    await ours(guide(`related: tarifas\nowner: ${note.id}\n`, 'Nuestro.'))
    const current = await world.writer.getEntry({
      collection: 'notes',
      locale: 'es',
      slug: 'tarifas',
    })
    await world.writer.moveEntry({
      id: note.id,
      version: current.entry?.version ?? 0,
      slug: 'precios',
    })
    await theirs(guide(`related: tarifas\nowner: ${note.id}\nlabels:\n  - suya\n`, 'Primero.'))

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.conflicts).toEqual([
      {
        entry: guideId,
        conflicts: [
          {
            kind: 'dependency',
            id: 'field:related:tarifas',
            reason: 'moved',
            target: { collection: 'notes', locale: 'es', slug: 'tarifas' },
            section: null,
            field: 'related',
            path: 'precios',
          },
        ],
      },
    ])
  })

  it('names a field that references by id an entry the site took off since', async () => {
    const { world, note, guide, guideId, id, ours, theirs } = await referencing('reference-id')
    await ours(guide(`owner: ${note.id}\n`, 'Nuestro.'))
    await world.writer.unpublish({ id: note.id })
    await theirs(guide(`related: tarifas\nowner: ${note.id}\nlabels:\n  - suya\n`, 'Primero.'))

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.conflicts).toEqual([
      {
        entry: guideId,
        conflicts: [
          {
            kind: 'dependency',
            id: `field:owner:${note.id}`,
            reason: 'unpublished',
            target: { collection: 'notes', locale: 'es', slug: 'tarifas' },
            section: null,
            field: 'owner',
            path: null,
          },
        ],
      },
    ])
  })

  it('names no reference to an entry the ChangeSet itself publishes again', async () => {
    const { world, note, guide, id, ours, theirs } = await referencing('reference-back')
    await ours(guide(`owner: ${note.id}\n`, 'Nuestro.'))
    await world.writer.unpublish({ id: note.id })
    const draft = await world.writer.getEntry({
      collection: 'notes',
      locale: 'es',
      slug: 'tarifas',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: note.id,
      version: draft.entry?.version ?? 0,
      markdown: '---\ntitle: Tarifas de nuevo\n---\n\nOtra vez.\n',
      changeset: id,
    })
    await theirs(guide(`related: tarifas\nowner: ${note.id}\nlabels:\n  - suya\n`, 'Primero.'))

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.outcome).toBe('rebased')
  })
})

const file = (title: string, ...sections: string[]) =>
  `---\ntitle: ${title}\n---\n\nIntro.\n\n${sections.join('\n')}`

describe('what is no dependency conflict', () => {
  it('names no link nor reference to an entry the site never published or never had', async () => {
    const { world, guide, id, ours, theirs, note } = await referencing('dependency-never')
    const draft = await world.page('borrador', undefined, 'notes')
    await ours(
      guide(
        `related: tarifas\nowner: ${draft.id}\n`,
        'Ver [borrador](/notas/borrador/), [nada](/notas/inexistente/) y [fuera](https://example.com/).',
      ),
    )
    await theirs(guide(`related: tarifas\nowner: ${note.id}\nlabels:\n  - suya\n`, 'Primero.'))

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.outcome).toBe('rebased')
  })
})

describe('a reference a contract declares', () => {
  it('names each reference once, whether a field or a contract declares it, in the locale the contract names', async () => {
    const { world, note } = await referencing('dependency-contract')
    const created = await world.writer.createDraft({
      collection: 'manuals',
      locale: 'es',
      slug: 'uso',
      markdown:
        '---\ntitle: Uso\nrelated: tarifas\nauthor: tarifas\ntranslator: tarifas\n---\n\nPrimero.\n',
    })
    const manual = created.entry
    if (manual === undefined) throw new Error(JSON.stringify(created))
    await acknowledged(world, manual.id, manual.version)
    const id = (await world.writer.createChangeset({ title: 'Manuals' })).changeset.id
    const read = async (changeset?: string) =>
      (
        await world.writer.getEntry({
          collection: 'manuals',
          locale: 'es',
          slug: 'uso',
          ...(changeset === undefined ? {} : { changeset }),
        })
      ).entry
    await world.writer.updateDraft({
      id: manual.id,
      version: (await read(id))?.version ?? 0,
      markdown:
        '---\ntitle: Uso\nrelated: tarifas\nauthor: tarifas\ntranslator: tarifas\n---\n\nNuestro.\n',
      changeset: id,
    })
    const saved = await world.writer.updateDraft({
      id: manual.id,
      version: (await read())?.version ?? 0,
      markdown:
        '---\ntitle: Uso del sitio\nrelated: tarifas\nauthor: tarifas\ntranslator: tarifas\n---\n\nPrimero.\n',
    })
    await acknowledged(world, manual.id, saved.entry?.version ?? 0)
    const current = await world.writer.getEntry({
      collection: 'notes',
      locale: 'es',
      slug: 'tarifas',
    })
    await world.writer.moveEntry({
      id: note.id,
      version: current.entry?.version ?? 0,
      slug: 'precios',
    })

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.conflicts?.[0]?.conflicts).toEqual([
      {
        kind: 'dependency',
        id: 'field:related:tarifas',
        reason: 'moved',
        target: { collection: 'notes', locale: 'es', slug: 'tarifas' },
        section: null,
        field: 'related',
        path: 'precios',
      },
      {
        kind: 'dependency',
        id: 'field:author:tarifas',
        reason: 'moved',
        target: { collection: 'notes', locale: 'es', slug: 'tarifas' },
        section: null,
        field: 'author',
        path: 'precios',
      },
    ])
  })
})

describe('the store of a rebase', () => {
  async function item(label: string) {
    const world = await newHelp(label)
    const pagos = await world.page('pagos')
    await world.publishAll('pagos')
    const id = (await world.writer.createChangeset({ title: 'Store' })).changeset.id
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: '---\ntitle: Nuestro\n---\n\nTexto.\n',
      changeset: id,
    })
    const site = world.tenant.key
    const production = await world.plain.findEntryById(site, pagos.id, 'head')
    const actor = {
      kind: 'token' as const,
      userId: world.tenant.userId,
      tokenId: world.tenant.tokenId,
      meta: null,
    }
    const rebase = async (
      overrides: Parameters<typeof newRevision>[1],
      basePlace = production?.entry.slugPath ?? '',
    ) =>
      world.plain.rebaseIn(site, id, {
        generation: (await world.seen(id)).generation,
        items: [
          {
            entryId: pagos.id,
            base: production?.entry.publishedRevision ?? null,
            basePlace,
            dropMove: false,
            revision: newRevision(actor, overrides),
            translationGroup: null,
          },
        ],
      })
    return { world, pagos, id, rebase }
  }

  it('refuses a merged revision over the size of a row, and writes nothing', async () => {
    const { world, pagos, id, rebase } = await item('store-too-large')
    const before = await world.seen(id)

    const answer = await rebase({ markdown: 'a'.repeat(1_950_000) })

    expect(answer).toMatchObject({ outcome: 'too_large', entryId: pagos.id, limit: 1_900_000 })
    expect(await world.seen(id)).toEqual(before)
  })

  it('answers conflict once the site moved the entry from the place the rebase read, and writes nothing', async () => {
    const { world, id, rebase } = await item('store-moved')
    const before = await world.seen(id)

    const answer = await rebase({}, 'elsewhere')

    expect(answer).toEqual({ outcome: 'conflict' })
    expect(await world.seen(id)).toEqual(before)
  })

  it('throws what is no guard of the batch, and writes nothing', async () => {
    const { world, id, rebase } = await item('store-throws')
    const before = await world.seen(id)
    const [section] = sectionsOfCount(1)
    if (section === undefined) throw new Error('no section')

    const answer = rebase({ sections: [section, { ...section, mdStart: 5 }] })

    await expect(answer).rejects.toThrow()
    expect(await world.seen(id)).toEqual(before)
  })
})

describe('the verdict of a resolved entry', () => {
  it('reads the references of the site the ChangeSet makes', async () => {
    const { world } = await referencing('verdict-reference')
    const created = await world.writer.createDraft({
      collection: 'manuals',
      locale: 'es',
      slug: 'uso',
      markdown: '---\ntitle: Uso\n---\n\nPrimero.\n',
    })
    const manual = created.entry
    if (manual === undefined) throw new Error(JSON.stringify(created))
    await world.writer.publish({ id: manual.id, version: manual.version })
    const id = (await world.writer.createChangeset({ title: 'Verdict' })).changeset.id
    await world.writer.createDraft({
      collection: 'notes',
      locale: 'es',
      slug: 'nacida',
      markdown: '---\ntitle: Nacida\n---\n\nNueva.\n',
      changeset: id,
    })
    const read = async (changeset?: string) =>
      (
        await world.writer.getEntry({
          collection: 'manuals',
          locale: 'es',
          slug: 'uso',
          ...(changeset === undefined ? {} : { changeset }),
        })
      ).entry
    await world.writer.updateDraft({
      id: manual.id,
      version: (await read(id))?.version ?? 0,
      markdown: '---\ntitle: Nuestro\nauthor: nacida\n---\n\nPrimero.\n',
      changeset: id,
    })
    const saved = await world.writer.updateDraft({
      id: manual.id,
      version: (await read())?.version ?? 0,
      markdown: '---\ntitle: Suyo\n---\n\nPrimero.\n',
    })
    await world.writer.publish({ id: manual.id, version: saved.entry?.version ?? 0 })

    const answer = await world.writer.resolveItem({
      id,
      item: manual.id,
      generation: (await world.seen(id)).generation,
      resolutions: [{ kind: 'field', field: 'title', take: 'ours' }],
    })

    expect([answer.outcome, answer.verdict?.errors, answer.verdict?.warnings]).toEqual([
      'resolved',
      [],
      [],
    ])
  })
})

describe('a link into a nested collection', () => {
  it('names a link to an entry the site moved under another parent, once however often it appears', async () => {
    const world = await newHelp('dependency-nested')
    const pagos = await world.page('pagos')
    await world.page('facturacion')
    await world.page('envios')
    await world.page('reembolsos', 'facturacion')
    await world.publishAll('pagos', 'facturacion', 'envios', 'reembolsos')
    const id = (await world.writer.createChangeset({ title: 'Nested' })).changeset.id
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    const link = '[reembolsos](/ayuda/facturacion/reembolsos/)'
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: `---\ntitle: Página pagos\n---\n\nTexto de pagos.\n\n## Uno\n\nVer ${link}.\n\n## Dos\n\nOtra vez ${link}.\n`,
      changeset: id,
    })
    const reembolsos = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'reembolsos',
    })
    await world.writer.moveEntry({
      id: reembolsos.entry?.id ?? '',
      version: reembolsos.entry?.version ?? 0,
      parent: 'envios',
    })
    const live = await world.current('pagos')
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: '---\ntitle: Pagos del sitio\n---\n\nTexto de pagos.\n',
    })
    await world.publishAll('pagos')
    const mine = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    const section = mine.entry?.sections?.find((one) => one.heading === 'Uno')?.id

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.conflicts?.[0]?.conflicts).toEqual([
      {
        kind: 'dependency',
        id: 'link:/ayuda/facturacion/reembolsos/',
        reason: 'moved',
        target: { collection: 'help', locale: 'es', slug: 'reembolsos' },
        section,
        field: null,
        path: 'envios/reembolsos',
      },
    ])
  })
})

describe('a rebase that races another write', () => {
  async function racing(label: string) {
    let before: (() => Promise<void>) | null = null
    const world = await newHelp(label, (store): ContentStore => ({
      ...store,
      rebaseIn: async (...args) => {
        const run = before
        before = null
        if (run !== null) await run()
        return store.rebaseIn(...args)
      },
    }))
    const pagos = await world.page('pagos')
    await world.page('envios')
    await world.publishAll('pagos', 'envios')
    const id = (await world.writer.createChangeset({ title: 'Race' })).changeset.id
    const inIt = async () =>
      (
        await world.writer.getEntry({
          collection: 'help',
          locale: 'es',
          slug: 'pagos',
          changeset: id,
        })
      ).entry
    await world.writer.updateDraft({
      id: pagos.id,
      version: (await inIt())?.version ?? 0,
      markdown: '---\ntitle: Nuestro\n---\n\nTexto de pagos.\n',
      changeset: id,
    })
    const publish = async (title: string) => {
      const live = await world.current('pagos')
      await world.writer.updateDraft({
        id: live.id,
        version: live.version,
        markdown: `---\ntitle: Página pagos\n---\n\nTexto de pagos, ${title}.\n`,
      })
      await world.publishAll('pagos')
    }
    await publish('primero')
    const arm = (run: () => Promise<void>) => {
      before = run
    }
    return { world, pagos, id, inIt, publish, arm }
  }

  it('answers conflict and writes nothing when the site publishes the entry again meanwhile', async () => {
    const { world, id, inIt, publish, arm } = await racing('race-published')
    const mine = await inIt()
    arm(() => publish('segundo'))

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.outcome).toBe('conflict')
    expect((await inIt())?.markdown).toBe(mine?.markdown)
  })

  it('answers conflict when the ChangeSet changes meanwhile, and not_open once it is abandoned', async () => {
    const { world, pagos, id, arm } = await racing('race-changeset')
    const envios = await world.current('envios')
    arm(async () => {
      await world.writer.unpublish({ id: envios.id, changeset: id })
    })
    const generation = (await world.seen(id)).generation
    const changed = await world.writer.resolveItem({ id, item: pagos.id, generation })
    arm(async () => {
      await world.writer.abandonChangeset({ id })
    })
    const abandoned = await world.writer.rebaseChangeset({ id })

    expect([changed.outcome, abandoned.outcome]).toEqual(['conflict', 'not_open'])
  })
})

describe('rebase_changeset of other items', () => {
  it('writes the translation group the merged entry names', async () => {
    const { world, note, guide, id, ours, theirs } = await referencing('merge-group')
    const common = `related: tarifas\nowner: ${note.id}\n`
    await ours(guide(`${common}group: guias-pagos\n`, 'Primero.'))
    await theirs(guide(`${common}labels:\n  - suya\n`, 'Primero.'))

    await world.writer.rebaseChangeset({ id })
    const asked = await world.writer.requestReview({ changeset: id })
    const seen = await world.seen(id)
    await world.approver.approveReview({ id: asked.changesetReview?.id ?? '', seen })
    const activated = await world.approver.activateChangeset({ id, generation: seen.generation })
    const live = await world.writer.getEntry({ collection: 'guides', locale: 'es', slug: 'pagos' })

    expect([activated.outcome, live.entry?.translationGroup]).toEqual(['activated', 'guias-pagos'])
  })

  it('merges a field by the rule its collection declares', async () => {
    const { world, note, guide, guideId, id, ours, theirs } = await referencing('merge-rule')
    const common = `related: tarifas\nowner: ${note.id}\n`
    await ours(guide(`${common}labels:\n  - nuestra\n`, 'Primero.'))
    await theirs(guide(`${common}labels:\n  - suya\n`, 'Primero.'))

    const answer = await world.writer.rebaseChangeset({ id })
    const merged = await world.writer.getEntry({
      collection: 'guides',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })

    expect(answer).toMatchObject({ outcome: 'rebased', rebased: [guideId] })
    expect(merged.entry?.frontmatter['labels']).toEqual(['suya', 'nuestra'])
  })

  it('names no link to an entry the ChangeSet moves back to where the link points', async () => {
    const world = await newHelp('link-back')
    const pagos = await world.page('pagos')
    await world.page('envios')
    await world.publishAll('pagos', 'envios')
    const id = (await world.writer.createChangeset({ title: 'Back' })).changeset.id
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown:
        '---\ntitle: Página pagos\n---\n\nTexto de pagos.\n\n## Uno\n\nVer [envíos](/ayuda/envios/).\n',
      changeset: id,
    })
    const envios = await world.current('envios')
    await world.writer.moveEntry({ id: envios.id, version: envios.version, slug: 'entregas' })
    const moved = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'entregas',
      changeset: id,
    })
    await world.writer.moveEntry({
      id: envios.id,
      version: moved.entry?.version ?? 0,
      slug: 'envios',
      changeset: id,
    })
    const live = await world.current('pagos')
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: '---\ntitle: Pagos del sitio\n---\n\nTexto de pagos.\n',
    })
    await world.publishAll('pagos')

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
  })

  it('moves only the base of an item that changes no revision, and it is no longer stale', async () => {
    const world = await newHelp('rebase-moved')
    const pagos = await world.page('pagos')
    await world.publishAll('pagos')
    const id = (await world.writer.createChangeset({ title: 'Move' })).changeset.id
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.moveEntry({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      slug: 'cobros',
      changeset: id,
    })
    const live = await world.current('pagos')
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: '---\ntitle: Pagos\n---\n\nTexto del sitio.\n',
    })
    await world.publishAll('pagos')
    const before = await world.writer.getChangeset({ id })

    const answer = await world.writer.rebaseChangeset({ id })
    const after = await world.writer.getChangeset({ id })
    const moved = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'cobros',
      changeset: id,
    })

    expect([before.items?.[0]?.stale, after.items?.[0]?.stale]).toEqual([true, false])
    expect(after.items?.[0]?.changes).toEqual(['moved'])
    expect(answer).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect(moved.entry?.markdown).toBe('---\ntitle: Pagos\n---\n\nTexto del sitio.\n')
  })

  it('merges over an empty base an entry that was a draft when the ChangeSet took it', async () => {
    const world = await newHelp('rebase-draft')
    const nuevo = await world.page('nuevo')
    const id = (await world.writer.createChangeset({ title: 'Draft' })).changeset.id
    await world.writer.updateDraft({
      id: nuevo.id,
      version: nuevo.version,
      markdown: file('Nuestro', '## Uno\n\nUno.\n'),
      changeset: id,
    })
    const live = await world.current('nuevo')
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: file('Suyo', '## Uno\n\nUno.\n'),
    })
    await world.publishAll('nuevo')

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.conflicts?.[0]?.conflicts).toEqual([
      { kind: 'field', field: 'title', ours: 'Nuestro', theirs: 'Suyo' },
    ])
  })

  it('leaves alone an entry the ChangeSet creates and one the site took off since', async () => {
    const world = await newHelp('rebase-left')
    const pagos = await world.page('pagos')
    await world.publishAll('pagos')
    const id = (await world.writer.createChangeset({ title: 'Left' })).changeset.id
    await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'nacido',
      markdown: file('Nacido', '## Uno\n\nUno.\n'),
      changeset: id,
    })
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: file('Nuestro', '## Uno\n\nUno.\n'),
      changeset: id,
    })
    await world.writer.unpublish({ id: pagos.id })

    const shown = await world.writer.getChangeset({ id })
    const answer = await world.writer.rebaseChangeset({ id })

    expect(shown.items?.map((item) => item.stale)).toEqual([false, false])
    expect(answer.outcome).toBe('unchanged')
  })

  it('answers not_open for a ChangeSet that was abandoned', async () => {
    const world = await newHelp('rebase-abandoned')
    const pagos = await world.page('pagos')
    const id = (await world.writer.createChangeset({ title: 'Gone' })).changeset.id
    await world.writer.abandonChangeset({ id })

    const rebased = await world.writer.rebaseChangeset({ id })
    const resolved = await world.writer.resolveItem({ id, item: pagos.id, generation: 0 })

    expect([rebased.outcome, resolved.outcome]).toEqual(['not_open', 'not_open'])
  })

  it('answers not_found for an entry the ChangeSet does not hold', async () => {
    const world = await newHelp('resolve-missing')
    const pagos = await world.page('pagos')
    const id = (await world.writer.createChangeset({ title: 'Empty' })).changeset.id

    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: (await world.seen(id)).generation,
    })

    expect(answer.outcome).toBe('not_found')
  })
})

describe('the sections of a rebased entry', () => {
  async function split(label: string) {
    const world = await newHelp(label)
    const pagos = await world.page('pagos')
    await world.writer.updateDraft({
      id: pagos.id,
      version: pagos.version,
      markdown: file('Pagos', '## Uno\n\nUno.\n', '## Dos\n\nDos.\n'),
    })
    await world.publishAll('pagos')
    const id = (await world.writer.createChangeset({ title: 'Sections' })).changeset.id
    const read = async (changeset?: string) => {
      const found = await world.writer.getEntry({
        collection: 'help',
        locale: 'es',
        slug: 'pagos',
        ...(changeset === undefined ? {} : { changeset }),
      })
      if (found.entry === undefined) throw new Error('pagos is gone')
      return found.entry
    }
    const inIt = await read(id)
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.version,
      markdown: file('Nuestro', '## Uno\n\nUno nuestro.\n', '## Dos\n\nDos.\n'),
      changeset: id,
    })
    return { world, pagos, id, read }
  }

  it('keeps the id of a section the site added since', async () => {
    const { world, id, read } = await split('sections-theirs')
    const live = await read()
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: file('Pagos', '## Uno\n\nUno.\n', '## Dos\n\nDos.\n', '## Tres\n\nTres.\n'),
    })
    await world.publishAll('pagos')
    const site = (await read()).sections?.map((section) => section.id)

    await world.writer.rebaseChangeset({ id })

    expect((await read(id)).sections?.map((section) => section.id)).toEqual(site)
  })

  it('gives a section of its own to a heading a resolution adds', async () => {
    const { world, pagos, id, read } = await split('sections-added')
    const live = await read()
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: file('Pagos', '## Uno\n\nUno suyo.\n', '## Dos\n\nDos.\n'),
    })
    await world.publishAll('pagos')
    const uno = (await read(id)).sections?.find((section) => section.heading === 'Uno')?.id ?? ''

    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: (await world.seen(id)).generation,
      resolutions: [
        { kind: 'field', field: 'title', take: 'ours' },
        { kind: 'section', id: uno, markdown: '## Uno\n\nUno.\n\n## Medio\n\nMedio.\n' },
      ],
    })
    const sections = (await read(id)).sections ?? []

    expect(answer.outcome).toBe('resolved')
    expect(sections.map((section) => section.heading)).toEqual([null, 'Uno', 'Medio', 'Dos'])
    expect(new Set(sections.map((section) => section.id).filter((one) => one !== '')).size).toBe(4)
  })
})

describe('resolve_item of an order', () => {
  it('takes the order of one side when both reordered the sections', async () => {
    const world = await newHelp('resolve-order')
    const pagos = await world.page('pagos')
    const one = '## Uno\n\nUno.\n'
    const two = '## Dos\n\nDos.\n'
    const three = '## Tres\n\nTres.\n'
    await world.writer.updateDraft({
      id: pagos.id,
      version: pagos.version,
      markdown: file('Pagos', one, two, three),
    })
    await world.publishAll('pagos')
    const id = (await world.writer.createChangeset({ title: 'Order' })).changeset.id
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: file('Pagos', two, one, three),
      changeset: id,
    })
    const live = await world.current('pagos')
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: file('Pagos', one, three, two),
    })
    await world.publishAll('pagos')
    const generation = (await world.seen(id)).generation

    const conflicts = await world.writer.rebaseChangeset({ id })
    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation,
      resolutions: [{ kind: 'order', take: 'theirs' }],
    })

    expect(conflicts.conflicts?.[0]?.conflicts.map((conflict) => conflict.kind)).toEqual(['order'])
    expect(answer).toMatchObject({ outcome: 'resolved', markdown: file('Pagos', one, three, two) })
  })

  it('refuses a resolution whose entry is no file Hollware stores, and writes nothing', async () => {
    const { world } = await referencing('resolve-unstorable')
    const short = await world.page('corta', undefined, 'brief')
    await world.writer.publish({ id: short.id, version: short.version })
    const id = (await world.writer.createChangeset({ title: 'Brief' })).changeset.id
    const read = async (changeset?: string) =>
      (
        await world.writer.getEntry({
          collection: 'brief',
          locale: 'es',
          slug: 'corta',
          ...(changeset === undefined ? {} : { changeset }),
        })
      ).entry
    const mine = await read(id)
    await world.writer.updateDraft({
      id: short.id,
      version: mine?.version ?? 0,
      markdown: '---\ntitle: Nuestro\n---\n\nTexto.\n',
      changeset: id,
    })
    const live = await read()
    const saved = await world.writer.updateDraft({
      id: short.id,
      version: live?.version ?? 0,
      markdown: '---\ntitle: Suyo\n---\n\nTexto.\n',
    })
    await world.writer.publish({ id: short.id, version: saved.entry?.version ?? 0 })
    const generation = (await world.seen(id)).generation

    const answer = world.writer.resolveItem({
      id,
      item: short.id,
      generation,
      resolutions: [{ kind: 'field', field: 'title', value: 'Largo '.repeat(60) }],
    })

    await expect(answer).rejects.toMatchObject({ code: 'invalid_input' })
    expect((await world.seen(id)).generation).toBe(generation)
  })

  it('judges the resolved entry against the site the ChangeSet makes', async () => {
    const world = await newHelp('resolve-judged')
    const pagos = await world.page('pagos')
    await world.publishAll('pagos')
    const id = (await world.writer.createChangeset({ title: 'Judged' })).changeset.id
    await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'nacido',
      markdown: file('Nacido', '## Uno\n\nUno.\n'),
      changeset: id,
    })
    const inIt = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: pagos.id,
      version: inIt.entry?.version ?? 0,
      markdown: file('Nuestro', '## Uno\n\nVer [nacido](/ayuda/nacido/).\n'),
      changeset: id,
    })
    const live = await world.current('pagos')
    await world.writer.updateDraft({
      id: live.id,
      version: live.version,
      markdown: '---\ntitle: Suyo\n---\n\nTexto de pagos.\n',
    })
    await world.publishAll('pagos')

    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: (await world.seen(id)).generation,
      resolutions: [{ kind: 'field', field: 'title', take: 'ours' }],
    })

    expect([answer.outcome, answer.verdict?.errors]).toEqual(['resolved', []])
  })

  it('refuses a dependency taken from theirs, and a field without its name', async () => {
    const world = await newHelp('resolve-refused')
    const pagos = await world.page('pagos')
    const id = (await world.writer.createChangeset({ title: 'Refused' })).changeset.id

    const dependency = world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: 0,
      resolutions: [{ kind: 'dependency', id: 'link:/x/', take: 'theirs' }],
    })
    const field = world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: 0,
      resolutions: [{ kind: 'field', take: 'ours' }],
    })

    await expect(dependency).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(field).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
