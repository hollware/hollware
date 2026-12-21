import {
  columnFilteringFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  type Column,
  type ColumnDef,
  type RowData,
  type Updater,
} from '@tanstack/vue-table'
import type { Ref } from 'vue'

export const features = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, datetime: sortFn_datetime, text: sortFn_text },
})

export type Features = typeof features
export type DataColumn<Row extends RowData> = ColumnDef<Features, Row>
export type DataColumnOf<Row extends RowData> = Column<Features, Row>

export function searchable(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'number'
}

export function cellText(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return typeof value === 'string' && value !== '' ? value : '\u00a0'
}

export function control<T>(target: Ref<T>): (next: Updater<T>) => void {
  return (next) => {
    target.value = typeof next === 'function' ? (next as (old: T) => T)(target.value) : next
  }
}
