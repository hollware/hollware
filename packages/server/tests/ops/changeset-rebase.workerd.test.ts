import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { routed } from '../support/store.ts'
import { newHelp } from './help.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

const UNO = '## Uno\n\nTexto uno.\n'
const DOS = '## Dos\n\nTexto dos.\n'

const file = (title: string, ...sections: string[]) =>
  `---\ntitle: ${title}\n---\n\nIntro.\n\n${sections.join('\n')}`

async function campaign(label: string) {
  const world = await newHelp(label)
  const pagos = await world.page('pagos')
  await world.page('envios')
  await world.writer.updateDraft({
    id: pagos.id,
    version: pagos.version,
    markdown: file('Pagos', UNO, DOS),
  })
  await world.publishAll('pagos', 'envios')
  const id = (await world.writer.createChangeset({ title: 'Payments' })).changeset.id
  const inIt = async () => {
    const read = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'pagos',
      changeset: id,
    })
    if (read.entry === undefined) throw new Error('pagos is gone')
    return read.entry
  }
  const ours = async (markdown: string) => {
    const entry = await inIt()
    const saved = await world.writer.updateDraft({
      id: entry.id,
      version: entry.version,
      markdown,
      changeset: id,
    })
    if (saved.outcome !== 'saved') throw new Error(`not saved: ${JSON.stringify(saved)}`)
  }
  const theirs = async (markdown: string) => {
    const entry = await world.current('pagos')
    await world.writer.updateDraft({ id: entry.id, version: entry.version, markdown })
    await world.publishAll('pagos')
  }
  const approve = async () => {
    const asked = await world.writer.requestReview({ changeset: id })
    const review = asked.changesetReview?.id ?? ''
    return world.approver.approveReview({ id: review, seen: await world.seen(id) })
  }
  const read = (conflicts = false) => world.writer.getChangeset({ id, conflicts })
  const live = async () =>
    (await world.writer.getEntry({ collection: 'help', locale: 'es', slug: 'pagos' })).entry
  return { world, pagos, id, inIt, ours, theirs, approve, read, live }
}

