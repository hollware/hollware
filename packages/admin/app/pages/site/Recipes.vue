<script setup lang="ts">
import LayoutPick from '../../components/LayoutPick.vue'
import Page from '../../components/Page.vue'
import { useQuery } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { useMessages } from '../../i18n/index.ts'
import type { Output } from '../../lib/api.ts'
import { useDefinitionPage } from '../../lib/definition-write.ts'
import { arrived, useDraft, type Draft, type Held } from '../../lib/draft.ts'
import { NEW_CHANGESET } from '../../lib/menus.ts'
import { useKept } from '../../lib/kept.ts'
import {
  deleteRecipe,
  readLayouts,
  readRecipe,
  recipeNodes,
  recipeSource,
  saveLayout,
  saveRecipe,
  validRecipeName,
  type CollectionLayout,
  type LayoutChoice,
  type StoredRecipe,
} from '../../lib/recipes.ts'
import { api } from '../../lib/session.ts'

type Answer = Output<'set_recipe'> | Output<'delete_recipe'> | Output<'set_layout'>

const m = useMessages()
const {
  busy,
  chosen,
  pick: pickChangeset,
  describe,
  write: saveDefinition,
  siteQuery,
  site,
  name,
  names,
  changesets,
  query: recipeQuery,
  read,
  stale,
  may,
  locked,
  alertFor,
  siteAlert,
  changesetsAlert,
  open: openRecipe,
} = useDefinitionPage({
  param: 'recipe',
  kind: 'recipes',
  scope: 'layouts:manage',
  read: (shown, changeset) => readRecipe(api, shown, changeset),
})
const recipe = computed(() => read.value?.recipe ?? null)
const newName = ref('')

function createRecipe() {
  if (!validRecipeName(newName.value)) return
  openRecipe(newName.value)
  newName.value = ''
}

const source = ref('[]')
const problems = ref<{ path: string; message: string; fix: string }[]>([])
const usedBy = ref<string[]>([])

const draft = useDraft({
  read: () => (read.value === null ? undefined : recipe.value),
  at: () => chosen.value,
  part: recipeSource,
  fill: (stored) => {
    source.value = stored
  },
  values: () => source.value,
})
watch(name, () => {
  draft.drop()
  problems.value = []
  usedBy.value = []
})

const parsed = computed(() => recipeNodes(source.value))

const kept = useKept(() => (site.value?.collections ?? []).map((one) => one.name))
const layoutsQuery = useQuery(() => ({
  key: ['layouts', chosen.value],
  query: () => readLayouts(api, chosen.value),
  enabled: chosen.value !== NEW_CHANGESET,
}))
const alert = alertFor(draft, () => {
  void recipeQuery.refetch()
  if (layoutsQuery.error.value !== null) void layoutsQuery.refetch()
})
function layoutOf(collection: string): CollectionLayout | null | undefined {
  if (site.value === null) return undefined
  const live =
    Object.entries(site.value.layouts ?? {}).find(([name]) => name === collection)?.[1] ?? null
  if (chosen.value === NEW_CHANGESET) return live
  const held = layoutsQuery.error.value === null ? layoutsQuery.data.value : undefined
  return held === undefined ? undefined : Object.hasOwn(held, collection) ? held[collection] : live
}

function write<Read>(
  form: Draft<Read>,
  reads: () => Promise<boolean>,
  revision: () => number,
  title: string,
  done: string,
  send: (changeset: string, held: Held<Read>) => Promise<Answer>,
) {
  return saveDefinition({
    form,
    reads,
    revision,
    title,
    done,
    send,
    start: () => {
      problems.value = []
      usedBy.value = []
    },
    refusal: (answer) => {
      if (answer.outcome === 'invalid') problems.value = answer.problems ?? []
      else if (answer.outcome === 'blocked') {
        usedBy.value = [...(answer.usedBy?.collections ?? []), ...(answer.usedBy?.entries ?? [])]
      } else return m.value.recipes.notFound
      return null
    },
  })
}

function writeRecipe(
  done: string,
  send: (changeset: string, shown: string, held: Held<StoredRecipe | null>) => Promise<Answer>,
) {
  const shown = name.value
  if (shown === null) return
  return write(
    draft,
    () => arrived(recipeQuery.refetch()),
    () => recipe.value?.revision ?? 0,
    m.value.recipes.newTitle(shown),
    done,
    (changeset, held) => send(changeset, shown, held),
  )
}

function save() {
  const nodes = parsed.value
  if (nodes === null) return
  return writeRecipe(m.value.definition.saved, (changeset, shown, held) =>
    saveRecipe(api, changeset, shown, held, nodes),
  )
}

