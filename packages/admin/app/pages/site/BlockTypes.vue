<script setup lang="ts">
import Page from '../../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessages } from '../../i18n/index.ts'
import { ApiError, type Output } from '../../lib/api.ts'
import {
  blockDefinition,
  blockTypeSource,
  deleteBlockType,
  migratable,
  migrationOf,
  proposeMigration,
  saveBlockType,
  validBlockTypeName,
  type BlockAffected,
} from '../../lib/block-types.ts'
import { menuNames, NEW_CHANGESET, saveToChangeset } from '../../lib/menus.ts'
import { operation } from '../../lib/queries.ts'
import { api } from '../../lib/session.ts'

type Answer = Output<'set_block_type'> | Output<'delete_block_type'>

const m = useMessages()
const toast = useToast()
const route = useRoute()
const router = useRouter()

const siteQuery = useQuery(operation('describe_site', {}))
const site = computed(() => siteQuery.data.value?.site ?? null)

const queried = (key: string) => {
  const value = route.query[key]
  return typeof value === 'string' && value !== '' ? value : null
}
const names = computed(() => menuNames(site.value?.blocks ?? [], queried('block')))
const name = computed(() => queried('block') ?? names.value[0] ?? null)
const chosen = computed(() => queried('changeset') ?? NEW_CHANGESET)

const openQuery = useQuery(operation('list_changesets', { status: 'open', limit: 100 }))
const changesets = computed(() => [
  { label: m.value.blockTypes.newChangeset, value: NEW_CHANGESET },
  ...(openQuery.data.value?.changesets ?? []).map((one) => ({ label: one.title, value: one.id })),
])

const blockQuery = useQuery(() => ({
  ...operation(
    'get_block_type',
    chosen.value === NEW_CHANGESET
      ? { name: name.value ?? '' }
      : { name: name.value ?? '', changeset: chosen.value },
  ),
  enabled: name.value !== null,
}))
const read = computed(() => blockQuery.data.value ?? null)
const blockType = computed(() => read.value?.blockType ?? null)

const source = ref('')
const edited = ref(false)
const migrationSource = ref('{ "rename": {}, "defaults": {}, "drop": [] }')
const problems = ref<{ path: string; message: string; fix: string }[]>([])
const answered = ref<BlockAffected | null>(null)
const conflicts = ref<string[]>([])
const busy = ref(false)
const newName = ref('')

watch(name, () => {
  edited.value = false
  problems.value = []
  answered.value = null
  conflicts.value = []
})
watch(
  [read, edited],
  ([now, changed]) => {
    if (!changed && now !== null) source.value = blockTypeSource(now.blockType ?? null)
  },
  { immediate: true },
)

const parsed = computed(() => blockDefinition(source.value))
const migration = computed(() => migrationOf(migrationSource.value))
const affected = computed(() => answered.value ?? read.value?.affected ?? null)
const ready = computed(() => (affected.value === null ? [] : migratable(affected.value)))

function pickChangeset(value: string) {
  void router.replace({
    query: { ...route.query, changeset: value === NEW_CHANGESET ? undefined : value },
  })
}

function openBlockType(value: string) {
  void router.replace({ query: { ...route.query, block: value } })
}

function createBlockType() {
  if (!validBlockTypeName(newName.value)) return
  openBlockType(newName.value)
  newName.value = ''
}

function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

