<script setup lang="ts">
import Page from '../../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref, watch } from 'vue'
import { useMessages } from '../../i18n/index.ts'
import type { Output } from '../../lib/api.ts'
import { useDefinitionPage } from '../../lib/definition-write.ts'
import { arrived, useDraft, type Held } from '../../lib/draft.ts'
import {
  blockDefinition,
  blockTypeSource,
  deleteBlockType,
  migratable,
  migrationOf,
  proposeMigration,
  readBlockType,
  saveBlockType,
  validBlockTypeName,
  type BlockAffected,
  type StoredBlockType,
} from '../../lib/block-types.ts'
import { NEW_CHANGESET } from '../../lib/menus.ts'
import { api } from '../../lib/session.ts'

type Answer = Output<'set_block_type'> | Output<'delete_block_type'>

const m = useMessages()
const toast = useToast()
const {
  busy,
  chosen,
  pick: pickChangeset,
  failed,
  write: saveDefinition,
  site,
  name,
  names,
  changesets,
  query: blockQuery,
  read,
  locked,
  alert,
  siteAlert,
  open: openBlockType,
} = useDefinitionPage({
  param: 'block',
  kind: 'blocks',
  read: (shown, changeset) => readBlockType(api, shown, changeset),
})
const blockType = computed(() => read.value?.blockType ?? null)
const newName = ref('')

function createBlockType() {
  if (!validBlockTypeName(newName.value)) return
  openBlockType(newName.value)
  newName.value = ''
}

const source = ref('')
const migrationSource = ref('{ "rename": {}, "defaults": {}, "drop": [] }')
const problems = ref<{ path: string; message: string; fix: string }[]>([])
const answered = ref<BlockAffected | null>(null)
const conflicts = ref<string[]>([])

const draft = useDraft({
  read: () => (read.value === null ? undefined : blockType.value),
  at: () => chosen.value,
  part: blockTypeSource,
  fill: (stored) => {
    source.value = stored
  },
  values: () => source.value,
})
watch(name, () => {
  draft.drop()
  problems.value = []
  answered.value = null
  conflicts.value = []
})

const parsed = computed(() => blockDefinition(source.value))
const migration = computed(() => migrationOf(migrationSource.value))
watch([chosen, read], () => {
  answered.value = null
})
const affected = computed(() => answered.value ?? read.value?.affected ?? null)
const ready = computed(() => (affected.value === null ? [] : migratable(affected.value)))

function write(
  done: string,
  send: (changeset: string, shown: string, held: Held<StoredBlockType | null>) => Promise<Answer>,
) {
  const shown = name.value
  if (shown === null) return
  return saveDefinition({
    form: draft,
    reads: () => arrived(blockQuery.refetch()),
    revision: () => blockType.value?.revision ?? 0,
    title: m.value.blockTypes.newTitle(shown),
    done,
    send: (changeset, held) => send(changeset, shown, held),
    start: () => {
      problems.value = []
      conflicts.value = []
    },
    seen: (answer) => {
      answered.value = answer.affected ?? null
    },
    refusal: (answer) => {
      if (answer.outcome !== 'invalid') {
        return answer.outcome === 'blocked'
          ? m.value.blockTypes.blocked
          : m.value.blockTypes.notFound
      }
      problems.value = answer.problems ?? []
      return null
    },
  })
}

function save() {
  const definition = parsed.value
  if (definition === null) return
  return write(m.value.definition.saved, (changeset, shown, held) =>
    saveBlockType(api, changeset, shown, held, definition),
  )
}

function remove() {
  return write(m.value.definition.deleted, (changeset, shown, held) =>
    deleteBlockType(api, changeset, shown, held),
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
    failed(error)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Page :title="m.settings.sections.blocks" :description="m.blockTypes.help" :frozen="busy">
    <UAlert v-if="siteAlert" v-bind="siteAlert" variant="subtle" />
    <p v-else-if="site === null" class="text-muted">{{ m.common.loading }}</p>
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
        <UFormField :label="m.definition.changeset">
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
        <UAlert v-if="alert" v-bind="alert" variant="subtle" />
        <p v-if="read === null" v-show="!alert" class="text-muted">{{ m.common.loading }}</p>
        <template v-else>
          <UFormField
            :label="m.blockTypes.definition"
            :help="m.blockTypes.definitionHelp"
            :error="parsed === null ? m.blockTypes.notJson : undefined"
          >
            <UTextarea v-model="source" class="w-full font-mono" :rows="16" />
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
              :label="m.definition.save"
              icon="i-lucide-save"
              color="secondary"
              :loading="busy"
              :disabled="locked || parsed === null"
              @click="save"
            />
            <UButton
              v-if="blockType !== null"
              :label="m.definition.delete"
              icon="i-lucide-trash-2"
              color="error"
              variant="soft"
              :loading="busy"
              :disabled="locked"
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
          :disabled="locked || migration === null || ready.length === 0 || chosen === NEW_CHANGESET"
          @click="migrate"
        />
      </section>
    </div>
  </Page>
</template>
