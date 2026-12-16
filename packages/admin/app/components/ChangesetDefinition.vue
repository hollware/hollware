<script setup lang="ts">
import { ref } from 'vue'
import { ApiError } from '../lib/api.ts'
import { definitionSource, type DefinitionChange, type WholeDefinition } from '../lib/changesets.ts'
import { useMessages } from '../i18n/index.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{
  changeset: string
  generation: number
  hash: string
  change: DefinitionChange
}>()
const emit = defineEmits<{ moved: [] }>()
const m = useMessages()
const whole = ref<WholeDefinition | null>(null)
const failed = ref<string | null>(null)
const loading = ref(false)

async function load(event: Event) {
  if (!(event.target instanceof HTMLDetailsElement) || !event.target.open) return
  if (whole.value !== null || loading.value) return
  loading.value = true
  failed.value = null
  try {
    const answer = await api.call('get_changeset', {
      id: props.changeset,
      definition: {
        kind: props.change.kind,
        name: props.change.name,
        generation: props.generation,
        hash: props.hash,
      },
    })
    if (answer.outcome === 'ok' && answer.definition !== undefined && answer.definition !== null) {
      whole.value = answer.definition
    } else {
      emit('moved')
    }
  } catch (error) {
    failed.value = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <details @toggle="load">
    <summary class="cursor-pointer text-primary">{{ m.changesets.definitionShow }}</summary>
    <p v-if="loading" class="mt-2 text-muted">{{ m.common.loading }}</p>
    <p v-else-if="failed !== null" class="mt-2 text-error">{{ failed }}</p>
    <div v-else-if="whole !== null" class="mt-2 grid gap-2 md:grid-cols-2">
      <figure v-if="whole.was !== null" class="min-w-0 space-y-1">
        <figcaption class="text-muted">{{ m.changesets.definitionWas }}</figcaption>
        <pre class="overflow-x-auto bg-elevated p-2 text-xs">{{ definitionSource(whole.was) }}</pre>
      </figure>
      <figure v-if="whole.value !== null" class="min-w-0 space-y-1">
        <figcaption class="text-muted">{{ m.changesets.definitionValue }}</figcaption>
        <pre class="overflow-x-auto bg-elevated p-2 text-xs">{{
          definitionSource(whole.value)
        }}</pre>
      </figure>
    </div>
  </details>
</template>