describe('rebase_changeset', () => {
  it('merges what the site published since into the ChangeSet, keeps the ids of the sections, and voids the approval', async () => {
    const { world, pagos, id, inIt, ours, theirs, approve, read, live } =
      await campaign('rebase-clean')
    const published = await live()
    await ours(file('Pagos', '## Uno\n\nTexto uno, en el ChangeSet.\n', DOS))
    await approve()
    await theirs(file('Pagos', UNO, '## Dos\n\nTexto dos, en el sitio.\n'))
    const before = await read()
    const ourVersion = (await inIt()).version
    const history = await world.writer.listRevisions({ id: pagos.id })
    const voided = await world.approver.activateChangeset({
      id,
      generation: before.changeset?.generation ?? 0,
    })

    const rebased = await world.writer.rebaseChangeset({ id })
    const after = await read()
    const merged = await inIt()
    const again = await world.writer.rebaseChangeset({ id })

    expect([before.items?.[0]?.stale, before.approval?.reason]).toEqual([true, 'production_moved'])
    expect(voided.outcome).toBe('void')
    expect(rebased).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect(rebased.changeset?.generation).toBe((before.changeset?.generation ?? 0) + 1)
    expect(merged.markdown).toBe(
      file(
        'Pagos',
        '## Uno\n\nTexto uno, en el ChangeSet.\n',
        '## Dos\n\nTexto dos, en el sitio.\n',
      ),
    )
    expect(merged.sections?.map((section) => section.id)).toEqual(
      published?.sections?.map((section) => section.id),
    )
    expect([after.items?.[0]?.stale, after.approval?.status, after.approval?.reason]).toEqual([
      false,
      'void',
      'changed',
    ])
    expect(again.outcome).toBe('unchanged')
    expect(merged.version).toBe(ourVersion + 1)
    expect(await world.writer.listRevisions({ id: pagos.id })).toEqual(history)
  })

  it('goes live as approved again, with both changes', async () => {
    const { world, id, ours, theirs, approve, live } = await campaign('rebase-live')
    await ours(file('Pagos', '## Uno\n\nUno nuevo.\n', DOS))
    await theirs(file('Pagos', UNO, '## Dos\n\nDos nuevo.\n'))
    await world.writer.rebaseChangeset({ id })
    await approve()
    const shown = await world.seen(id)

    const activated = await world.approver.activateChangeset({ id, generation: shown.generation })

    expect(activated.outcome).toBe('activated')
    expect((await live())?.markdown).toBe(
      file('Pagos', '## Uno\n\nUno nuevo.\n', '## Dos\n\nDos nuevo.\n'),
    )
  })

  it('answers unchanged when nothing the ChangeSet changes was published since', async () => {
    const { world, id, ours } = await campaign('rebase-unchanged')
    await ours(file('Pagos', '## Uno\n\nOtro.\n', DOS))
    const before = await world.seen(id)

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.outcome).toBe('unchanged')
    expect((await world.seen(id)).generation).toBe(before.generation)
  })

  it('writes nothing and names each conflict by entry and unit, as get_changeset does', async () => {
    const { world, pagos, id, inIt, ours, theirs, read } = await campaign('rebase-conflicts')
    await ours(file('Nuestro', '## Uno\n\nNuestro uno.\n', DOS))
    const envios = await world.writer.getEntry({
      collection: 'help',
      locale: 'es',
      slug: 'envios',
      changeset: id,
    })
    await world.writer.updateDraft({
      id: envios.entry?.id ?? '',
      version: envios.entry?.version ?? 0,
      markdown: file('Envíos', '## Uno\n\nEnvíos nuestros.\n'),
      changeset: id,
    })
    const mine = await inIt()
    await theirs(file('Suyo', '## Uno\n\nSu uno.\n', DOS))
    const before = await world.seen(id)

    const answer = await world.writer.rebaseChangeset({ id })
    const shown = await read(true)
    const plain = await read()
    const one = await world.writer.getChangeset({ id, item: pagos.id, conflicts: true })

    const section = mine.sections?.find((one) => one.heading === 'Uno')?.id
    const conflicts = [
      { kind: 'field', field: 'title', base: 'Pagos', ours: 'Nuestro', theirs: 'Suyo' },
      {
        kind: 'section',
        id: section,
        base: '## Uno\n\nTexto uno.\n\n',
        ours: '## Uno\n\nNuestro uno.\n\n',
        theirs: '## Uno\n\nSu uno.\n\n',
      },
    ]
    expect(answer.outcome).toBe('conflicts')
    expect(answer.conflicts).toEqual([{ entry: pagos.id, conflicts }])
    expect((await world.seen(id)).generation).toBe(before.generation)
    expect((await inIt()).markdown).toBe(mine.markdown)
    const byEntry = new Map(shown.items?.map((item) => [item.entry.id, item]))
    expect(byEntry.get(pagos.id)?.conflicts).toEqual(conflicts)
    expect(byEntry.get(envios.entry?.id ?? '')).not.toHaveProperty('conflicts')
    expect(plain.items?.some((item) => 'conflicts' in item)).toBe(false)
    expect(one.items?.[0]?.conflicts).toEqual(conflicts)
  })
})

