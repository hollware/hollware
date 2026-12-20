<script setup lang="ts">
import Page from './Page.vue'
import { ref, type ComputedRef, type Ref } from 'vue'
import { useMessages } from '../i18n/index.ts'
import type { alertOf } from '../lib/menus.ts'

type Alert = ReturnType<typeof alertOf>

const props = defineProps<{
  page: {
    readonly busy: Ref<boolean>
    readonly site: ComputedRef<unknown>
    readonly siteAlert: ComputedRef<Alert>
    readonly names: ComputedRef<string[]>
    readonly name: ComputedRef<string | null>
    readonly chosen: ComputedRef<string>
    readonly changesets: ComputedRef<{ label: string; value: string }[]>
    readonly changesetsAlert: ComputedRef<Alert>
    readonly stale: ComputedRef<boolean>
    readonly open: (name: string) => void
    readonly pick: (changeset: string) => unknown
  }
  title: string
  alert: Alert
  loaded: boolean
  label: string
  none: string
  text: {
    readonly help: string
    readonly newName: string
    readonly namePlaceholder: string
    readonly create: string
    readonly editing: (name: string) => string
  }
  valid: (name: string) => boolean
}>()
const {
  busy,
  site,
  siteAlert,
  names,
  name,
  chosen,
  changesets,
  changesetsAlert,
  stale,
  open,
  pick,
} = props.page

const m = useMessages()
const newName = ref('')

function create() {
  if (!props.valid(newName.value)) return
  open(newName.value)
  newName.value = ''
}
</script>

<template>
  <Page :title="title" :description="text.help" :frozen="busy">
    <UAlert v-if="siteAlert" v-bind="siteAlert" variant="subtle" />
    <p v-else-if="site === null" class="text-muted">{{ m.common.loading }}</p>
    <div v-if="site !== null" class="max-w-3xl space-y-6">
      <div class="flex flex-wrap items-end gap-3">
        <UFormField v-if="names.length > 0" :label="label">
          <USelect
            :model-value="name ?? undefined"
            :items="names"
            class="w-48 font-mono"
            @update:model-value="(value) => open(String(value))"
          />
        </UFormField>
        <form class="flex items-end gap-2" @submit.prevent="create">
          <UFormField :label="text.newName">
            <UInput v-model="newName" class="w-48 font-mono" :placeholder="text.namePlaceholder" />
          </UFormField>
          <UButton
            type="submit"
            :label="text.create"
            icon="i-lucide-plus"
            variant="soft"
            :disabled="!valid(newName)"
          />
        </form>
        <UFormField :label="m.definition.changeset">
          <USelect
            :model-value="chosen"
            :items="changesets"
            class="w-64"
            @update:model-value="(value) => void pick(String(value))"
          />
        </UFormField>
      </div>
      <UAlert v-if="changesetsAlert" v-bind="changesetsAlert" variant="subtle" />

      <p v-if="name === null" class="text-sm text-muted">{{ none }}</p>
      <section v-else class="space-y-4" :aria-label="text.editing(name)">
        <h2 class="font-mono text-lg font-semibold">{{ text.editing(name) }}</h2>
        <UAlert v-if="alert" v-bind="alert" variant="subtle" />
        <p v-if="!loaded" v-show="!alert" class="text-muted">{{ m.common.loading }}</p>
        <fieldset v-else :disabled="stale" class="min-w-0 space-y-4">
          <slot />
        </fieldset>
      </section>
      <slot name="after" />
    </div>
  </Page>
</template>
