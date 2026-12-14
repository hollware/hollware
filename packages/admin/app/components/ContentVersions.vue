<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import ContentVersionCompare from './ContentVersionCompare.vue'
import StructureDialogs from './StructureDialogs.vue'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { ApiError, type Output } from '../lib/api.ts'
import {
  comparable,
  deletable,
  familyOf,
  redirectTargets,
  restorable,
  versionRows,
  type VersionRow,
} from '../lib/content-versions.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'
import { useStructureChange } from '../lib/structure.ts'

const props = defineProps<{
  collection: string
  contentVersions: Output<'get_structure'>['definition']['contentVersions']
}>()

const toast = useToast()
const m = useMessages()
const family = computed(() => familyOf(props.collection))
const rows = computed(() => versionRows(props.contentVersions, props.collection))
const newKey = ref('')
const alias = ref('stable')
const target = ref('')
const doomed = ref('')
const redirectTo = ref('')
const restoring = ref('')
const release = ref('')
const restoreBusy = ref(false)
const targets = computed(() => redirectTargets(rows.value, doomed.value))
const releasesQuery = useQuery(operation('list_releases', { limit: 20 }))
const releaseItems = computed(() =>
  (releasesQuery.data.value?.releases ?? []).map((one) => ({
    value: one.id,
    label: `${m.value.changesets.releaseKind[one.kind]} · ${formatDateTime(one.createdAt)}`,
  })),
)

const MAINTENANCE = ['prerelease', 'supported', 'deprecated', 'archived'] as const
const VISIBILITY = ['public', 'unlisted', 'private'] as const
const AUTOMATIC = 'auto'
const INDEXING = [AUTOMATIC, 'index', 'noindex'] as const

const maintenanceItems = computed(() =>
  MAINTENANCE.map((value) => ({ label: m.value.versions.maintenance[value], value })),
)
const visibilityItems = computed(() =>
  VISIBILITY.map((value) => ({ label: m.value.versions.visibility[value], value })),
)
const indexingItems = computed(() =>
  INDEXING.map((value) => ({ label: m.value.versions.indexing[value], value })),
)
const readyKeys = computed(() =>
  rows.value.filter((row) => row.state === 'ready').map((row) => row.key),
)

const change = useStructureChange((answer) => {
  toast.add({
    title:
      answer.outcome === 'updated' ? m.value.common.savedApplies : m.value.common.nothingChanged,
    color: 'success',
  })
})

function labelOf(row: VersionRow): string {
  return Object.values(row.label).join(' · ') || row.key
}

async function create() {
  const key = newKey.value.trim()
  if (key === '') return
  await change.run(() =>
    api.call('create_content_version', { collection: family.value, key, mode: 'empty' }),
  )
  newKey.value = ''
}

async function update(
  row: VersionRow,
  changes: {
    maintenance?: (typeof MAINTENANCE)[number]
    visibility?: (typeof VISIBILITY)[number]
    indexing?: 'index' | 'noindex' | null
  },
) {
  await change.run(() =>
    api.call('update_content_version', {
      collection: family.value,
      contentVersion: row.key,
      ...changes,
    }),
  )
}

function setIndexing(row: VersionRow, value: string) {
  return update(row, { indexing: value === 'index' || value === 'noindex' ? value : null })
}

async function remove() {
  const to = redirectTo.value.trim()
  if (doomed.value === '' || to === '') return
  await change.run(() =>
    api.call('delete_content_version', {
      collection: family.value,
      contentVersion: doomed.value,
      redirectTo: to,
    }),
  )
  doomed.value = ''
  redirectTo.value = ''
}

async function restore() {
  if (restoring.value === '' || release.value === '') return
  restoreBusy.value = true
  try {
    const answer = await api.call('restore_content_version', {
      collection: family.value,
      contentVersion: restoring.value,
      release: release.value,
    })
    toast.add({
      title:
        answer.outcome === 'restored'
          ? m.value.versions.restored(answer.restored?.length ?? 0)
          : m.value.versions.notRestored,
      ...(answer.outcome === 'restored'
        ? {}
        : { description: m.value.versions.restoreOutcome[answer.outcome] }),
      color: answer.outcome === 'restored' ? 'success' : 'warning',
    })
  } catch (error) {
    toast.add({
      title: m.value.versions.notRestored,
      description: error instanceof ApiError ? `${error.message} ${error.fix}` : String(error),
      color: 'error',
    })
  } finally {
    restoreBusy.value = false
  }
}

async function point(name: string, key: string | null) {
  if (name === '' || key === '') return
  await change.run(() =>
    api.call('set_content_version_alias', {
      collection: family.value,
      alias: name,
      contentVersion: key,
    }),
  )
}
</script>

