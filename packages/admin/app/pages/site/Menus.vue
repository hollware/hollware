<script setup lang="ts">
import Page from '../../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { refDebounced } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessages } from '../../i18n/index.ts'
import { ApiError, type Output } from '../../lib/api.ts'
import { arrived, useDraft, type Held } from '../../lib/draft.ts'
import {
  addRow,
  deleteMenu,
  indentRow,
  labelMissing,
  linkKind,
  menuItems,
  menuNames,
  menuRows,
  moveRowDown,
  moveRowUp,
  NEW_CHANGESET,
  outdentRow,
  removeRow,
  saveMenu,
  saveToChangeset,
  validMenuName,
  type LinkKind,
  type MenuLink,
  type MenuRow,
  type StoredMenu,
} from '../../lib/menus.ts'
import { operation } from '../../lib/queries.ts'
import { usePicked } from '../../lib/picked.ts'
import { api } from '../../lib/session.ts'

type Problem = NonNullable<Output<'set_menu'>['problems']>[number]

const m = useMessages()
const toast = useToast()
const route = useRoute()
const router = useRouter()

const siteQuery = useQuery(operation('describe_site', {}))
const site = computed(() => siteQuery.data.value?.site ?? null)
const locales = computed(() => site.value?.locales ?? [])
const defaultLocale = computed(() => site.value?.defaultLocale ?? '')

const queried = (key: string) => {
  const value = route.query[key]
  return typeof value === 'string' && value !== '' ? value : null
}
const described = computed(() => site.value?.menus ?? [])
const name = usePicked(() => queried('menu'), described)
const names = computed(() => menuNames(described.value, name.value))
const chosen = computed(() => queried('changeset') ?? NEW_CHANGESET)

const openQuery = useQuery(operation('list_changesets', { status: 'open', limit: 100 }))
const changesets = computed(() => [
  { label: m.value.menus.newChangeset, value: NEW_CHANGESET },
  ...(openQuery.data.value?.changesets ?? []).map((one) => ({ label: one.title, value: one.id })),
])

const menuQuery = useQuery(() => ({
  ...operation(
    'get_menu',
    chosen.value === NEW_CHANGESET
      ? { name: name.value ?? '' }
      : { name: name.value ?? '', changeset: chosen.value },
  ),
  enabled: name.value !== null,
}))
const read = computed(() => menuQuery.data.value ?? null)
const menu = computed(() => read.value?.menu ?? null)

const rows = ref<MenuRow[]>([])
const problems = ref<Problem[]>([])
const busy = ref(false)
const fresh = ref(0)
const newName = ref('')

const draft = useDraft({
  read: () => (read.value === null ? undefined : menu.value),
  at: () => chosen.value,
  part: menuRows,
  fill: (stored) => {
    rows.value = stored
  },
  values: () => rows.value,
})
watch(name, () => {
  draft.drop()
  problems.value = []
})

const entryNames = ref(new Map<string, string>())
watch(read, (now) => {
  const known = new Map(entryNames.value)
  for (const item of now?.resolved ?? []) {
    if (item.entry !== undefined) known.set(item.entry.id, item.label)
  }
  entryNames.value = known
})

function change(next: MenuRow[] | null) {
  if (next === null) return
  rows.value = next
}

function patch(index: number, part: Partial<MenuRow>) {
  change(rows.value.map((row, at) => (at === index ? { ...row, ...part } : row)))
}

function setLabel(index: number, locale: string, text: string) {
  const row = rows.value[index]
  if (row !== undefined) patch(index, { label: { ...row.label, [locale]: text } })
}

function add() {
  fresh.value += 1
  change(addRow(rows.value, `new-${String(fresh.value)}`))
}

const KIND_LINK: Readonly<Record<Exclude<LinkKind, 'entry'>, MenuLink | null>> = {
  path: { path: '/' },
  url: { url: 'https://' },
  none: null,
}