function remove() {
  return writeRecipe(m.value.definition.deleted, (changeset, shown, held) =>
    deleteRecipe(api, changeset, shown, held),
  )
}

function writeLayout(
  collection: string,
  layout: Draft<CollectionLayout | null>,
  choice: LayoutChoice,
) {
  return write(
    layout,
    () =>
      arrived(
        siteQuery.refetch(),
        ...(chosen.value === NEW_CHANGESET ? [] : [layoutsQuery.refetch()]),
      ),
    () => layoutOf(collection)?.revision ?? 0,
    m.value.recipes.layoutTitle(collection),
    m.value.definition.saved,
    (changeset, held) => saveLayout(api, changeset, collection, held, choice),
  )
}
</script>

<template>
  <Page :title="m.settings.sections.recipes" :description="m.recipes.help" :frozen="busy">
    <UAlert v-if="siteAlert" v-bind="siteAlert" variant="subtle" />
    <p v-else-if="site === null" class="text-muted">{{ m.common.loading }}</p>
    <div v-if="site !== null" class="max-w-3xl space-y-6">
      <div class="flex flex-wrap items-end gap-3">
        <UFormField v-if="names.length > 0" :label="m.recipes.recipe">
          <USelect
            :model-value="name ?? undefined"
            :items="names"
            class="w-48 font-mono"
            @update:model-value="(value) => openRecipe(String(value))"
          />
        </UFormField>
        <form class="flex items-end gap-2" @submit.prevent="createRecipe">
          <UFormField :label="m.recipes.newName">
            <UInput
              v-model="newName"
              class="w-48 font-mono"
              :placeholder="m.recipes.namePlaceholder"
            />
          </UFormField>
          <UButton
            type="submit"
            :label="m.recipes.create"
            icon="i-lucide-plus"
            variant="soft"
            :disabled="!validRecipeName(newName)"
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
      <UAlert v-if="changesetsAlert" v-bind="changesetsAlert" variant="subtle" />

      <p v-if="name === null" class="text-sm text-muted">{{ m.recipes.noRecipes }}</p>
      <section v-else class="space-y-4" :aria-label="m.recipes.editing(name)">
        <h2 class="font-mono text-lg font-semibold">{{ m.recipes.editing(name) }}</h2>
        <UAlert v-if="alert" v-bind="alert" variant="subtle" />
        <p v-if="read === null" v-show="!alert" class="text-muted">{{ m.common.loading }}</p>
        <fieldset v-else :disabled="stale" class="min-w-0 space-y-4">
          <UFormField
            :label="m.recipes.nodes"
            :help="m.recipes.nodesHelp"
            :error="parsed === null ? m.recipes.notJson : undefined"
          >
            <UTextarea v-model="source" class="w-full font-mono" :rows="16" />
          </UFormField>
          <UAlert
            v-if="problems.length > 0"
            color="error"
            variant="subtle"
            :title="m.recipes.invalid"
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
          <UAlert
            v-if="usedBy.length > 0"
            color="warning"
            variant="subtle"
            :title="m.recipes.blocked"
            :description="usedBy.join(', ')"
          />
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
              v-if="recipe !== null"
              :label="m.definition.delete"
              icon="i-lucide-trash-2"
              color="error"
              variant="soft"
              :loading="busy"
              :disabled="locked"
              @click="remove"
            />
          </div>
        </fieldset>
      </section>

      <section class="space-y-3 border-t border-default pt-4" :aria-label="m.recipes.layouts">
        <h2 class="text-lg font-semibold">{{ m.recipes.layouts }}</h2>
        <p class="text-sm text-muted">{{ m.recipes.layoutsHelp }}</p>
        <UAlert
          v-if="layoutsQuery.error.value !== null"
          color="error"
          variant="subtle"
          :title="m.recipes.layoutsNotRead"
          :description="describe(layoutsQuery.error.value)"
          :actions="[{ label: m.pane.tryAgain, onClick: () => void layoutsQuery.refetch() }]"
        />
        <LayoutPick
          v-for="collection in kept.shown.value"
          :key="collection"
          :collection="collection"
          :layout="layoutOf(collection)"
          :at="chosen"
          :recipes="names"
          :busy="busy || layoutsQuery.asyncStatus.value === 'loading'"
          :locked="siteQuery.error.value !== null || !may()"
          @save="(layout, choice) => writeLayout(collection, layout, choice)"
          @typing="(on) => kept.typing(collection, on)"
        />
      </section>
    </div>
  </Page>
</template>