<template>
  <div class="space-y-4">
    <StructureDialogs
      :impact="change.impact.value"
      :problems="change.problems.value"
      :conflict="change.conflict.value"
      :failure="change.failure.value"
      @confirm="change.confirmPending"
      @cancel="change.cancel"
      @reload="change.cancel"
    />
    <ul class="divide-y divide-default rounded-md border border-default">
      <li v-for="row in rows" :key="row.name" class="space-y-2 p-3">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-mono font-semibold">{{ row.key }}</span>
          <span class="text-sm text-muted">{{ labelOf(row) }}</span>
          <span class="text-xs text-muted">{{ m.versions.order(row.order) }}</span>
          <UBadge
            v-if="row.state !== 'ready'"
            :label="m.versions.state[row.state]"
            variant="soft"
          />
          <UBadge
            v-for="name in row.aliases"
            :key="name"
            :label="name"
            color="neutral"
            variant="outline"
            class="font-mono"
          >
            <template v-if="name !== 'stable'" #trailing>
              <UButton
                icon="i-lucide-x"
                size="xs"
                variant="link"
                :aria-label="m.versions.removeAlias(name)"
                :loading="change.busy.value"
                @click="point(name, null)"
              />
            </template>
          </UBadge>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <UFormField :label="m.versions.maintenanceLabel">
            <USelect
              :model-value="row.maintenance"
              :items="maintenanceItems"
              class="w-full"
              :disabled="change.busy.value"
              @update:model-value="update(row, { maintenance: $event })"
            />
          </UFormField>
          <UFormField :label="m.versions.visibilityLabel">
            <USelect
              :model-value="row.visibility"
              :items="visibilityItems"
              class="w-full"
              :disabled="change.busy.value"
              @update:model-value="update(row, { visibility: $event })"
            />
          </UFormField>
          <UFormField :label="m.versions.indexingLabel">
            <USelect
              :model-value="row.indexing ?? AUTOMATIC"
              :items="indexingItems"
              class="w-full"
              :disabled="change.busy.value"
              @update:model-value="setIndexing(row, $event)"
            />
          </UFormField>
        </div>
      </li>
    </ul>
    <div class="flex flex-wrap items-end gap-3">
      <UFormField :label="m.versions.newKey" :help="m.versions.newHelp">
        <UInput v-model="newKey" class="font-mono" />
      </UFormField>
      <UButton
        :label="m.versions.create"
        variant="outline"
        :loading="change.busy.value"
        :disabled="newKey.trim() === ''"
        @click="create"
      />
    </div>
    <div class="flex flex-wrap items-end gap-3">
      <UFormField :label="m.versions.alias" :help="m.versions.aliasHelp">
        <UInput v-model="alias" class="font-mono" />
      </UFormField>
      <UFormField :label="m.versions.target">
        <USelect v-model="target" :items="readyKeys" class="w-32 font-mono" />
      </UFormField>
      <UButton
        :label="m.versions.point"
        variant="outline"
        :loading="change.busy.value"
        :disabled="alias.trim() === '' || target === ''"
        @click="point(alias.trim(), target)"
      />
    </div>
    <section class="space-y-2">
      <h3 class="text-sm font-semibold">{{ m.versions.deleteTitle }}</h3>
      <p class="text-sm text-muted">{{ m.versions.deleteHelp }}</p>
      <div class="flex flex-wrap items-end gap-3">
        <UFormField :label="m.versions.deleteWhich">
          <USelect v-model="doomed" :items="deletable(rows)" class="w-32 font-mono" />
        </UFormField>
        <UFormField :label="m.versions.redirectTo" :help="m.versions.redirectHelp">
          <UInput v-model="redirectTo" class="font-mono" :placeholder="targets.join(', ') || '/'" />
        </UFormField>
        <UButton
          :label="m.versions.deleteAction"
          color="error"
          variant="outline"
          :loading="change.busy.value"
          :disabled="doomed === '' || redirectTo.trim() === ''"
          @click="remove"
        />
      </div>
    </section>
    <section class="space-y-2">
      <h3 class="text-sm font-semibold">{{ m.versions.restoreTitle }}</h3>
      <p class="text-sm text-muted">{{ m.versions.restoreHelp }}</p>
      <div class="flex flex-wrap items-end gap-3">
        <UFormField :label="m.versions.restoreWhich">
          <USelect v-model="restoring" :items="restorable(rows)" class="w-32 font-mono" />
        </UFormField>
        <UFormField :label="m.versions.release">
          <USelect v-model="release" :items="releaseItems" class="w-72" />
        </UFormField>
        <UButton
          :label="m.versions.restoreAction"
          variant="outline"
          :loading="restoreBusy"
          :disabled="restoring === '' || release === ''"
          @click="restore"
        />
      </div>
    </section>
    <ContentVersionCompare :family="family" :keys="comparable(rows)" />
  </div>
</template>
