import { describe, expect, it } from 'vite-plus/test'

import {
  choicesFrom,
  orderText,
  picksOf,
  placeText,
  resolutionOf,
  sectionTitle,
  settle,
  shownItems,
  sinceApprovalCount,
  takingAll,
  textOf,
  unitKey,
  valueText,
} from '../app/lib/conflicts.ts'

const title = { kind: 'field' as const, field: 'title', base: 'A', ours: 'B', theirs: 'C' }
const tags = { kind: 'field' as const, field: 'tags', base: ['a'], ours: ['a', 'b'] }
const section = {
  kind: 'section' as const,
  id: 'sec_1',
  base: '## Uno\n\nTexto.\n\n',
  ours: '## Uno\n\nNuestro.\n\n',
  theirs: null,
}
const order = { kind: 'order' as const, base: ['s1', 's2'], ours: ['s2', 's1'], theirs: ['s1'] }
const place = {
  kind: 'place' as const,
  base: { slug: 'pagos', parent: null, position: null },
  ours: { slug: 'cobros', parent: 'ayuda', position: null },
  theirs: { slug: 'pagar', parent: null, position: null },
}
const link = { kind: 'dependency' as const, id: 'link:/a/', reason: 'moved' as const, path: 'b' }
const ALL = [title, tags, section, order, place, link]

describe('a unit of a conflict', () => {
  it('is named by its kind and what it is among its kind', () => {
    expect(ALL.map(unitKey)).toEqual([
      'field:title',
      'field:tags',
      'section:sec_1',
      'order',
      'place',
      'dependency:link:/a/',
    ])
  })

  it('takes either side, a field or a section a text of the person too, and a link only ours', () => {
    expect(ALL.map(picksOf)).toEqual([
      ['ours', 'theirs', 'edit'],
      ['ours', 'theirs', 'edit'],
      ['ours', 'theirs', 'edit'],
      ['ours', 'theirs'],
      ['ours', 'theirs'],
      ['ours'],
    ])
  })
})

describe('the text a person edits a unit from', () => {
  it('is the text of a text field, JSON of any other value, and nothing where a side has none', () => {
    expect([textOf(title, 'ours'), textOf(title, 'base')]).toEqual(['B', 'A'])
    expect([textOf(tags, 'ours'), textOf(tags, 'theirs')]).toEqual(['[\n  "a",\n  "b"\n]', ''])
    expect(textOf({ ...title, ours: 3 }, 'base')).toBe('"A"')
    expect(textOf({ ...title, ours: null }, 'ours')).toBe('null')
  })

  it('is the Markdown of a section, and nothing where the section was deleted', () => {
    expect([textOf(section, 'ours'), textOf(section, 'theirs')]).toEqual([
      '## Uno\n\nNuestro.\n\n',
      '',
    ])
  })
})

describe('the resolution of one unit', () => {
  it('takes a side as resolve_item names it', () => {
    expect(ALL.map((conflict) => resolutionOf(conflict, { take: 'theirs' }))).toEqual([
      { ok: true, resolution: { kind: 'field', field: 'title', take: 'theirs' } },
      { ok: true, resolution: { kind: 'field', field: 'tags', take: 'theirs' } },
      { ok: true, resolution: { kind: 'section', id: 'sec_1', take: 'theirs' } },
      { ok: true, resolution: { kind: 'order', take: 'theirs' } },
      { ok: true, resolution: { kind: 'place', take: 'theirs' } },
      { ok: true, resolution: { kind: 'dependency', id: 'link:/a/', take: 'theirs' } },
    ])
  })

  it('gives a section the Markdown written, ending in a newline, or deletes it when empty', () => {
    expect(resolutionOf(section, { edit: '## Uno\n\nLos dos.' })).toEqual({
      ok: true,
      resolution: { kind: 'section', id: 'sec_1', markdown: '## Uno\n\nLos dos.\n' },
    })
    expect(resolutionOf(section, { edit: '## Uno\n\nLos dos.\n' })).toEqual({
      ok: true,
      resolution: { kind: 'section', id: 'sec_1', markdown: '## Uno\n\nLos dos.\n' },
    })
    expect(resolutionOf(section, { edit: ' \n' })).toEqual({
      ok: true,
      resolution: { kind: 'section', id: 'sec_1', markdown: null },
    })
  })

  it('gives a text field the text written, any other field its JSON, and takes it away when empty', () => {
    expect(resolutionOf(title, { edit: 'Los dos' })).toEqual({
      ok: true,
      resolution: { kind: 'field', field: 'title', value: 'Los dos' },
    })
    expect(resolutionOf(tags, { edit: '["a", "c"]' })).toEqual({
      ok: true,
      resolution: { kind: 'field', field: 'tags', value: ['a', 'c'] },
    })
    expect(resolutionOf(tags, { edit: '  ' })).toEqual({
      ok: true,
      resolution: { kind: 'field', field: 'tags' },
    })
    expect(resolutionOf(tags, { edit: '[a' })).toEqual({ ok: false, reason: 'json' })
    expect(
      resolutionOf({ kind: 'field', field: 'subtitle', ours: 'Uno' }, { edit: 'Dos' }),
    ).toEqual({
      ok: true,
      resolution: { kind: 'field', field: 'subtitle', value: 'Dos' },
    })
  })

  it('refuses a text for a unit that has none', () => {
    expect(resolutionOf(place, { edit: 'cobros' })).toEqual({ ok: false, reason: 'fixed' })
  })
})

