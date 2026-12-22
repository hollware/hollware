<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMessages } from '../i18n/index.ts'
import { useDraft, type Draft } from '../lib/draft.ts'
import { useTypedOver } from '../lib/kept.ts'
import {
  layoutChoice,
  type CollectionLayout,
  type LayoutChoice,
  type LayoutRead,
} from '../lib/recipes.ts'

const NONE = '-'

const props = defineProps<{
  collection: string
  layout: CollectionLayout | null | undefined
  state: LayoutRead<CollectionLayout>['state']
  at: string
  recipes: readonly string[]
  busy: boolean
  locked: boolean
}>()
const emit = defineEmits<{
  save: [draft: Draft<CollectionLayout | null>, choice: LayoutChoice]
  typing: [on: boolean]
}>()

const m = useMessages()
const recipe = ref(NONE)
const field = ref('')
const choice = (): LayoutChoice => ({
  default: recipe.value === NONE ? null : recipe.value,
  field: field.value,
})
const draft = useDraft<CollectionLayout | null, LayoutChoice>({
  read: () => props.layout,
  at: () => props.at,
  part: layoutChoice,
  fill: (stored) => {
    recipe.value = stored.default ?? NONE
    field.value = stored.field
  },
  values: choice,
})
const typed = useTypedOver(
  () => props.layout,
  (layout) => {
    const stored = layoutChoice(layout)
    return recipe.value !== (stored.default ?? NONE) || field.value !== stored.field
  },
)
watch(typed, (on) => emit('typing', on))
const choices = computed(() => [
  { label: m.value.recipes.none, value: NONE },
  ...[...new Set([...props.recipes, recipe.value])]
    .filter((one) => one !== NONE)
    .map((one) => ({ label: one, value: one })),
])
</script>

<template>
  <div
    role="group"
    :aria-label="m.recipes.layoutTitle(collection)"
    class="flex flex-wrap items-end gap-2"
  >
    <span class="w-32 font-mono text-sm">{{ collection }}</span>
    <UFormField :label="m.recipes.default">
      <USelect v-model="recipe" :items="choices" class="w-40" :disabled="layout === undefined" />
    </UFormField>
    <UFormField :label="m.recipes.field">
      <UInput v-model="field" class="w-40 font-mono" :disabled="layout === undefined" />
    </UFormField>
    <UButton
      :label="m.recipes.saveLayout"
      icon="i-lucide-save"
      variant="soft"
      :loading="busy"
      :disabled="state !== 'held' || locked"
      @click="emit('save', draft, choice())"
    />
    <p v-if="state === 'reading'" class="text-sm text-muted">{{ m.recipes.layoutReading }}</p>
    <p v-else-if="state === 'unread'" class="text-sm text-error">{{ m.recipes.layoutsNotRead }}</p>
    <UAlert
      v-if="layout?.over !== undefined"
      color="warning"
      variant="subtle"
      :title="m.recipes.layoutMoved"
      :description="m.recipes.layoutOver(layout.over.default, layout.over.field)"
    />
  </div>
</template>