describe('resolve_item', () => {
  async function conflicted(label: string) {
    const setup = await campaign(label)
    await setup.ours(file('Nuestro', '## Uno\n\nNuestro uno.\n', DOS))
    await setup.theirs(file('Suyo', '## Uno\n\nSu uno.\n', '## Dos\n\nSu dos.\n'))
    return setup
  }

  it('writes nothing and names the units left while any is unsettled', async () => {
    const { world, pagos, id, inIt } = await conflicted('resolve-left')
    const before = await world.seen(id)
    const mine = await inIt()

    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: before.generation,
      resolutions: [{ kind: 'field', field: 'title', take: 'theirs' }],
    })

    expect(answer.outcome).toBe('unresolved')
    expect(answer.conflicts?.map((conflict) => conflict.kind)).toEqual(['section'])
    expect((await world.seen(id)).generation).toBe(before.generation)
    expect((await inIt()).markdown).toBe(mine.markdown)
  })

  it('writes the entry settled unit by unit, brings it up to date, and the ChangeSet takes a new generation', async () => {
    const { world, pagos, id, inIt, read } = await conflicted('resolve-written')
    const before = await world.seen(id)
    const mine = await inIt()
    const section = mine.sections?.find((one) => one.heading === 'Uno')?.id ?? ''

    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: before.generation,
      resolutions: [
        { kind: 'field', field: 'title', value: 'Los dos' },
        { kind: 'section', id: section, markdown: '## Uno\n\nUno de los dos.\n' },
      ],
    })
    const after = await read()
    const again = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: after.changeset?.generation ?? 0,
    })

    const written = file('Los dos', '## Uno\n\nUno de los dos.\n', '## Dos\n\nSu dos.\n')
    expect(answer).toMatchObject({
      outcome: 'resolved',
      markdown: written,
      entry: { id: pagos.id, slug: 'pagos' },
    })
    expect(answer.changeset?.generation).toBe(before.generation + 1)
    expect((await inIt()).markdown).toBe(written)
    expect([after.items?.[0]?.stale, again.outcome]).toEqual([false, 'unchanged'])
  })

  it('answers conflict at a generation that is no longer the ChangeSet’s', async () => {
    const { world, pagos, id } = await conflicted('resolve-generation')
    const before = await world.seen(id)

    const answer = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: before.generation - 1,
      resolutions: [
        { kind: 'field', field: 'title', take: 'ours' },
        { kind: 'section', id: 'any', take: 'ours' },
      ],
    })

    expect(answer.outcome).toBe('conflict')
    expect((await world.seen(id)).generation).toBe(before.generation)
  })
})

describe('the dependency conflict', () => {
  const linked = (to: string) =>
    file('Pagos', `## Uno\n\nVer [el sitio](https://example.com/) y [envíos](${to}).\n`, DOS)

  it('names a link of the merged entry to an entry the site moved since, and keeps it when told', async () => {
    const { world, pagos, id, inIt, ours, theirs } = await campaign('dependency-moved')
    await ours(linked('/ayuda/envios/'))
    const envios = await world.current('envios')
    await world.writer.moveEntry({ id: envios.id, version: envios.version, slug: 'entregas' })
    await theirs(file('Pagos', UNO, '## Dos\n\nOtro dos.\n'))
    const section = (await inIt()).sections?.find((one) => one.heading === 'Uno')?.id

    const answer = await world.writer.rebaseChangeset({ id })
    const kept = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: (await world.seen(id)).generation,
      resolutions: [{ kind: 'dependency', id: 'link:/ayuda/envios/', take: 'ours' }],
    })

    expect(answer.conflicts).toEqual([
      {
        entry: pagos.id,
        conflicts: [
          {
            kind: 'dependency',
            id: 'link:/ayuda/envios/',
            reason: 'moved',
            target: { collection: 'help', locale: 'es', slug: 'envios' },
            section,
            field: null,
            path: 'entregas',
          },
        ],
      },
    ])
    expect(kept.outcome).toBe('resolved')
  })

  it('names a link to an entry the site took off, and is settled by a section without it', async () => {
    const { world, pagos, id, inIt, ours, theirs } = await campaign('dependency-unpublished')
    await ours(linked('/ayuda/envios/'))
    const envios = await world.current('envios')
    await world.writer.unpublish({ id: envios.id })
    await theirs(file('Pagos', UNO, '## Dos\n\nOtro dos.\n'))
    const section = (await inIt()).sections?.find((one) => one.heading === 'Uno')?.id ?? ''

    const answer = await world.writer.rebaseChangeset({ id })
    const rewritten = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: (await world.seen(id)).generation,
      resolutions: [{ kind: 'section', id: section, markdown: '## Uno\n\nSin enlace.\n' }],
    })

    expect(answer.conflicts?.[0]?.conflicts).toMatchObject([
      { kind: 'dependency', reason: 'unpublished', section, path: null },
    ])
    expect(rewritten).toMatchObject({
      outcome: 'resolved',
      markdown: file('Pagos', '## Uno\n\nSin enlace.\n', '## Dos\n\nOtro dos.\n'),
    })
  })

  it('names no link to an entry that never moved', async () => {
    const { world, id, ours, theirs } = await campaign('dependency-none')
    await ours(linked('/ayuda/envios/'))
    await theirs(file('Pagos', UNO, '## Dos\n\nOtro dos.\n'))

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.outcome).toBe('rebased')
  })
})

