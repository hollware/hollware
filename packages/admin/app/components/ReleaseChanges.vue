<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { computed } from 'vue'
import { changeText } from '../lib/changesets.ts'
import { useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'

const props = defineProps<{ id: string }>()
const m = useMessages()
const readQuery = useQuery(() => operation('get_release', { id: props.id }))
const changes = computed(() => (readQuery.data.value?.changes ?? null)?.map(changeText) ?? null)
</script>

<template>
  <p v-if="changes === null" class="text-muted">{{ m.common.loading }}</p>
  <p v-else-if="changes.length === 0" class="text-muted">{{ m.changesets.changedNothing }}</p>
  <ul v-else class="space-y-1 text-xs">
    <li v-for="(change, index) in changes" :key="index">
      {{ m.changesets.changed[change.key](change.name, change.at) }}
    </li>
  </ul>
</template>
