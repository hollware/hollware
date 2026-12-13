<script setup lang="ts">
import { computed, ref } from 'vue'
import { useMessages } from '../i18n/index.ts'
import { moveAnchor, staleHeadings } from '../lib/outline.ts'
import type { Unit } from '../lib/units.ts'

const props = defineProps<{
  sections: readonly Unit[] | undefined
  note: string | null
  busy: boolean
  stale: readonly string[] | null
}>()
const emit = defineEmits<{
  goTo: [index: number]
  move: [index: number, by: -1 | 1]
  remove: [index: number]
  reload: []
}>()

const m = useMessages()
const removing = ref<number | null>(null)
const removeOpen = computed({
  get: () => removing.value !== null,
  set: (open: boolean) => {
    if (!open) removing.value = null
  },
})
const locked = computed(() => props.note !== null || props.busy || props.stale !== null)

function nameOf(section: Unit | undefined): string {
  return section?.heading ?? m.value.entry.sections.opening
}

const staleText = computed(() =>
  props.stale === null
    ? ''
    : staleHeadings(props.sections ?? [], props.stale, m.value.entry.sections.opening).join(', '),
)

function confirmRemove() {
  const index = removing.value
  removing.value = null
  if (index !== null) emit('remove', index)
}
</script>

<template>
  <div class="space-y-3 pt-3 text-sm">
    <UAlert
      v-if="stale !== null"
      :title="m.entry.sections.staleTitle"
      :description="m.entry.sections.staleBody(staleText)"
      icon="i-lucide-users"
      color="warning"
      variant="subtle"
      :actions="[
        { label: m.entry.sections.loadAgain, variant: 'outline', onClick: () => emit('reload') },
      ]"
    />
    <p v-if="sections === undefined" class="text-muted">{{ m.entry.sections.none }}</p>
    <p v-else-if="sections.length === 0" class="text-muted">{{ m.entry.sections.empty }}</p>
    <template v-else>
      <p v-if="note !== null" class="text-xs text-muted">{{ note }}</p>
      <ol class="space-y-1" :aria-label="m.entry.sections.label">
        <li
          v-for="(section, index) in sections"
          :key="section.id"
          class="flex items-center gap-1"
          :style="{ paddingInlineStart: `${Math.max(0, section.level - 1) * 0.75}rem` }"
        >
          <div class="min-w-0 flex-1">
            <button
              type="button"
              class="block w-full truncate rounded px-2 py-1 text-left hover:bg-elevated"
              :class="section.heading === null ? 'text-muted' : ''"
              :title="m.entry.sections.goTo(nameOf(section))"
              @click="emit('goTo', index)"
            >
              {{ nameOf(section) }}
            </button>
            <span class="block truncate px-2 font-mono text-xs text-muted">{{ section.id }}</span>
          </div>
          <UButton
            icon="i-lucide-arrow-up"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="m.entry.sections.moveUp(nameOf(section))"
            :disabled="locked || moveAnchor(sections, index, -1) === null"
            @click="emit('move', index, -1)"
          />
          <UButton
            icon="i-lucide-arrow-down"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="m.entry.sections.moveDown(nameOf(section))"
            :disabled="locked || moveAnchor(sections, index, 1) === null"
            @click="emit('move', index, 1)"
          />
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            :aria-label="m.entry.sections.remove(nameOf(section))"
            :disabled="locked"
            @click="removing = index"
          />
        </li>
      </ol>
    </template>

    <UModal
      v-model:open="removeOpen"
      :title="m.entry.sections.removeTitle(nameOf(sections?.[removing ?? -1]))"
    >
      <template #body>
        <p>{{ m.entry.sections.removeBody }}</p>
      </template>
      <template #footer>
        <UButton :label="m.common.keepIt" variant="ghost" @click="removing = null" />
        <UButton :label="m.common.remove" color="error" @click="confirmRemove" />
      </template>
    </UModal>
  </div>
</template>