async function write(done: string, send: (changeset: string) => Promise<Answer>) {
  const shown = name.value
  if (shown === null) return
  busy.value = true
  problems.value = []
  conflicts.value = []
  try {
    const { changeset, answer } = await saveToChangeset(
      api,
      chosen.value,
      m.value.blockTypes.newTitle(shown),
      send,
    )
    if (chosen.value !== changeset) pickChangeset(changeset)
    answered.value = answer.affected ?? null
    if (answer.outcome === 'recorded' || answer.outcome === 'unchanged') {
      edited.value = false
      toast.add({
        title: answer.outcome === 'unchanged' ? m.value.blockTypes.unchanged : done,
        color: 'success',
        actions: [
          {
            label: m.value.blockTypes.openChangeset,
            to: { path: '/changesets', query: { id: changeset } },
          },
        ],
      })
    } else if (answer.outcome === 'invalid') {
      problems.value = answer.problems ?? []
    } else {
      toast.add({
        title: m.value.blockTypes.notSaved,
        description:
          answer.outcome === 'conflict'
            ? m.value.blockTypes.conflict(answer.currentRevision ?? 0)
            : answer.outcome === 'blocked'
              ? m.value.blockTypes.blocked
              : m.value.blockTypes.notFound,
        color: 'warning',
      })
    }
  } catch (error) {
    toast.add({ title: m.value.blockTypes.notSaved, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

function save() {
  const shown = name.value
  const definition = parsed.value
  if (shown === null || definition === null) return
  return write(m.value.blockTypes.saved, (changeset) =>
    saveBlockType(api, changeset, shown, blockType.value, definition),
  )
}

function remove() {
  const shown = name.value
  const stored = blockType.value
  if (shown === null || stored === null) return
  return write(m.value.blockTypes.deleted, (changeset) =>
    deleteBlockType(api, changeset, shown, stored),
  )
}

async function migrate() {
  const shown = name.value
  const changes = migration.value
  if (shown === null || changes === null || chosen.value === NEW_CHANGESET) return
  busy.value = true
  conflicts.value = []
  try {
    const answer = await proposeMigration(api, chosen.value, shown, changes, ready.value)
    if (answer.outcome === 'migrated') {
      answered.value = null
      toast.add({ title: m.value.blockTypes.migrated, color: 'success' })
    } else if (answer.outcome === 'conflicts') {
      conflicts.value = (answer.conflicts ?? []).map(
        (one) => `${one.entry}: ${m.value.blockTypes.reasons[one.reason]}`,
      )
    } else {
      toast.add({ title: m.value.blockTypes.notOpen, color: 'warning' })
    }
  } catch (error) {
    toast.add({ title: m.value.blockTypes.notSaved, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Page :title="m.settings.sections.blocks" :description="m.blockTypes.help">
    <p v-if="site === null" class="text-muted">{{ m.common.loading }}</p>
    <div v-else class="max-w-3xl space-y-6">
      <div class="flex flex-wrap items-end gap-3">
        <UFormField v-if="names.length > 0" :label="m.blockTypes.blockType">
          <USelect
            :model-value="name ?? undefined"
            :items="names"
            class="w-48 font-mono"
            @update:model-value="(value) => openBlockType(String(value))"
          />
        </UFormField>
        <form class="flex items-end gap-2" @submit.prevent="createBlockType">
          <UFormField :label="m.blockTypes.newName">
            <UInput
              v-model="newName"
              class="w-48 font-mono"
              :placeholder="m.blockTypes.namePlaceholder"
            />
          </UFormField>
          <UButton
            type="submit"
            :label="m.blockTypes.create"
            icon="i-lucide-plus"
            variant="soft"
            :disabled="!validBlockTypeName(newName)"
          />
        </form>
        <UFormField :label="m.blockTypes.changeset">
          <USelect
            :model-value="chosen"
            :items="changesets"
            class="w-64"
            @update:model-value="(value) => pickChangeset(String(value))"
          />
        </UFormField>
      </div>

      <p v-if="name === null" class="text-sm text-muted">{{ m.blockTypes.noBlockTypes }}</p>
      <section v-else class="space-y-4" :aria-label="m.blockTypes.editing(name)">
        <h2 class="font-mono text-lg font-semibold">{{ m.blockTypes.editing(name) }}</h2>
        <p v-if="read === null" class="text-muted">{{ m.common.loading }}</p>
        <template v-else>
          <UFormField
            :label="m.blockTypes.definition"
            :help="m.blockTypes.definitionHelp"
            :error="parsed === null ? m.blockTypes.notJson : undefined"
          >
            <UTextarea
              v-model="source"
              class="w-full font-mono"
              :rows="16"
              @update:model-value="edited = true"
            />
          </UFormField>
          <UAlert
            v-if="problems.length > 0"
            color="error"
            variant="subtle"
            :title="m.blockTypes.invalid"
          >
            <template #description>
              <ul class="space-y-1">
                <li v-for="problem in problems" :key="`${problem.path}:${problem.message}`">
                  <span class="font-mono">{{ problem.path }}</span>
                  {{ problem.message }}. {{ problem.fix }}
                </li>
              </ul>
            </template>
          </UAlert>
          <div class="flex flex-wrap gap-3">
            <UButton
              :label="m.blockTypes.save"
              icon="i-lucide-save"
              color="secondary"
              :loading="busy"
              :disabled="parsed === null"
              @click="save"
            />
            <UButton
              v-if="blockType !== null"
              :label="m.blockTypes.delete"
              icon="i-lucide-trash-2"
              color="error"
              variant="soft"
              :loading="busy"
              @click="remove"
            />
          </div>
        </template>
      </section>

      <section
        v-if="affected !== null"
        class="space-y-3 border-t border-default pt-4"
        :aria-label="m.blockTypes.affected"
      >
        <h2 class="text-lg font-semibold">{{ m.blockTypes.affected }}</h2>
        <p class="text-sm text-muted">{{ m.blockTypes.affectedHelp }}</p>
        <ul class="space-y-1 font-mono text-sm">
          <li v-for="use in affected.entries" :key="use.entry">
            {{ use.collection }} · {{ use.entry }}
          </li>
        </ul>
        <UAlert
          v-if="affected.incompatible.length > 0"
          color="warning"
          variant="subtle"
          :title="m.blockTypes.incompatible"
          :description="affected.incompatible.map((use) => use.entry).join(', ')"
        />
        <UFormField
          :label="m.blockTypes.migration"
          :help="m.blockTypes.migrationHelp"
          :error="migration === null ? m.blockTypes.notJson : undefined"
        >
          <UTextarea v-model="migrationSource" class="w-full font-mono" :rows="5" />
        </UFormField>
        <UAlert
          v-if="conflicts.length > 0"
          color="warning"
          variant="subtle"
          :title="m.blockTypes.conflicts"
          :description="conflicts.join('; ')"
        />
        <UButton
          :label="m.blockTypes.migrate"
          icon="i-lucide-replace"
          variant="soft"
          :loading="busy"
          :disabled="migration === null || ready.length === 0 || chosen === NEW_CHANGESET"
          @click="migrate"
        />
      </section>
    </div>
  </Page>
</template>