describe('the place conflict', () => {
  const at = (slug: string) => ({ slug, parent: null, position: null })

  async function moved(label: string, edit: boolean) {
    const setup = await campaign(label)
    const { world, pagos, id, inIt, ours } = setup
    if (edit) await ours(file('Pagos', '## Uno\n\nUno nuestro.\n', DOS))
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await inIt()).version,
      slug: 'cobros',
      changeset: id,
    })
    const there = async (slug: string) => {
      const live = await setup.live()
      await world.writer.moveEntry({ id: pagos.id, version: live?.version ?? 0, slug })
    }
    const item = async () => (await setup.read()).items?.[0]
    const live = async (slug: string) =>
      (await world.writer.getEntry({ collection: 'help', locale: 'es', slug })).entry
    return { ...setup, there, item, live }
  }

  it('names the place both moved apart, writes nothing, and takes the site’s when told theirs', async () => {
    const { world, pagos, id, there, item, read } = await moved('place-theirs', true)
    await there('pagar')
    const before = await world.seen(id)
    const stale = await item()

    const answer = await world.writer.rebaseChangeset({ id })
    const unchanged = await world.seen(id)
    const resolved = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: unchanged.generation,
      resolutions: [{ kind: 'place', take: 'theirs' }],
    })
    const after = await item()

    expect(stale?.stale).toBe(true)
    expect(answer.conflicts).toEqual([
      {
        entry: pagos.id,
        conflicts: [{ kind: 'place', base: at('pagos'), ours: at('cobros'), theirs: at('pagar') }],
      },
    ])
    expect(unchanged.generation).toBe(before.generation)
    expect(resolved.outcome).toBe('resolved')
    expect([after?.stale, after?.changes, after?.entry.slug, after?.movedFrom]).toEqual([
      false,
      ['edited'],
      'pagar',
      null,
    ])
    expect((await read()).items?.[0]?.entry.version).toBe((stale?.entry.version ?? 0) + 1)
  })

  it('keeps the ChangeSet’s place when told ours, and puts it there once it goes live', async () => {
    const { world, pagos, id, there, item, approve, live } = await moved('place-ours', false)
    await there('pagar')

    const answer = await world.writer.rebaseChangeset({ id })
    const resolved = await world.writer.resolveItem({
      id,
      item: pagos.id,
      generation: (await world.seen(id)).generation,
      resolutions: [{ kind: 'place', take: 'ours' }],
    })
    const after = await item()
    await approve()
    const activated = await world.approver.activateChangeset({
      id,
      generation: (await world.seen(id)).generation,
    })

    expect(answer.conflicts?.[0]?.conflicts).toEqual([
      { kind: 'place', base: at('pagos'), ours: at('cobros'), theirs: at('pagar') },
    ])
    expect(resolved.outcome).toBe('resolved')
    expect([after?.stale, after?.changes, after?.entry.slug, after?.movedFrom]).toEqual([
      false,
      ['moved'],
      'cobros',
      'pagar',
    ])
    expect(activated.outcome).toBe('activated')
    expect((await live('cobros'))?.id).toBe(pagos.id)
  })

  it('takes the site’s move of an entry the ChangeSet only edits, and goes live there', async () => {
    const { world, pagos, id, ours, read, approve } = await campaign('place-site-moved')
    await ours(file('Pagos', '## Uno\n\nUno nuestro.\n', DOS))
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await world.current('pagos')).version,
      slug: 'pagar',
    })
    const item = async () => (await read()).items?.[0]
    const live = async (slug: string) =>
      (await world.writer.getEntry({ collection: 'help', locale: 'es', slug })).entry
    const stale = await item()

    const rebased = await world.writer.rebaseChangeset({ id })
    const after = await item()
    await approve()
    const activated = await world.approver.activateChangeset({
      id,
      generation: (await world.seen(id)).generation,
    })

    expect(stale?.stale).toBe(true)
    expect(rebased).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect([after?.stale, after?.changes, after?.entry.slug]).toEqual([false, ['edited'], 'pagar'])
    expect(activated.outcome).toBe('activated')
    expect((await live('pagar'))?.markdown).toBe(file('Pagos', '## Uno\n\nUno nuestro.\n', DOS))
  })

  it('keeps the ChangeSet’s move over an edit of the site', async () => {
    const { world, pagos, id, theirs, item } = await moved('place-site-edited', true)
    await theirs(file('Pagos', UNO, '## Dos\n\nDos del sitio.\n'))

    const rebased = await world.writer.rebaseChangeset({ id })
    const after = await item()

    expect(rebased).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect([after?.changes, after?.entry.slug, after?.movedFrom]).toEqual([
      ['edited', 'moved'],
      'cobros',
      'pagos',
    ])
  })

  it.each([
    ['an edited', true, ['edited']],
    ['a moved', false, []],
  ])('drops the move of %s entry the site moved to the same place', async (_, edit, changes) => {
    const { world, pagos, id, there, item } = await moved(`place-same-${String(edit)}`, edit)
    await there('cobros')
    const before = await item()

    const rebased = await world.writer.rebaseChangeset({ id })
    const after = await item()

    expect(rebased).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect([after?.stale, after?.changes, after?.entry.slug, after?.movedFrom]).toEqual([
      false,
      changes,
      'cobros',
      null,
    ])
    expect(after?.entry.version).toBe((before?.entry.version ?? 0) + 1)
  })
})

