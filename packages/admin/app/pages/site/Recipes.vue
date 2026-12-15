<script setup lang="ts">
import Page from '../../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessages } from '../../i18n/index.ts'
import { ApiError, type Output } from '../../lib/api.ts'
import { menuNames, NEW_CHANGESET, saveToChangeset } from '../../lib/menus.ts'
import { operation } from '../../lib/queries.ts'
import {
  deleteRecipe,
  recipeNodes,
  recipeSource,
  saveLayout,
  saveRecipe,
  validRecipeName,
} from '../../lib/recipes.ts'
import { api } from '../../lib/session.ts'

type Answer = Output<'set_recipe'> | Output<'delete_recipe'> | Output<'set_layout'>

const NONE = '-'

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
const names = computed(() => menuNames(site.value?.recipes ?? [], queried('recipe')))
const name = computed(() => queried('recipe') ?? names.value[0] ?? null)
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
const edited = ref(false)
const problems = ref<{ path: string; message: string; fix: string }[]>([])
const usedBy = ref<string[]>([])
const busy = ref(false)
const newName = ref('')

watch(name, () => {
  edited.value = false
  problems.value = []
  usedBy.value = []
})
watch(
  [read, edited],
  ([now, changed]) => {
    if (!changed && now !== null) source.value = recipeSource(now.recipe ?? null)
  },
  { immediate: true },
)

const parsed = computed(() => recipeNodes(source.value))

const collections = computed(() => (site.value?.collections ?? []).map((one) => one.name))
const layouts = computed(() => site.value?.layouts ?? {})
const picked = ref<Record<string, { default: string; field: string }>>({})
watch(
  layouts,
  (now) => {
    picked.value = Object.fromEntries(
      collections.value.map((collection) => [
        collection,
        { default: now[collection]?.default ?? NONE, field: now[collection]?.field ?? '' },
      ]),
    )
  },
  { immediate: true },
)
const recipeChoices = computed(() => [
  { label: m.value.recipes.none, value: NONE },
  ...(site.value?.recipes ?? []).map((one) => ({ label: one, value: one })),
])

function pickChangeset(value: string) {
  void router.replace({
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

async function write(title: string, done: string, send: (changeset: string) => Promise<Answer>) {
  busy.value = true
  problems.value = []
  usedBy.value = []
  try {
    const { changeset, answer } = await saveToChangeset(api, chosen.value, title, send)
    if (chosen.value !== changeset) pickChangeset(changeset)
    if (answer.outcome === 'recorded' || answer.outcome === 'unchanged') {
      edited.value = false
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
      toast.add({
        title: m.value.recipes.notSaved,
        description:
          answer.outcome === 'conflict'
            ? m.value.recipes.conflict(answer.currentRevision ?? 0)
            : m.value.recipes.notFound,
        color: 'warning',
      })
    }
  } catch (error) {
    toast.add({ title: m.value.recipes.notSaved, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

function save() {
  const shown = name.value
  const nodes = parsed.value
  if (shown === null || nodes === null) return
  return write(m.value.recipes.newTitle(shown), m.value.recipes.saved, (changeset) =>
    saveRecipe(api, changeset, shown, recipe.value, nodes),
  )
}

function remove() {
  const shown = name.value
  const stored = recipe.value
  if (shown === null || stored === null) return
  return write(m.value.recipes.newTitle(shown), m.value.recipes.deleted, (changeset) =>
    deleteRecipe(api, changeset, shown, stored),
  )
}

function saveLayoutOf(collection: string) {
  const choice = picked.value[collection]
  if (choice === undefined) return
  return write(m.value.recipes.layoutTitle(collection), m.value.recipes.saved, (changeset) =>
    saveLayout(api, changeset, collection, layouts.value[collection], {
      default: choice.default === NONE ? null : choice.default,
      field: choice.field,
    }),
  )
}
</script>

<template>
  <Page :title="m.settings.sections.recipes" :description="m.recipes.help">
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
        <div
          v-for="collection in collections"
          :key="collection"
          class="flex flex-wrap items-end gap-2"
        >
          <span class="w-32 font-mono text-sm">{{ collection }}</span>
          <template v-if="picked[collection]">
            <UFormField :label="m.recipes.default">
              <USelect v-model="picked[collection].default" :items="recipeChoices" class="w-40" />
            </UFormField>
            <UFormField :label="m.recipes.field">
              <UInput v-model="picked[collection].field" class="w-40 font-mono" />
            </UFormField>
          </template>
          <UButton
            :label="m.recipes.saveLayout"
            icon="i-lucide-save"
            variant="soft"
            :loading="busy"
            @click="saveLayoutOf(collection)"
          />
        </div>
      </section>
    </div>
  </Page>
</template>
