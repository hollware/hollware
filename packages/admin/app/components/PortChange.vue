<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import { useMessages } from '../i18n/index.ts'
import { ApiError } from '../lib/api.ts'
import { portCounts, portTargets, versionRows } from '../lib/content-versions.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{
  revision: string
  collection: string
  contentVersion: string
  title: string
}>()

const m = useMessages()
const toast = useToast()
const busy = ref(false)
const chosen = ref<string[]>([])
const NEW = 'new'
const changeset = ref(NEW)
const done = ref<string | null>(null)
const structureQuery = useQuery(operation('get_structure', {}))
const openQuery = useQuery(operation('list_changesets', { status: 'open' }))
const targets = computed(() =>
  portTargets(
    versionRows(structureQuery.data.value?.definition.contentVersions ?? {}, props.collection),
    props.contentVersion,
  ),
)
const changesets = computed(() => [
  { label: m.value.history.port.newChangeset, value: NEW },
  ...(openQuery.data.value?.changesets ?? []).map((one) => ({ label: one.title, value: one.id })),
])

function toggle(key: string, on: boolean) {
  chosen.value = on ? [...chosen.value, key] : chosen.value.filter((one) => one !== key)
}

async function into(): Promise<string> {
  if (changeset.value !== NEW) return changeset.value
  const created = await api.call('create_changeset', {
    title: m.value.history.port.newTitle(props.title),
  })
  changeset.value = created.changeset.id
  return created.changeset.id
}

async function port() {
  const text = m.value.history.port
  busy.value = true
  done.value = null
  try {
    const id = await into()
    const answer = await api.call('port_change', {
      revision: props.revision,
      to: [...chosen.value],
      changeset: id,
    })
    if (answer.outcome === 'ported' || answer.outcome === 'unchanged') {
      const counts = portCounts(answer)
      done.value = id
      toast.add({
        title: text.done(counts.ported, counts.waiting),
        description: text.skipped(counts.missing, counts.archived),
        color: counts.waiting > 0 ? 'warning' : 'success',
      })
      void openQuery.refetch()
    } else {
      toast.add({
        title: text.notPorted,
        description: text.refused[answer.outcome],
        color: 'error',
      })
    }
  } catch (error) {
    const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
    toast.add({ title: text.notPorted, description, color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    class="space-y-3 rounded-md border border-default p-3"
    :aria-label="m.history.port.title"
  >
    <h3 class="text-sm font-semibold">{{ m.history.port.title }}</h3>
    <p class="text-sm text-muted">{{ m.history.port.help }}</p>
    <p v-if="targets.length === 0" class="text-sm text-muted">{{ m.history.port.none }}</p>
    <template v-else>
      <fieldset class="flex flex-wrap gap-3">
        <legend class="mb-1 text-xs text-muted">{{ m.history.port.versions }}</legend>
        <UCheckbox
          v-for="key in targets"
          :key="key"
          :label="key"
          :model-value="chosen.includes(key)"
          @update:model-value="(on) => toggle(key, on === true)"
        />
      </fieldset>
      <div class="flex flex-wrap items-end gap-3">
        <UFormField :label="m.history.port.changeset">
          <USelect v-model="changeset" :items="changesets" class="w-64" />
        </UFormField>
        <UButton
          :label="m.history.port.action"
          icon="i-lucide-git-branch"
          :loading="busy"
          :disabled="chosen.length === 0"
          @click="port"
        />
        <UButton
          v-if="done !== null"
          :label="m.history.port.openChangeset"
          variant="ghost"
          :to="{ path: '/changesets', query: { id: done } }"
        />
      </div>
    </template>
  </section>
</template>