describe('the place of an entry the ChangeSet takes off the site', () => {
  it('follows the site’s move, and keeps the version of the item', async () => {
    const { world, pagos, id, inIt, read } = await campaign('place-unpublished')
    await world.writer.unpublish({ id: (await inIt()).id, changeset: id })
    const live = await world.current('pagos')
    await world.writer.moveEntry({ id: pagos.id, version: live.version, slug: 'pagar' })
    const before = (await read()).items?.[0]

    const rebased = await world.writer.rebaseChangeset({ id })
    const after = (await read()).items?.[0]

    expect(rebased).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect([before?.stale, after?.stale, after?.changes, after?.entry.slug]).toEqual([
      true,
      false,
      ['unpublished'],
      'pagar',
    ])
    expect(after?.entry.version).toBe(before?.entry.version)
  })
})

describe('the place under a parent', () => {
  async function underEnvios(label: string) {
    const setup = await campaign(label)
    const { world, pagos, id, inIt } = setup
    await world.writer.moveEntry({
      id: pagos.id,
      version: (await inIt()).version,
      parent: 'envios',
      changeset: id,
    })
    const item = async () => (await setup.read()).items?.[0]
    return { ...setup, item }
  }

  it('names the parent of each side, and the slug alone', async () => {
    const { world, pagos, id } = await underEnvios('place-parent')
    const live = await world.current('pagos')
    await world.writer.moveEntry({ id: pagos.id, version: live.version, slug: 'pagar' })

    const answer = await world.writer.rebaseChangeset({ id })

    expect(answer.conflicts?.[0]?.conflicts).toEqual([
      {
        kind: 'place',
        base: { slug: 'pagos', parent: null, position: null },
        ours: { slug: 'pagos', parent: 'envios', position: null },
        theirs: { slug: 'pagar', parent: null, position: null },
      },
    ])
  })

  it('keeps the ChangeSet’s move under another parent over an edit of the site', async () => {
    const { world, pagos, id, theirs, item } = await underEnvios('place-parent-kept')
    await theirs(file('Pagos', UNO, '## Dos\n\nDos del sitio.\n'))

    const rebased = await world.writer.rebaseChangeset({ id })
    const after = await item()

    expect(rebased).toMatchObject({ outcome: 'rebased', rebased: [pagos.id] })
    expect([after?.changes, after?.entry.slugPath, after?.movedFrom]).toEqual([
      ['moved'],
      'envios/pagos',
      'pagos',
    ])
  })

  it('leaves an item with no place of its base, as version 22 leaves those of closed ChangeSets, behind the site only by what it publishes', async () => {
    const { world, pagos, id, ours, read } = await campaign('place-unknown')
    await ours(file('Pagos', '## Uno\n\nUno nuestro.\n', DOS))
    const live = await world.current('pagos')
    await world.writer.moveEntry({ id: pagos.id, version: live.version, slug: 'pagar' })
    const stale = (await read()).items?.[0]?.stale
    await routed(env.DB, world.tenant.key)
      .prepare('UPDATE changeset_items SET base_slug_path = NULL WHERE site_id = ?1')
      .bind(world.tenant.key)
      .run()

    const after = (await read()).items?.[0]?.stale
    const rebased = await world.writer.rebaseChangeset({ id })

    expect([stale, after, rebased.outcome]).toEqual([true, false, 'unchanged'])
  })
})

