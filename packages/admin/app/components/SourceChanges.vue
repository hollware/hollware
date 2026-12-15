<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import DiffView from './DiffView.vue'
import { ApiError } from '../lib/api.ts'
import { entryPath } from '../lib/entries.ts'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { api } from '../lib/session.ts'
import { markUpToDate, sourceChanges, type SourceChanges as Changes } from '../lib/translations.ts'

const props = defineProps<{
  translation: { id: string; version: number; markdown: string }
  translations: readonly { id: string; collection: string; locale: string; slug: string }[]
  dirty: boolean
  writable: boolean
}>()

const m = useMessages()
const toast = useToast()
const open = ref(false)
const loading = ref(false)
const marking = ref(false)
const changes = ref<Changes | null>(null)
const source = computed(() =>
  props.translations.find((other) => other.id === changes.value?.source.id),
)

async function show() {
  open.value = true
  loading.value = true
  try {
    changes.value = await sourceChanges(api, props.translation.id)
  } finally {
    loading.value = false
  }
}

async function mark() {
  if (changes.value === null) return
  marking.value = true
  try {
    const outcome = await markUpToDate(api, props.translation, changes.value.source)
    if (outcome === 'saved') {
      open.value = false
      toast.add({ title: m.value.entry.markedUpToDate, color: 'success' })
    } else {
      toast.add({ title: m.value.entry.notMarked, color: 'error' })
    }
  } catch (error) {
    toast.add({
      title: m.value.entry.notMarked,
      description: error instanceof ApiError ? `${error.message} ${error.fix}` : String(error),
      color: 'error',
    })
  } finally {
    marking.value = false
  }
}
</script>

<template>
  <UButton
    :label="m.entry.sourceChanges"
    icon="i-lucide-git-compare"
    size="xs"
    variant="ghost"
    @click="show"
  />
  <UModal
    v-model:open="open"
    :title="m.entry.sourceChangesTitle(changes?.source.locale ?? '')"
    :ui="{ content: 'sm:max-w-5xl' }"
  >
    <template #body>
      <p v-if="loading" class="text-sm text-muted">{{ m.common.loading }}</p>
      <p v-else-if="changes === null" class="text-muted">{{ m.entry.noSourceChanges }}</p>
      <div v-else class="space-y-3">
        <p class="text-muted">
          {{
            changes.translatedAt === null
              ? m.entry.sourceChangesFromNothing
              : m.entry.sourceChangesSince(formatDateTime(changes.translatedAt))
          }}
        </p>
        <ul
          v-if="changes.sections.length > 0 || changes.fields.length > 0"
          :aria-label="m.entry.sourceChangesList"
          class="space-y-1 text-sm"
        >
          <li v-for="section in changes.sections" :key="section.id">
            {{ m.entry.sectionChange[section.change](section.heading ?? section.id) }}
          </li>
          <li v-for="field in changes.fields" :key="field">
            {{ m.entry.fieldChanged(field) }}
          </li>
        </ul>
        <DiffView
          :original="changes.before"
          :modified="changes.now"
          :original-label="m.entry.sourceThen"
          :modified-label="m.entry.sourceNow"
        />
        <p v-if="writable && dirty" class="text-sm text-muted">{{ m.entry.saveFirst }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          v-if="source !== undefined"
          :to="entryPath(source)"
          :label="m.entry.openSource(source.locale)"
          icon="i-lucide-arrow-right"
          variant="outline"
          color="neutral"
          @click="open = false"
        />
        <UButton
          v-if="writable && changes !== null"
          :label="m.entry.markUpToDate"
          icon="i-lucide-check"
          :disabled="dirty"
          :loading="marking"
          @click="mark"
        />
      </div>
    </template>
  </UModal>
</template>
