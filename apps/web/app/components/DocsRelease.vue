<script setup lang="ts">
import type { DocsVersions } from '~/utils/docs'

const props = defineProps<{ versions: DocsVersions | null; served: string | undefined }>()
const { m } = useLocale()
const release = computed(() => docsRelease(props.versions, props.served, FACTS.version))
</script>

<template>
  <UButton
    v-if="release"
    :to="release.to"
    :label="release.label"
    :aria-label="m.docs.release(release.label)"
    target="_blank"
    icon="i-lucide-tag"
    size="xs"
    color="neutral"
    variant="outline"
  />
</template>