describe('what changed since the approval', () => {
  it('marks each entry as approved, changed or added since, names those it no longer changes, and gives the Markdown approved', async () => {
    const { world, pagos, id, inIt, ours, theirs, approve, read } = await campaign('since')
    for (const slug of ['otra', 'cuarta', 'borrar']) await world.page(slug)
    await world.publishAll('otra', 'cuarta')
    const inCs = async (slug: string) => {
      const found = await world.writer.getEntry({
        collection: 'help',
        locale: 'es',
        slug,
        changeset: id,
      })
      if (found.entry === undefined) throw new Error(`${slug} is gone`)
      return found.entry
    }
    const write = async (slug: string, title: string) => {
      const entry = await inCs(slug)
      await world.writer.updateDraft({
        id: entry.id,
        version: entry.version,
        markdown: file(title, UNO),
        changeset: id,
      })
    }
    const move = async (slug: string) => {
      const entry = await inCs(slug)
      await world.writer.moveEntry({
        id: entry.id,
        version: entry.version,
        slug: `${slug}-movida`,
        changeset: id,
      })
    }
    await ours(file('Pagos', '## Uno\n\nUno nuestro.\n', DOS))
    const approvedMarkdown = (await inIt()).markdown
    await write('envios', 'Envíos')
    await write('otra', 'Otra')
    await write('borrar', 'Borrar')
    await move('cuarta')
    await approve()
    await theirs(file('Pagos', UNO, '## Dos\n\nDos del sitio.\n'))
    const moved = await read()
    await world.writer.rebaseChangeset({ id })
    await world.page('nueva')
    await write('nueva', 'Nueva')
    await move('otra')
    await world.writer.unpublish({ id: (await inCs('cuarta-movida')).id, changeset: id })
    const borrar = await world.current('borrar')
    await world.writer.deleteEntry({ id: borrar.id, version: borrar.version })

    const after = await read()
    const whole = await world.writer.getChangeset({ id, item: pagos.id })
    const same = await world.writer.getChangeset({ id, item: (await inCs('envios')).id })
    const kept = await world.writer.getChangeset({ id, item: (await inCs('cuarta-movida')).id })

    expect(moved.items?.some((item) => 'sinceApproval' in item)).toBe(false)
    expect(
      Object.fromEntries(after.items?.map((item) => [item.entry.slug, item.sinceApproval]) ?? []),
    ).toEqual({
      pagos: 'changed',
      envios: 'same',
      nueva: 'added',
      'otra-movida': 'changed',
      'cuarta-movida': 'changed',
    })
    expect(after.approval?.dropped).toEqual([borrar.id])
    expect(whole.items?.[0]?.approved).toBe(approvedMarkdown)
    expect(same.items?.[0]).not.toHaveProperty('approved')
    expect(kept.items?.[0]?.approved).toBeNull()
    expect(after.items?.some((item) => 'approved' in item)).toBe(false)
  })
})
