<script setup lang="ts">
import { useMessages } from '../i18n/index.ts'
import type { Over } from '../lib/over.ts'

defineProps<{ over: Over<unknown> }>()
const m = useMessages()
</script>

<template>
  <UAlert color="warning" variant="subtle" :title="m.changesets.menuStale">
    <template v-if="over.live !== null" #description>
      <details>
        <summary class="cursor-pointer">{{ m.changesets.definitionWas }}</summary>
        <pre class="overflow-x-auto text-xs">{{ JSON.stringify(over.live, null, 2) }}</pre>
      </details>
    </template>
  </UAlert>
</template>
