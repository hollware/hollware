<script setup lang="ts" generic="Row extends Record<string, unknown>">
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import {
  FlexRender,
  useTable,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/vue-table'
import { computed, h, ref, watch } from 'vue'
import { useMessages } from '../i18n/index.ts'
import { cellText, control, features, searchable, type DataColumn } from '../lib/data-table.ts'
import { pageRange } from '../lib/table.ts'

const props = withDefaults(
  defineProps<{
    data: readonly Row[]
    columns: DataColumn<Row>[]
    filterLabel?: string
    pageSize?: number
    loading?: boolean
    empty?: string
    selectable?: boolean
    rowKey?: (row: Row) => string
    rowLabel?: (row: Row) => string
  }>(),
  {
    filterLabel: undefined,
    pageSize: 25,
    loading: false,
    empty: undefined,
    selectable: false,
    rowKey: (row: Record<string, unknown>) => String(row['id']),
    rowLabel: undefined,
  },
)

const m = useMessages()
const filterText = computed(() => props.filterLabel ?? m.value.table.filter)

const filter = ref('')
const sorting = ref<SortingState>([])
const pagination = ref<PaginationState>({ pageIndex: 0, pageSize: props.pageSize })
const selection = ref<RowSelectionState>({})

const allColumns = computed<DataColumn<Row>[]>(() =>
  [
    ...(props.selectable
      ? [
          {
            id: 'select',
            header: ({ table: api }) =>
              h(UCheckbox, {
                modelValue: api.getIsSomePageRowsSelected()
                  ? 'indeterminate'
                  : api.getIsAllPageRowsSelected(),
                'onUpdate:modelValue': (value: unknown) =>
                  api.toggleAllPageRowsSelected(value === true),
                'aria-label': m.value.table.selectPage,
              }),
            cell: ({ row }) =>
              h(UCheckbox, {
                modelValue: row.getIsSelected(),
                'onUpdate:modelValue': (value: unknown) => row.toggleSelected(value === true),
                'aria-label': m.value.table.selectRow(
                  props.rowLabel?.(row.original) ?? props.rowKey(row.original),
                ),
              }),
            enableSorting: false,
            enableGlobalFilter: false,
          } satisfies DataColumn<Row>,
        ]
      : []),
    ...props.columns,
  ].map((column) => ({ ...column, cell: column.cell ?? (({ getValue }) => cellText(getValue())) })),
)

const api = useTable({
  features,
  columns: allColumns,
  data: computed(() => [...props.data]),
  state: computed(() => ({
    globalFilter: filter.value,
    sorting: sorting.value,
    pagination: pagination.value,
    rowSelection: selection.value,
  })),
  getRowId: (row: Row) => props.rowKey(row),
  getColumnCanGlobalFilter: (column): boolean =>
    searchable(column.table.getCoreRowModel().flatRows[0]?.getValue(column.id)),
  onGlobalFilterChange: control(filter),
  onSortingChange: control(sorting),
  onPaginationChange: control(pagination),
  onRowSelectionChange: control(selection),
})

const filtered = computed(() =>
  filter.value === '' ? props.data.length : api.getFilteredRowModel().rows.length,
)
const range = computed(() =>
  pageRange(pagination.value.pageIndex, pagination.value.pageSize, filtered.value),
)
watch(filter, () => {
  pagination.value = { ...pagination.value, pageIndex: 0 }
})

const selected = computed(() => props.data.filter((row) => selection.value[props.rowKey(row)]))
function clear() {
  selection.value = {}
}
watch(
  () => props.data,
  (data) => {
    const keys = new Set(data.map(props.rowKey))
    selection.value = Object.fromEntries(
      Object.entries(selection.value).filter(([key, chosen]) => chosen && keys.has(key)),
    )
  },
)

function ariaSort(sorted: false | 'asc' | 'desc') {
  return sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <slot name="filters" />
      <UInput
        v-model="filter"
        icon="i-lucide-search"
        :placeholder="filterText"
        :aria-label="filterText"
        class="min-w-0 flex-1 basis-56"
      />
    </div>
    <div
      v-if="selected.length > 0"
      role="toolbar"
      :aria-label="m.table.bulk"
      class="flex flex-wrap items-center gap-2 rounded-lg border border-default bg-elevated px-3 py-2"
    >
      <span class="text-sm font-medium tabular-nums">{{ m.table.selected(selected.length) }}</span>
      <USeparator orientation="vertical" class="h-5" />
      <slot name="bulk" :selected="selected" :clear="clear" />
      <UButton
        :label="m.table.clear"
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        size="sm"
        class="ml-auto"
        @click="clear"
      />
    </div>
    <div data-slot="root" class="relative overflow-auto rounded-lg border border-default">
      <table
        data-slot="base"
        class="min-w-full overflow-clip"
        :aria-busy="loading ? 'true' : undefined"
      >
        <thead
          data-slot="thead"
          :class="[
            'relative',
            loading &&
              'after:absolute after:z-1 after:h-px after:bg-primary motion-safe:after:animate-[carousel_2s_linear_infinite] motion-safe:rtl:after:animate-[carousel-rtl_2s_linear_infinite] motion-reduce:after:inset-x-0 motion-reduce:after:animate-pulse',
          ]"
        >
          <tr v-for="group in api.getHeaderGroups()" :key="group.id" data-slot="tr">
            <th
              v-for="header in group.headers"
              :key="header.id"
              scope="col"
              :aria-sort="ariaSort(header.column.getIsSorted())"
              data-slot="th"
              class="px-4 py-3.5 text-start text-sm font-semibold text-highlighted [&:has([role=checkbox])]:pe-0"
            >
              <slot :name="`${header.id}-header`" v-bind="header.getContext()">
                <FlexRender v-if="!header.isPlaceholder" :header="header" />
              </slot>
            </th>
          </tr>
          <tr
            data-slot="separator"
            class="absolute start-0 z-1 h-px w-full bg-(--ui-border-accented)"
          />
        </thead>
        <tbody data-slot="tbody" class="isolate divide-y divide-default">
          <template v-if="api.getRowModel().rows.length > 0">
            <tr
              v-for="row in api.getRowModel().rows"
              :key="row.id"
              :data-selected="row.getIsSelected()"
              data-slot="tr"
              class="data-[selected=true]:bg-elevated/50"
            >
              <td
                v-for="cell in row.getAllCells()"
                :key="cell.id"
                data-slot="td"
                class="p-4 text-sm whitespace-nowrap text-muted [&:has([role=checkbox])]:pe-0"
              >
                <slot :name="`${cell.column.id}-cell`" v-bind="cell.getContext()">
                  <FlexRender :cell="cell" />
                </slot>
              </td>
            </tr>
          </template>
          <tr v-else-if="!loading">
            <td
              :colspan="api.getAllLeafColumns().length"
              data-slot="empty"
              class="py-6 text-center text-sm text-muted"
            >
              {{ empty ?? m.table.empty }}
            </td>
          </tr>
          <tr v-else>
            <td :colspan="api.getAllLeafColumns().length" data-slot="loading" class="py-6" />
          </tr>
        </tbody>
      </table>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
      <span class="tabular-nums">{{
        m.table.count(range.from, range.to, filtered, data.length)
      }}</span>
      <UPagination
        v-if="filtered > pagination.pageSize"
        :page="pagination.pageIndex + 1"
        :items-per-page="pagination.pageSize"
        :total="filtered"
        @update:page="(page: number) => api.setPageIndex(page - 1)"
      />
    </div>
  </div>
</template>