const kinds = computed(() =>
  (['entry', 'path', 'url', 'none'] as const).map((value) => ({
    value,
    label: m.value.menus.kind[value],
  })),
)

function setKind(index: number, kind: LinkKind) {
  const row = rows.value[index]
  if (row === undefined || linkKind(row.link) === kind) return
  if (kind === 'entry') findFor(index)
  else patch(index, { link: KIND_LINK[kind] })
}

function rowLabel(row: MenuRow): string {
  const own = row.label[defaultLocale.value]?.trim() ?? ''
  if (own !== '') return own
  if (row.link !== null && 'entry' in row.link) {
    return entryNames.value.get(row.link.entry) ?? row.link.entry
  }
  return m.value.menus.untitled
}

const picking = ref<number | null>(null)
const pickOpen = computed({
  get: () => picking.value !== null,
  set: (open: boolean) => {
    if (!open) picking.value = null
  },
})
const words = ref('')
const term = refDebounced(
  computed(() => words.value.trim()),
  250,
)
const foundQuery = useQuery(() => ({
  ...operation('search', { query: term.value, limit: 10 }),
  enabled: picking.value !== null && term.value.length >= 2,
}))
const found = computed(() =>
  term.value.length >= 2 ? (foundQuery.data.value?.results ?? []) : null,
)

function findFor(index: number) {
  words.value = ''
  picking.value = index
}

function pick(entry: { id: string; frontmatter: Record<string, unknown>; slugPath: string }) {
  const index = picking.value
  if (index === null) return
  const title = typeof entry.frontmatter['title'] === 'string' ? entry.frontmatter['title'] : ''
  entryNames.value = new Map(entryNames.value).set(entry.id, title || entry.slugPath)
  patch(index, { link: { entry: entry.id } })
  picking.value = null
}

function pickChangeset(value: string) {
  return router.replace({
    query: { ...route.query, changeset: value === NEW_CHANGESET ? undefined : value },
  })
}

function openMenu(value: string) {
  void router.replace({ query: { ...route.query, menu: value } })
}

function createMenu() {
  if (!validMenuName(newName.value)) return
  openMenu(newName.value)
  newName.value = ''
}

function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

async function retry() {
  if (!busy.value) await reload()
}

async function reload() {
  busy.value = true
  try {
    return await draft.reload(() => arrived(menuQuery.refetch()))
  } finally {
    busy.value = false
  }
}

function conflict(revision: number) {
  toast.add({
    title: m.value.menus.notSaved,
    description: m.value.menus.conflict(revision),
    color: 'warning',
    actions: [{ label: m.value.menus.reload, onClick: draft.again(retry) }],
  })
}

