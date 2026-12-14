<script setup lang="ts">
import type { VersionChoice } from '~/utils/docs'

defineProps<{ choices: readonly VersionChoice[] }>()
const { m } = useLocale()
</script>

<template>
  <nav v-if="choices.length > 0" :aria-label="m.docs.versions.label" class="flex gap-1">
    <template v-for="choice in choices" :key="choice.key">
      <UButton
        v-if="choice.to === null"
        :label="choice.key"
        aria-current="page"
        size="xs"
        color="primary"
        variant="soft"
      />
      <UButton
        v-else
        :to="choice.to"
        :label="choice.key"
        size="xs"
        color="neutral"
        variant="ghost"
      />
    </template>
  </nav>
</template>
