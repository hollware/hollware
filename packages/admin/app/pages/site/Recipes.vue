<script setup lang="ts">
import LayoutPick from '../../components/LayoutPick.vue'
import Page from '../../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessages } from '../../i18n/index.ts'
import { ApiError, type Output } from '../../lib/api.ts'
import { arrived, useDraft, type Draft, type Held } from '../../lib/draft.ts'
import { menuNames, NEW_CHANGESET, saveToChangeset } from '../../lib/menus.ts'
import { operation } from '../../lib/queries.ts'
import { useKept } from '../../lib/kept.ts'
import { usePicked } from '../../lib/picked.ts'
import {
  deleteRecipe,
  readLayouts,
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
const toast = useToast()
const route = useRoute()
const router = useRouter()

const siteQuery = useQuery(operation('describe_site', {}))
const site = computed(() => siteQuery.data.value?.site ?? null)

const queried = (key: string) => {
  const value = route.query[key]
  return typeof value === 'string' && value !== '' ? value : null
}
const described = computed(() => site.value?.recipes ?? [])
const name = usePicked(() => queried('recipe'), described)
const names = computed(() => menuNames(described.value, name.value))
const chosen = computed(() => queried('changeset') ?? NEW_CHANGESET)

const openQuery = useQuery(operation('list_changesets', { status: 'open', limit: 100 }))
const changesets = computed(() => [
  { label: m.value.recipes.newChangeset, value: NEW_CHANGESET },
  ...(openQuery.data.value?.changesets ?? []).map((one) => ({ label: one.title, value: one.id })),
])

const recipeQuery = useQuery(() => ({
  ...operation(
    'get_recipe',
    chosen.value === NEW_CHANGESET
      ? { name: name.value ?? '' }
      : { name: name.value ?? '', changeset: chosen.value },
  ),
  enabled: name.value !== null,
}))
const read = computed(() => recipeQuery.data.value ?? null)
const recipe = computed(() => read.value?.recipe ?? null)

const source = ref('[]')
const problems = ref<{ path: string; message: string; fix: string }[]>([])
const usedBy = ref<string[]>([])
const busy = ref(false)
const newName = ref('')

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
function layoutOf(collection: string): CollectionLayout | null | undefined {
  if (site.value === null) return undefined
  const live =
    Object.entries(site.value.layouts ?? {}).find(([name]) => name === collection)?.[1] ?? null
  if (chosen.value === NEW_CHANGESET) return live
  const held = layoutsQuery.error.value === null ? layoutsQuery.data.value : undefined
  return held === undefined ? undefined : Object.hasOwn(held, collection) ? held[collection] : live
}

function pickChangeset(value: string) {
  return router.replace({
    query: { ...route.query, changeset: value === NEW_CHANGESET ? undefined : value },
  })
}

function openRecipe(value: string) {
  void router.replace({ query: { ...route.query, recipe: value } })
}

function createRecipe() {
  if (!validRecipeName(newName.value)) return
  openRecipe(newName.value)
  newName.value = ''
}

function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

function refused(description: string, reload: (() => Promise<void>) | null) {
  toast.add({
    title: m.value.recipes.notSaved,
    description,
    color: 'warning',
    ...(reload === null ? {} : { actions: [{ label: m.value.menus.reload, onClick: reload }] }),
  })
}

async function reading(reload: () => Promise<boolean>) {
  if (busy.value) return
  busy.value = true
  try {
    await reload()
  } finally {
    busy.value = false
  }
}

async function write<Read>(
  title: string,
  done: string,
  form: Draft<Read>,
  reads: () => Promise<boolean>,
  send: (changeset: string) => Promise<Answer>,
): Promise<void> {
  const asked = chosen.value
  busy.value = true
  problems.value = []
  usedBy.value = []
  try {
    const { changeset, answer } = await saveToChangeset(api, asked, title, send)
    if (asked !== changeset) await pickChangeset(changeset)
    if (answer.outcome === 'recorded' || answer.outcome === 'unchanged') {
      await form.reload(reads)
      toast.add({
        title: answer.outcome === 'unchanged' ? m.value.recipes.unchanged : done,
        color: 'success',
        actions: [
          {
            label: m.value.recipes.openChangeset,
            to: { path: '/changesets', query: { id: changeset } },
          },
        ],
      })
    } else if (answer.outcome === 'invalid') {
      problems.value = answer.problems ?? []
    } else if (answer.outcome === 'blocked') {
      usedBy.value = [...(answer.usedBy?.collections ?? []), ...(answer.usedBy?.entries ?? [])]
    } else {
      refused(
        answer.outcome === 'conflict'
          ? m.value.recipes.conflict(answer.currentRevision ?? 0)
          : m.value.recipes.notFound,
        answer.outcome === 'conflict' ? form.again(() => reading(() => form.reload(reads))) : null,
      )
    }
  } catch (error) {
    toast.add({ title: m.value.recipes.notSaved, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

async function writeRecipe(
  done: string,
  send: (
    changeset: string,
    shown: string,
    held: Held<StoredRecipe | null>,
  ) => Promise<Output<'set_recipe'> | Output<'delete_recipe'>>,
) {
  const shown = name.value
  if (shown === null) return
  const reads = () => arrived(recipeQuery.refetch())
  const held = draft.held()
  if (held === null) {
    return refused(
      m.value.recipes.conflict(recipe.value?.revision ?? 0),
      draft.again(() => reading(() => draft.reload(reads))),
    )
  }
  const title = m.value.recipes.newTitle(shown)
  await write(title, done, draft, reads, (changeset) => send(changeset, shown, held))
}

function save() {
  const nodes = parsed.value
  if (nodes === null) return
  return writeRecipe(m.value.recipes.saved, (changeset, shown, held) =>
    saveRecipe(api, changeset, shown, held, nodes),
  )
}

function remove() {
  return writeRecipe(m.value.recipes.deleted, (changeset, shown, held) =>
    deleteRecipe(api, changeset, shown, held),
  )
}

async function writeLayout(
  collection: string,
  layout: Draft<CollectionLayout | null>,
  choice: LayoutChoice,
) {
  const reads = () =>
    arrived(
      siteQuery.refetch(),
      ...(chosen.value === NEW_CHANGESET ? [] : [layoutsQuery.refetch()]),
    )
  const held = layout.held()
  if (held === null) {
    return refused(
      m.value.recipes.conflict(layoutOf(collection)?.revision ?? 0),
      layout.again(() => reading(() => layout.reload(reads))),
    )
  }
  const title = m.value.recipes.layoutTitle(collection)
  await write(title, m.value.recipes.saved, layout, reads, (changeset) =>
    saveLayout(api, changeset, collection, held, choice),
  )
}
</script>

<template>
  <Page :title="m.settings.sections.recipes" :description="m.recipes.help" :frozen="busy">
    <p v-if="site === null" class="text-muted">{{ m.common.loading }}</p>
    <div v-else class="max-w-3xl space-y-6">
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
        <UFormField :label="m.recipes.changeset">
          <USelect
            :model-value="chosen"
            :items="changesets"
            class="w-64"
            @update:model-value="(value) => pickChangeset(String(value))"
          />
        </UFormField>
      </div>

      <p v-if="name === null" class="text-sm text-muted">{{ m.recipes.noRecipes }}</p>
      <section v-else class="space-y-4" :aria-label="m.recipes.editing(name)">
        <h2 class="font-mono text-lg font-semibold">{{ m.recipes.editing(name) }}</h2>
        <p v-if="read === null" class="text-muted">{{ m.common.loading }}</p>
        <template v-else>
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
              :label="m.recipes.save"
              icon="i-lucide-save"
              color="secondary"
              :loading="busy"
              :disabled="parsed === null"
              @click="save"
            />
            <UButton
              v-if="recipe !== null"
              :label="m.recipes.delete"
              icon="i-lucide-trash-2"
              color="error"
              variant="soft"
              :loading="busy"
              @click="remove"
            />
          </div>
        </template>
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
        />
        <LayoutPick
          v-for="collection in kept.shown.value"
          :key="collection"
          :collection="collection"
          :layout="layoutOf(collection)"
          :at="chosen"
          :recipes="names"
          :busy="busy || layoutsQuery.asyncStatus.value === 'loading'"
          @save="(layout, choice) => writeLayout(collection, layout, choice)"
          @typing="(on) => kept.typing(collection, on)"
        />
      </section>
    </div>
  </Page>
</template>