async function write(
  done: string,
  send: (
    changeset: string,
    shown: string,
    held: Held<StoredMenu | null>,
  ) => Promise<Output<'set_menu'> | Output<'delete_menu'>>,
) {
  const shown = name.value
  if (shown === null) return
  const held = draft.held()
  if (held === null) return conflict(menu.value?.revision ?? 0)
  const asked = chosen.value
  busy.value = true
  problems.value = []
  try {
    const { changeset, answer } = await saveToChangeset(
      api,
      asked,
      m.value.menus.newTitle(shown),
      (changeset) => send(changeset, shown, held),
    )
    if (asked !== changeset) await pickChangeset(changeset)
    if (answer.outcome === 'recorded' || answer.outcome === 'unchanged') {
      await reload()
      toast.add({
        title: answer.outcome === 'unchanged' ? m.value.menus.unchanged : done,
        color: 'success',
        actions: [
          {
            label: m.value.menus.openChangeset,
            to: { path: '/changesets', query: { id: changeset } },
          },
        ],
      })
    } else if (answer.outcome === 'conflict') {
      conflict(answer.currentRevision ?? 0)
    } else if (answer.outcome === 'invalid') {
      problems.value = answer.problems ?? []
    } else {
      toast.add({
        title: m.value.menus.notSaved,
        description: m.value.menus.notFound,
        color: 'warning',
      })
    }
  } catch (error) {
    toast.add({ title: m.value.menus.notSaved, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

function save() {
  const items = menuItems(rows.value)
  return write(m.value.menus.saved, (changeset, shown, held) =>
    saveMenu(api, changeset, shown, held, items),
  )
}

function remove() {
  return write(m.value.menus.deleted, (changeset, shown, held) =>
    deleteMenu(api, changeset, shown, held),
  )
}
</script>

<template>
  <Page :title="m.settings.sections.menus" :description="m.menus.help" :frozen="busy">
    <p v-if="site === null" class="text-muted">{{ m.common.loading }}</p>
    <div v-else class="max-w-3xl space-y-6">
      <div class="flex flex-wrap items-end gap-3">
        <UFormField v-if="names.length > 0" :label="m.menus.menu">
          <USelect
            :model-value="name ?? undefined"
            :items="names"
            class="w-48 font-mono"
            @update:model-value="(value) => openMenu(String(value))"
          />
        </UFormField>
        <form class="flex items-end gap-2" @submit.prevent="createMenu">
          <UFormField :label="m.menus.newName">
            <UInput
              v-model="newName"
              class="w-48 font-mono"
              :placeholder="m.menus.namePlaceholder"
            />
          </UFormField>
          <UButton
            type="submit"
            :label="m.menus.create"
            icon="i-lucide-plus"
            variant="soft"
            :disabled="!validMenuName(newName)"
          />
        </form>
      </div>

      <p v-if="name === null" class="text-sm text-muted">{{ m.menus.noMenus }}</p>
      <section v-else class="space-y-4" :aria-label="m.menus.editing(name)">
        <h2 class="font-mono text-lg font-semibold">{{ m.menus.editing(name) }}</h2>
        <p v-if="read === null" class="text-muted">{{ m.common.loading }}</p>
        <template v-else>
          <p v-if="rows.length === 0" class="text-sm text-muted">{{ m.menus.noItems }}</p>
          <ol v-else class="space-y-2" :aria-label="m.menus.items">
            <li
              v-for="(row, index) in rows"
              :key="row.key"
              class="space-y-2 rounded-lg border border-default p-3"
              :style="{ marginInlineStart: `${row.depth * 1.5}rem` }"
              :aria-label="m.menus.item(index + 1, rowLabel(row))"
            >
              <div class="flex flex-wrap items-center gap-1">
                <span class="min-w-0 flex-1 truncate text-sm font-medium">{{ rowLabel(row) }}</span>
                <UButton
                  icon="i-lucide-arrow-up"
                  variant="ghost"
                  size="xs"
                  :aria-label="m.menus.up"
                  :disabled="moveRowUp(rows, index) === null"
                  @click="change(moveRowUp(rows, index))"
                />
                <UButton
                  icon="i-lucide-arrow-down"
                  variant="ghost"
                  size="xs"
                  :aria-label="m.menus.down"
                  :disabled="moveRowDown(rows, index) === null"
                  @click="change(moveRowDown(rows, index))"
                />
                <UButton
                  icon="i-lucide-indent-decrease"
                  variant="ghost"
                  size="xs"
                  :aria-label="m.menus.outdent"
                  :disabled="outdentRow(rows, index) === null"
                  @click="change(outdentRow(rows, index))"
                />
                <UButton
                  icon="i-lucide-indent-increase"
                  variant="ghost"
                  size="xs"
                  :aria-label="m.menus.indent"
                  :disabled="indentRow(rows, index) === null"
                  @click="change(indentRow(rows, index))"
                />
                <UButton
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  size="xs"
                  :aria-label="m.menus.remove"
                  @click="change(removeRow(rows, index))"
                />
              </div>
              <div class="grid gap-2 sm:grid-cols-2">
                <UFormField
                  v-for="locale in locales"
                  :key="locale"
                  :label="m.menus.label(locale)"
                  :error="
                    locale === defaultLocale && labelMissing(row, defaultLocale)
                      ? m.menus.labelMissing(locale)
                      : undefined
                  "
                  :help="linkKind(row.link) === 'entry' ? m.menus.titleFallback : undefined"
                >
                  <UInput
                    :model-value="row.label[locale] ?? ''"
                    class="w-full"
                    @update:model-value="(text) => setLabel(index, locale, String(text))"
                  />
                </UFormField>
              </div>
              <div class="flex flex-wrap items-end gap-2">
                <UFormField :label="m.menus.link">
                  <USelect
                    :model-value="linkKind(row.link)"
                    :items="kinds"
                    class="w-44"
                    @update:model-value="(kind) => setKind(index, kind as LinkKind)"
                  />
                </UFormField>
                <template v-if="row.link !== null && 'entry' in row.link">
                  <span class="text-sm">{{
                    m.menus.linksTo(entryNames.get(row.link.entry) ?? row.link.entry)
                  }}</span>
                  <UButton
                    :label="m.menus.changeEntry"
                    icon="i-lucide-search"
                    variant="ghost"
                    size="sm"
                    @click="findFor(index)"
                  />
                </template>
                <UFormField
                  v-else-if="row.link !== null && 'path' in row.link"
                  :label="m.menus.path"
                  class="min-w-48 flex-1"
                >
                  <UInput
                    :model-value="row.link.path"
                    class="w-full font-mono"
                    :placeholder="m.menus.pathPlaceholder"
                    @update:model-value="(path) => patch(index, { link: { path: String(path) } })"
                  />
                </UFormField>
                <UFormField
                  v-else-if="row.link !== null && 'url' in row.link"
                  :label="m.menus.url"
                  class="min-w-48 flex-1"
                >
                  <UInput
                    :model-value="row.link.url"
                    class="w-full font-mono"
                    :placeholder="m.menus.urlPlaceholder"
                    @update:model-value="(url) => patch(index, { link: { url: String(url) } })"
                  />
                </UFormField>
              </div>
            </li>
          </ol>
          <UButton :label="m.menus.add" icon="i-lucide-plus" variant="soft" @click="add" />

          <UAlert
            v-if="problems.length > 0"
            color="error"
            variant="subtle"
            :title="m.menus.invalid"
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

          <div class="flex flex-wrap items-end gap-3 border-t border-default pt-4">
            <UFormField :label="m.menus.changeset">
              <USelect
                :model-value="chosen"
                :items="changesets"
                class="w-64"
                @update:model-value="(value) => pickChangeset(String(value))"
              />
            </UFormField>
            <UButton
              :label="m.menus.save"
              icon="i-lucide-save"
              color="secondary"
              :loading="busy"
              @click="save"
            />
            <UButton
              v-if="menu !== null"
              :label="m.menus.delete"
              icon="i-lucide-trash-2"
              color="error"
              variant="soft"
              :loading="busy"
              @click="remove"
            />
          </div>
        </template>
      </section>
    </div>

    <UModal v-model:open="pickOpen" :title="m.menus.findEntry">
      <template #body>
        <div class="space-y-3">
          <UFormField :label="m.menus.words" :help="m.menus.wordsHelp">
            <UInput v-model="words" class="w-full" autofocus />
          </UFormField>
          <p v-if="found !== null && found.length === 0" class="text-sm text-muted">
            {{ m.menus.nothingFound }}
          </p>
          <ul v-else-if="found !== null" class="space-y-1">
            <li v-for="result in found" :key="result.entry.id">
              <UButton
                :label="
                  m.menus.pick(
                    String(result.entry.frontmatter['title'] ?? result.entry.slugPath),
                    `${result.entry.collection}/${result.entry.locale}/${result.entry.slugPath}`,
                  )
                "
                variant="ghost"
                class="w-full"
                @click="pick(result.entry)"
              />
            </li>
          </ul>
        </div>
      </template>
    </UModal>
  </Page>
</template>
