<script setup lang="ts">
import type { VersionBanner } from '~/utils/docs'

defineProps<{ banner: VersionBanner | null }>()
</script>

<template>
  <UAlert
    v-if="banner"
    :title="banner.text"
    :actions="[
      { label: banner.link.label, to: banner.link.to, color: 'neutral', variant: 'outline' },
    ]"
    icon="i-lucide-history"
    color="warning"
    variant="subtle"
    orientation="horizontal"
    class="mb-6"
  />
</template>
