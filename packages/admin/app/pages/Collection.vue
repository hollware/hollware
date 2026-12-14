<script setup lang="ts">
import Page from '../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { computed, ref, toRaw, watch } from 'vue'
import { useRouter } from 'vue-router'
import ContentVersions from '../components/ContentVersions.vue'
import RuleEditor from '../components/RuleEditor.vue'
import StructureDialogs from '../components/StructureDialogs.vue'
import { AUTOMATIC_KINDS, collectionDefinitionData, REFERENCE_KEYS } from '@hollware/core'
import type { Output } from '../lib/api.ts'
import { familyOf } from '../lib/content-versions.ts'
import { cleanParams } from '../lib/params.ts'
import {
  automaticChoices,
  automaticOf,
  bodyData,
  bodySettings,
  fieldsFromSchema,
  indexable,
  mergeChoices,
  newField,
  problemsOf,
  referable,
  schemaFromFields,
  type BodySettings,
  type BuilderField,
  type BuilderKind,
  type BuilderSchema,
} from '../lib/schema-builder.ts'
import { useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'
import { useStructureChange } from '../lib/structure.ts'

const props = defineProps<{ name: string }>()

type Structure = Output<'get_structure'>
type Collection = Structure['definition']['collections'][string]

const toast = useToast()
const m = useMessages()
const router = useRouter()
const structureQuery = useQuery(operation('get_structure', {}))
const structure = computed(() => structureQuery.data.value ?? null)
const filled = ref<{ name: string; version: number; snapshot: string } | null>(null)
const builder = ref<BuilderSchema | null>(null)
const collection = ref<Collection | null>(null)
const components = ref('')
const removeOpen = ref(false)
const opened = ref(new Set<BuilderField>())

const KIND_ORDER: readonly BuilderKind[] = [
  'text',
  'date',
  'datetime',
  'choice',
  'list',
  'number',
  'integer',
  'switch',
  'image',
  'other',
]
const KINDS = computed(() =>
  KIND_ORDER.map((value) => ({ label: m.value.collection.kinds[value], value })),
)
const componentsData = collectionDefinitionData.shape.components

const BOUNDED: readonly BuilderKind[] = ['text', 'list', 'number', 'integer']

const snapshot = () => JSON.stringify([collection.value, builder.value, components.value])
const dirty = computed(() => filled.value !== null && snapshot() !== filled.value.snapshot)
const missing = computed(() => filled.value !== null && collection.value === null)

function fill(read: Structure | undefined, force: boolean) {
  if (read === undefined) return
  const current = filled.value
  if (!force && current?.name === props.name && (dirty.value || current.version === read.version))
    return
  const found = read.definition.collections[props.name]
  collection.value = found === undefined ? null : structuredClone(toRaw(found))
  builder.value = found === undefined ? null : fieldsFromSchema(found.schema)
  components.value = found === undefined ? '' : JSON.stringify(found.components, null, 2)
  filled.value = { name: props.name, version: read.version, snapshot: snapshot() }
}
watch(
  () => [structureQuery.data.value, props.name] as const,
  ([read]) => fill(read, false),
  { immediate: true },
)

async function load() {
  fill((await structureQuery.refetch()).data, true)
}

const fieldKeys = computed(() => (builder.value?.fields ?? []).map((field) => field.key))
const NONE = computed(() => m.value.common.none)
const optionalFields = computed(() => [NONE.value, ...fieldKeys.value])
const formProblems = computed(() => [
  ...problemsOf(builder.value?.fields ?? [], m.value.collection.problems),
  ...(componentsValue() === undefined ? [m.value.collection.notJson] : []),
])

function componentsValue(): Collection['components'] | undefined {
  try {
    const value: unknown = JSON.parse(components.value || '{}')
    return componentsData.safeParse(value).data
  } catch {
    return undefined
  }
}

function addField() {
  const used = new Set(fieldKeys.value)
  let index = 1
  while (used.has(`field${index}`)) index += 1
  builder.value?.fields.push(newField(`field${index}`, 'text'))
}
function move(index: number, by: -1 | 1) {
  const fields = builder.value?.fields
  if (fields === undefined) return
  const [field] = fields.splice(index, 1)
  if (field !== undefined) fields.splice(index + by, 0, field)
}
function setAutomatic(key: string, value: string) {
  const current = collection.value
  if (current === null) return
  const { [key]: _gone, ...rest } = current.automaticFields
  const kind = AUTOMATIC_KINDS.find((one) => one === value)
  current.automaticFields = kind === undefined ? rest : { ...rest, [key]: kind }
}

function toggleSettings(field: BuilderField) {
  if (opened.value.has(field)) opened.value.delete(field)
  else opened.value.add(field)
}

function mergeItems(field: BuilderField) {
  return mergeChoices(field.kind, field.settings.merge).map((rule) => ({
    label: m.value.collection.mergeRules[rule],
    value: rule,
  }))
}

const collectionNames = computed(() => Object.keys(structure.value?.definition.collections ?? {}))
const REFERENCE_ITEMS = computed(() =>
  REFERENCE_KEYS.map((key) => ({ label: m.value.collection.referenceKeys[key], value: key })),
)

function setReference(field: BuilderField, value: string) {
  field.settings.reference =
    value === NONE.value ? null : { collection: value, by: field.settings.reference?.by ?? 'slug' }
}

const LEVELS: readonly number[] = [1, 2, 3, 4, 5, 6]
const body = computed(() => bodySettings(collection.value?.body ?? null))

function setBody(next: Partial<BodySettings>) {
  if (collection.value !== null) collection.value.body = bodyData({ ...body.value, ...next })
}

function addRule() {
  collection.value?.rules.push({ rule: 'field-length', severity: 'warning', params: {} })
}

const change = useStructureChange(async (answer) => {
  toast.add({
    title:
      answer.outcome === 'updated' ? m.value.common.savedApplies : m.value.common.nothingChanged,
    color: 'success',
  })
  await load()
})

function edited(): Collection | null {
  if (collection.value === null || builder.value === null) return null
  const parsedComponents = componentsValue()
  if (parsedComponents === undefined) return null
  const automaticFields = automaticOf(builder.value.fields, collection.value.automaticFields)
  return {
    ...collection.value,
    schema: schemaFromFields({
      ...builder.value,
      fields: builder.value.fields.map((field) =>
        automaticFields[field.key] === undefined ? field : { ...field, required: false },
      ),
    }),
    automaticFields,
    components: parsedComponents,
    rules: collection.value.rules.map((rule) => ({ ...rule, params: cleanParams(rule.params) })),
  }
}

async function save() {
  const next = edited()
  const version = filled.value?.version
  if (next === null || version === undefined) return
  await change.run((confirm) =>
    api.call('set_collection', { version, name: props.name, collection: next, confirm }),
  )
}

const versionKey = ref('1.x')
const versioned = computed(
  () => structure.value?.definition.contentVersions[familyOf(props.name)] !== undefined,
)

async function enableVersions() {
  await change.run(() =>
    api.call('enable_content_versions', { collection: props.name, key: versionKey.value }),
  )
}

async function remove() {
  removeOpen.value = false
  const version = filled.value?.version
  if (version === undefined) return
  await change.run(async (confirm) => {
    const answer = await api.call('set_collection', {
      version,
      name: props.name,
      collection: null,
      confirm,
    })
    if (answer.outcome === 'updated') await router.push('/settings/collections')
    return answer
  })
}
</script>

<template>
  <Page :title="name" :description="m.collection.description">
    <template v-if="collection !== null" #actions>
      <UButton
        :label="m.common.remove"
        color="error"
        variant="outline"
        :loading="change.busy.value"
        @click="removeOpen = true"
      />
      <UButton
        :label="m.common.save"
        :loading="change.busy.value"
        :disabled="formProblems.length > 0"
        @click="save"
      />
    </template>
    <p v-if="missing" class="text-muted">{{ m.collection.missing(name) }}</p>
    <div
      v-else-if="collection !== null && builder !== null && structure !== null"
      class="space-y-8"
    >
      <StructureDialogs
        :impact="change.impact.value"
        :problems="change.problems.value"
        :conflict="change.conflict.value"
        :failure="change.failure.value"
        @confirm="change.confirmPending"
        @cancel="change.cancel"
        @reload="load"
      />
      <UAlert v-if="formProblems.length > 0" color="warning" :title="m.collection.fixToSave">
        <template #description>
          <ul class="mt-1 list-disc pl-5">
            <li v-for="problem in formProblems" :key="problem">{{ problem }}</li>
          </ul>
        </template>
      </UAlert>

      <section aria-labelledby="fields" class="space-y-3">
        <div class="flex items-center justify-between">
          <h2 id="fields" class="font-semibold">{{ m.collection.fields }}</h2>
          <UButton
            :label="m.collection.addField"
            icon="i-lucide-plus"
            variant="outline"
            size="sm"
            @click="addField"
          />
        </div>
        <div class="divide-y divide-default rounded-lg border border-default">
          <div
            v-for="(field, index) in builder.fields"
            :key="index"
            class="grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_10rem_auto]"
          >
            <div class="grid min-w-0 gap-3 sm:grid-cols-2">
              <UFormField :label="m.common.name">
                <UInput v-model="field.key" class="w-full font-mono" />
              </UFormField>
              <UFormField :label="m.collection.fieldDescription">
                <UInput v-model="field.description" class="w-full" />
              </UFormField>
              <template v-if="BOUNDED.includes(field.kind)">
                <UFormField
                  :label="
                    field.kind === 'text'
                      ? m.collection.fewestCharacters
                      : field.kind === 'list'
                        ? m.collection.fewestItems
                        : m.collection.least
                  "
                >
                  <UInputNumber
                    :model-value="field.min ?? undefined"
                    class="w-full"
                    @update:model-value="field.min = $event ?? null"
                  />
                </UFormField>
                <UFormField
                  :label="
                    field.kind === 'text'
                      ? m.collection.mostCharacters
                      : field.kind === 'list'
                        ? m.collection.mostItems
                        : m.collection.most
                  "
                >
                  <UInputNumber
                    :model-value="field.max ?? undefined"
                    class="w-full"
                    @update:model-value="field.max = $event ?? null"
                  />
                </UFormField>
              </template>
              <UFormField
                v-if="field.kind === 'choice'"
                :label="m.collection.values"
                class="sm:col-span-2"
              >
                <UInputTags v-model="field.options" class="w-full" />
              </UFormField>
              <div class="sm:col-span-2">
                <UButton
                  :label="m.collection.settings(field.key)"
                  :icon="opened.has(field) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  :aria-expanded="opened.has(field)"
                  @click="toggleSettings(field)"
                />
                <div v-if="opened.has(field)" class="mt-3 grid gap-3 sm:grid-cols-2">
                  <UFormField :label="m.collection.merge" :help="m.collection.mergeHelp">
                    <USelect
                      v-model="field.settings.merge"
                      :items="mergeItems(field)"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField
                    v-if="referable(field.kind) || field.settings.reference !== null"
                    :label="m.collection.reference"
                    :help="m.collection.referenceHelp"
                  >
                    <USelect
                      :model-value="field.settings.reference?.collection ?? NONE"
                      :items="[NONE, ...collectionNames]"
                      class="w-full"
                      @update:model-value="setReference(field, String($event))"
                    />
                  </UFormField>
                  <UFormField
                    v-if="field.settings.reference !== null"
                    :label="m.collection.referenceBy"
                  >
                    <USelect
                      v-model="field.settings.reference.by"
                      :items="REFERENCE_ITEMS"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField
                    v-if="indexable(field.kind) || field.settings.index"
                    :help="m.collection.indexHelp"
                  >
                    <USwitch v-model="field.settings.index" :label="m.collection.index" />
                  </UFormField>
                </div>
              </div>
            </div>
            <div class="space-y-3">
              <UFormField :label="m.collection.kind">
                <USelect v-model="field.kind" :items="KINDS" class="w-full" />
              </UFormField>
              <UFormField
                v-if="automaticChoices(field.kind).length > 0 && collection !== null"
                :label="m.collection.automatic"
                :help="m.collection.automaticHelp"
              >
                <USelect
                  :model-value="collection.automaticFields[field.key] ?? NONE"
                  :items="[
                    { label: m.collection.byHand, value: NONE },
                    ...automaticChoices(field.kind).map((value) => ({
                      label: m.collection.automaticKinds[value],
                      value,
                    })),
                  ]"
                  class="w-full"
                  @update:model-value="setAutomatic(field.key, String($event))"
                />
              </UFormField>
              <USwitch
                v-if="collection?.automaticFields[field.key] === undefined"
                v-model="field.required"
                :label="m.collection.required"
              />
            </div>
            <div class="flex items-start gap-1">
              <UButton
                icon="i-lucide-arrow-up"
                variant="ghost"
                size="sm"
                :disabled="index === 0"
                :aria-label="m.collection.moveUp(field.key)"
                @click="move(index, -1)"
              />
              <UButton
                icon="i-lucide-arrow-down"
                variant="ghost"
                size="sm"
                :disabled="index === builder.fields.length - 1"
                :aria-label="m.collection.moveDown(field.key)"
                @click="move(index, 1)"
              />
              <UButton
                icon="i-lucide-trash-2"
                color="error"
                variant="ghost"
                size="sm"
                :aria-label="m.collection.removeField(field.key)"
                @click="builder.fields.splice(index, 1)"
              />
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="routes" class="space-y-3">
        <h2 id="routes" class="font-semibold">{{ m.collection.pages }}</h2>
        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField
            v-for="locale in structure.definition.locales"
            :key="locale"
            :label="m.collection.pathIn(locale)"
            :help="m.collection.pathHelp"
          >
            <UInput
              :model-value="collection.routes[locale] ?? ''"
              class="w-full font-mono"
              @update:model-value="
                collection.routes = { ...collection.routes, [locale]: String($event) }
              "
            />
          </UFormField>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <UFormField
            :label="m.collection.translationsShare"
            :help="m.collection.translationsShareHelp"
          >
            <USelect
              :model-value="collection.translationGroupField ?? NONE"
              :items="optionalFields"
              class="w-full"
              @update:model-value="
                collection.translationGroupField = $event === NONE ? null : String($event)
              "
            />
          </UFormField>
          <UFormField :label="m.collection.tags" :help="m.collection.tagsHelp">
            <USelect
              :model-value="collection.tagsField ?? NONE"
              :items="optionalFields"
              class="w-full"
              @update:model-value="collection.tagsField = $event === NONE ? null : String($event)"
            />
          </UFormField>
          <UFormField :label="m.collection.newestFirst" :help="m.collection.newestFirstHelp">
            <USelect
              :model-value="collection.sortByField ?? NONE"
              :items="optionalFields"
              class="w-full"
              @update:model-value="collection.sortByField = $event === NONE ? null : String($event)"
            />
          </UFormField>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <UFormField
            :label="m.collection.nesting"
            :help="m.collection.nestingHelp"
            class="sm:col-span-2"
          >
            <USwitch
              :model-value="collection.nesting !== null"
              :label="m.collection.nesting"
              @update:model-value="collection.nesting = $event ? { maxDepth: 3 } : null"
            />
          </UFormField>
          <UFormField
            v-if="collection.nesting !== null"
            :label="m.collection.maxDepth"
            :help="m.collection.maxDepthHelp"
          >
            <UInputNumber
              :model-value="collection.nesting.maxDepth"
              :min="2"
              :max="10"
              class="w-full"
              @update:model-value="collection.nesting = { maxDepth: Number($event ?? 3) }"
            />
          </UFormField>
        </div>
      </section>

      <section v-if="!collection.singleton" aria-labelledby="versions" class="space-y-3">
        <h2 id="versions" class="font-semibold">{{ m.collection.versions }}</h2>
        <p class="text-sm text-muted">{{ m.collection.versionsHelp }}</p>
        <ContentVersions
          v-if="versioned"
          :collection="name"
          :content-versions="structure.definition.contentVersions"
        />
        <div v-else class="flex items-end gap-3">
          <UFormField :label="m.collection.versionKey">
            <UInput v-model="versionKey" class="font-mono" />
          </UFormField>
          <UButton
            :label="m.collection.enableVersions"
            variant="outline"
            :loading="change.busy.value"
            :disabled="dirty"
            @click="enableVersions"
          />
        </div>
      </section>

      <section aria-labelledby="body-sections" class="space-y-3">
        <h2 id="body-sections" class="font-semibold">{{ m.collection.body }}</h2>
        <p class="text-sm text-muted">{{ m.collection.bodyNote }}</p>
        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField :label="m.collection.split" :help="m.collection.splitHelp">
            <USelect
              :model-value="body.split"
              :items="
                LEVELS.map((level) => ({ label: m.collection.headingLevel(level), value: level }))
              "
              class="w-full"
              @update:model-value="setBody({ split: Number($event) })"
            />
          </UFormField>
          <UFormField
            :label="m.collection.requiredHeadings"
            :help="m.collection.requiredHeadingsHelp"
          >
            <UInputTags
              :model-value="[...body.required]"
              class="w-full"
              @update:model-value="setBody({ required: $event.map(String) })"
            />
          </UFormField>
        </div>
      </section>

      <section aria-labelledby="rules" class="space-y-3">
        <div class="flex items-center justify-between">
          <h2 id="rules" class="font-semibold">{{ m.collection.rules }}</h2>
          <UButton
            :label="m.collection.addRule"
            icon="i-lucide-plus"
            variant="outline"
            size="sm"
            @click="addRule"
          />
        </div>
        <p class="text-sm text-muted">
          {{ m.collection.rulesNote }}
        </p>
        <p v-if="collection.rules.length === 0" class="text-sm text-muted">
          {{ m.collection.noRules }}
        </p>
        <RuleEditor
          v-for="(rule, index) in collection.rules"
          :key="index"
          :rule="rule"
          :catalog="structure.catalog"
          :fields="fieldKeys"
          @update:rule="collection.rules[index] = $event"
          @remove="collection.rules.splice(index, 1)"
        />
      </section>

      <section aria-labelledby="guide" class="space-y-3">
        <h2 id="guide" class="font-semibold">{{ m.collection.forWriters }}</h2>
        <UFormField :label="m.collection.styleGuide" :help="m.collection.styleGuideHelp">
          <UTextarea
            :model-value="collection.styleGuide ?? ''"
            :rows="4"
            autoresize
            class="w-full"
            @update:model-value="collection.styleGuide = $event === '' ? null : String($event)"
          />
        </UFormField>
        <UFormField :label="m.collection.components" :help="m.collection.componentsHelp">
          <UTextarea v-model="components" :rows="6" autoresize class="w-full font-mono text-xs" />
        </UFormField>
      </section>

      <UModal v-model:open="removeOpen" :title="m.collection.removeTitle(name)">
        <template #body>
          <p>{{ m.collection.removeBody }}</p>
        </template>
        <template #footer>
          <UButton :label="m.common.keepIt" variant="ghost" @click="removeOpen = false" />
          <UButton :label="m.common.remove" color="error" @click="remove" />
        </template>
      </UModal>
    </div>
    <p v-else class="text-muted">{{ m.common.loading }}</p>
  </Page>
</template>
