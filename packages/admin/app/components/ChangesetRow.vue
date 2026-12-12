<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { computed } from 'vue'
import type { Output } from '../lib/api.ts'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'

type Changeset = Output<'list_changesets'>['changesets'][number]

const props = defineProps<{ changeset: Changeset; nameOf: (id: string) => string }>()
const m = useMessages()
const readQuery = useQuery(() => ({
  ...operation('get_changeset', { id: props.changeset.id }),
  enabled: props.changeset.status === 'open',
}))
const read = computed(() => readQuery.data.value ?? null)
</script>

<template>
  <RouterLink
    :to="{ query: { id: changeset.id } }"
    class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 hover:bg-elevated"
  >
    <span class="min-w-0 flex-1 truncate font-medium">{{ changeset.title }}</span>
    <template v-if="read !== null">
      <span class="text-muted tabular-nums">{{
        m.changesets.entries(read.items?.length ?? 0)
      }}</span>
      <UBadge v-if="read.review" :label="m.changesets.waits" variant="subtle" size="sm" />
      <UBadge
        v-if="read.approval"
        :label="m.changesets.approvedState[read.approval.status]"
        :color="read.approval.status === 'valid' ? 'success' : 'warning'"
        variant="subtle"
        size="sm"
      />
      <UBadge
        v-if="read.scheduled"
        :label="m.changesets.goesLive(formatDateTime(read.scheduled.runAt))"
        icon="i-lucide-calendar-clock"
        variant="subtle"
        size="sm"
      />
    </template>
    <span class="w-full text-xs text-muted">
      {{ m.changesets.openedBy(nameOf(changeset.createdBy), formatDateTime(changeset.createdAt)) }}
    </span>
  </RouterLink>
</template>