describe('settling an entry', () => {
  it('resolves the units chosen, and names those left and those whose text does not parse', () => {
    expect(
      settle(
        ALL,
        choicesFrom({ 'field:title': 'theirs', 'field:tags': 'edit', place: 'ours' }, {}),
      ),
    ).toEqual({
      resolutions: [
        { kind: 'field', field: 'title', take: 'theirs' },
        { kind: 'field', field: 'tags' },
        { kind: 'place', take: 'ours' },
      ],
      missing: ['section:sec_1', 'order', 'dependency:link:/a/'],
      invalid: [],
    })
    expect(settle([tags], choicesFrom({ 'field:tags': 'edit' }, { 'field:tags': '{' }))).toEqual({
      resolutions: [],
      missing: [],
      invalid: ['field:tags'],
    })
  })

  it('takes every unit from one side at once, but keeps a link as it is', () => {
    expect(takingAll(ALL, 'theirs')).toEqual({
      'field:title': 'theirs',
      'field:tags': 'theirs',
      'section:sec_1': 'theirs',
      order: 'theirs',
      place: 'theirs',
      'dependency:link:/a/': 'ours',
    })
  })
})

describe('what a side of a unit shows', () => {
  it('shows a place as the slug under its parent', () => {
    expect([placeText(place.base), placeText(place.ours)]).toEqual(['pagos', 'ayuda/cobros'])
    expect([placeText(null), placeText({ parent: 'ayuda' })]).toEqual([null, null])
  })

  it('shows a value as text, nothing when it is absent', () => {
    expect([valueText('Uno'), valueText(['a']), valueText(undefined)]).toEqual([
      'Uno',
      '[\n  "a"\n]',
      null,
    ])
  })

  it('names a section by its heading, from the ChangeSet first, or by its id', () => {
    expect(sectionTitle(section)).toBe('Uno')
    expect(sectionTitle({ ...section, ours: null, theirs: '## Dos \n\nTexto.\n' })).toBe('Dos')
    expect(sectionTitle({ ...section, ours: 'Sin título.\n', base: null })).toBe('sec_1')
  })

  it('shows an order as its ids', () => {
    expect([orderText(order.ours), orderText(undefined)]).toEqual(['s2 · s1', ''])
  })
})

describe('what changed since the approval', () => {
  const items = [
    { id: 1, sinceApproval: 'same' as const, stale: false },
    { id: 2, sinceApproval: 'changed' as const, stale: false },
    { id: 3, sinceApproval: 'added' as const, stale: false },
    { id: 4, sinceApproval: 'same' as const, stale: false },
    { id: 5, sinceApproval: 'same' as const, stale: true },
  ]

  it('counts the entries as approved, changed and added, and nothing without an approval to compare', () => {
    expect(sinceApprovalCount(items)).toEqual({ same: 3, changed: 1, added: 1 })
    expect(sinceApprovalCount([{}])).toBeNull()
  })

  it('shows only the entries that changed, were added or wait to be settled with the site, when asked', () => {
    expect(shownItems(items, true).map((item) => item.id)).toEqual([2, 3, 5])
    expect(shownItems(items, false).map((item) => item.id)).toEqual([1, 2, 3, 4, 5])
  })
})
