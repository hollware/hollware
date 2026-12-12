<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { changeText, type ReleaseChange } from '../lib/changesets.ts'
import { useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{ id: string }>()
const m = useMessages()
const readQuery = useQuery(() => operation('get_release', { id: props.id }))
const more = ref<ReleaseChange[]>([])
const nextCursor = ref<string | null>(null)
const busy = ref(false)
watch(
  () => readQuery.data.value,
  (now) => {
    more.value = []
    nextCursor.value = now?.nextCursor ?? null
  },
)
const changes = computed(() => {
  const first = readQuery.data.value?.changes
  return first === undefined ? null : [...first, ...more.value].map(changeText)
})

async function loadMore() {
  const cursor = nextCursor.value
  if (cursor === null) return
  busy.value = true
  try {
    const answer = await api.call('get_release', { id: props.id, cursor })
    more.value = [...more.value, ...(answer.changes ?? [])]
    nextCursor.value = answer.nextCursor ?? null
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <p v-if="changes === null" class="text-muted">{{ m.common.loading }}</p>
  <p v-else-if="changes.length === 0" class="text-muted">{{ m.changesets.changedNothing }}</p>
  <template v-else>
    <ul class="space-y-1 text-xs">
      <li v-for="(change, index) in changes" :key="index">
        {{ m.changesets.changed[change.key](change.name, change.at) }}
      </li>
    </ul>
    <UButton
      v-if="nextCursor !== null"
      :label="m.changesets.more"
      variant="ghost"
      size="xs"
      :loading="busy"
      @click="loadMore"
    />
  </template>
</template>
