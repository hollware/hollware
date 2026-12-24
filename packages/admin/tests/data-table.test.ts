import { useTable } from '@tanstack/vue-table'
import { describe, expect, it } from 'vite-plus/test'
import { ref } from 'vue'

import { cellText, control, features, searchable } from '../app/lib/data-table.ts'

type Row = { id: string; title: string; scopes: string[] }

const rows: Row[] = [
  { id: 'a', title: 'Entry 10', scopes: ['content:read'] },
  { id: 'b', title: 'entry 9', scopes: ['content:write'] },
  { id: 'c', title: 'Entry 1', scopes: [] },
]

function table(options: { sorting?: { id: string; desc: boolean }[]; pageSize?: number }) {
  return useTable({
    features,
    columns: [{ accessorKey: 'title' }, { accessorKey: 'scopes' }],
    data: rows,
    getRowId: (row: Row) => row.id,
    initialState: {
      sorting: options.sorting ?? [],
      pagination: { pageIndex: 0, pageSize: options.pageSize ?? 25 },
    },
  })
}

describe('the tables of the admin', () => {
  it('sort a text column by the numbers in it, whatever their case', () => {
    const ids = table({ sorting: [{ id: 'title', desc: false }] })
      .getRowModel()
      .rows.map((row) => row.id)
    expect(ids).toEqual(['c', 'b', 'a'])
  })

  it('show one page of the sorted rows', () => {
    const ids = table({ sorting: [{ id: 'title', desc: true }], pageSize: 2 })
      .getRowModel()
      .rows.map((row) => row.id)
    expect(ids).toEqual(['a', 'b'])
  })

  it('search the text and the numbers of a row, never a list', () => {
    expect([
      searchable('Entry'),
      searchable(3),
      searchable(['content:read']),
      searchable(null),
    ]).toEqual([true, true, false, false])
  })

  it('show a number or a text, and anything else as a space that keeps the height of the row', () => {
    expect([
      cellText(''),
      cellText(null),
      cellText(undefined),
      cellText({ name: 'Olga' }),
      cellText(0),
      cellText('Olga'),
    ]).toEqual(['\u00a0', '\u00a0', '\u00a0', '\u00a0', '0', 'Olga'])
  })

  it('keep what a table changes in the state the page owns, a value or an update of it', () => {
    const sorting = ref([{ id: 'title', desc: false }])
    const set = control(sorting)
    set([{ id: 'scopes', desc: true }])
    set((old) => [...old, { id: 'title', desc: false }])
    expect(sorting.value).toEqual([
      { id: 'scopes', desc: true },
      { id: 'title', desc: false },
    ])
  })
})
