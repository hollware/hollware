import UButton from '@nuxt/ui/components/Button.vue'
import { h } from 'vue'
import { useMessages } from '../i18n/index.ts'
import type { DataColumnOf } from './data-table.ts'

export function sortable<Row extends Record<string, unknown>>(label: string) {
  return ({ column }: { column: DataColumnOf<Row> }) => {
    const sorted = column.getIsSorted()
    return h(UButton, {
      color: 'neutral',
      variant: 'ghost',
      label,
      icon:
        sorted === 'asc'
          ? 'i-lucide-arrow-up-narrow-wide'
          : sorted === 'desc'
            ? 'i-lucide-arrow-down-wide-narrow'
            : 'i-lucide-arrow-up-down',
      class: '-mx-2.5',
      'aria-label': useMessages().value.common.sortBy(label),
      onClick: () => column.toggleSorting(sorted === 'asc'),
    })
  }
}
