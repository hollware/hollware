<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import DiffView from './DiffView.vue'
import { ApiError } from '../lib/api.ts'
import type { ItemConflict } from '../lib/changesets.ts'
import {
  choicesFrom,
  orderText,
  picksOf,
  placeText,
  plainText,
  sectionTitle,
  settle,
  textOf,
  unitKey,
  valueText,
  type UnitPick,
  type Side,
} from '../lib/conflicts.ts'
import { forget, heldFor, keptPicks, picked, settlementKey } from '../lib/settlements.ts'
import { useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{ changeset: string; item: string; title: string; port?: boolean }>()
const m = useMessages()
const toast = useToast()
const busy = ref(false)
const notice = ref<{ readonly text: string; readonly reload: boolean } | null>(null)
const readQuery = useQuery(() =>
  operation('get_changeset', {
    id: props.changeset,
    item: props.item,
    conflicts: props.port !== true,
  }),
)
const conflicts = computed(() => {
  const read = readQuery.data.value?.items?.[0]
  return (props.port === true ? read?.port?.conflicts : read?.conflicts) ?? []
})
const texts_ = computed(() => {
  const text = m.value.changesets
  return props.port === true
    ? {
        settling: text.port.settling(props.title),
        help: text.port.help,
        side: text.port.side,
        changedHere: text.port.changedHere,
        changedThere: text.port.changedThere,
      }
    : {
        settling: text.settling(props.title),
        help: text.settleHelp,
        side: text.side,
        changedHere: text.changedHere,
        changedThere: text.changedThere,
      }
})
const generation = computed(() => readQuery.data.value?.changeset?.generation ?? null)
const key = computed(() => settlementKey(props.changeset, props.item, props.port === true))
const kept = computed(() => keptPicks(heldFor(key.value), conflicts.value))
const settlement = computed(() =>
  settle(conflicts.value, choicesFrom(kept.value.picks, kept.value.texts)),
)
const left = computed(() => settlement.value.missing.length + settlement.value.invalid.length)
const SIDES = ['base', 'ours', 'theirs'] as const

function unitName(conflict: ItemConflict): string {
  const unit = m.value.changesets.unit
  if (conflict.kind === 'field') return unit.field(conflict.field ?? '')
  if (conflict.kind === 'section') return unit.section(sectionTitle(conflict))
  if (conflict.kind === 'dependency') return unit.dependency(conflict.target?.slug ?? '')
  return unit[conflict.kind]
}

function shownValue(conflict: ItemConflict, side: (typeof SIDES)[number]): string {
  const value = conflict[side]
  const text =
    conflict.kind === 'place'
      ? placeText(value)
      : conflict.kind === 'order'
        ? orderText(value)
        : valueText(value)
  return text === null || text === '' ? m.value.changesets.nothing : text
}

function options(conflict: ItemConflict) {
  const take = m.value.changesets.take
  return picksOf(conflict).map((pick) => ({
    value: pick,
    label: conflict.kind === 'dependency' ? take.keep : take[pick],
  }))
}

function choose(conflict: ItemConflict, pick: UnitPick) {
  picked(key.value, conflict, pick)
}

function write(conflict: ItemConflict, text: string) {
  picked(key.value, conflict, 'edit', text)
}

function fill(take: Side) {
  for (const conflict of conflicts.value) {
    picked(key.value, conflict, conflict.kind === 'dependency' ? 'ours' : take)
  }
}

function invalid(conflict: ItemConflict): string | undefined {
  return settlement.value.invalid.includes(unitKey(conflict))
    ? m.value.changesets.notJson
    : undefined
}

async function reload() {
  notice.value = null
  await readQuery.refetch()
}

async function submit() {
  const text = m.value.changesets
  if (generation.value === null || left.value > 0) return
  busy.value = true
  notice.value = null
  try {
    await readQuery.refetch(true)
    const at = generation.value
    if (at === null || left.value > 0) {
      notice.value = { text: text.resolve.conflict, reload: true }
      return
    }
    const answer = await api.call('resolve_item', {
      id: props.changeset,
      item: props.item,
      generation: at,
      resolutions: [...settlement.value.resolutions],
    })
    if (answer.outcome === 'resolved') {
      forget(key.value)
      toast.add({ title: text.resolved, color: 'success' })
    } else {
      notice.value = { text: text.resolve[answer.outcome], reload: answer.outcome === 'conflict' }
    }
  } catch (error) {
    const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
    toast.add({ title: text.notResolved, description, color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="space-y-4 rounded-md bg-elevated/50 p-3" :aria-label="texts_.settling">
    <h5 class="text-sm font-semibold">{{ texts_.settling }}</h5>
    <p class="text-sm text-muted">{{ texts_.help }}</p>
    <p v-if="readQuery.data.value === undefined" class="text-sm text-muted">
      {{ m.common.loading }}
    </p>
    <p v-else-if="conflicts.length === 0" class="text-sm text-muted">
      {{ m.changesets.noConflicts }}
    </p>
    <template v-else>
      <div class="flex flex-wrap gap-2">
        <UButton :label="m.changesets.allOurs" variant="ghost" size="sm" @click="fill('ours')" />
        <UButton
          :label="m.changesets.allTheirs"
          variant="ghost"
          size="sm"
          @click="fill('theirs')"
        />
      </div>
      <fieldset
        v-for="conflict in conflicts"
        :key="unitKey(conflict)"
        class="space-y-3 rounded-md border border-default p-3"
      >
        <legend class="px-1 text-sm font-semibold">{{ unitName(conflict) }}</legend>
        <template v-if="conflict.kind === 'section'">
          <p class="text-xs text-muted">{{ texts_.changedHere }}</p>
          <DiffView
            :original="textOf(conflict, 'base')"
            :modified="textOf(conflict, 'ours')"
            :original-label="texts_.side.base"
            :modified-label="texts_.side.ours"
          />
          <p class="text-xs text-muted">{{ texts_.changedThere }}</p>
          <DiffView
            :original="textOf(conflict, 'base')"
            :modified="textOf(conflict, 'theirs')"
            :original-label="texts_.side.base"
            :modified-label="texts_.side.theirs"
          />
        </template>
        <p v-else-if="conflict.kind === 'dependency'" class="text-sm">
          {{
            conflict.reason === 'moved'
              ? m.changesets.dependencyMoved(conflict.path ?? '')
              : m.changesets.dependencyGone
          }}
        </p>
        <dl v-else class="grid gap-2 sm:grid-cols-3">
          <div v-for="side in SIDES" :key="side" class="min-w-0 space-y-1">
            <dt class="text-xs text-muted">{{ texts_.side[side] }}</dt>
            <dd class="font-mono text-sm break-words whitespace-pre-wrap">
              {{ shownValue(conflict, side) }}
            </dd>
          </div>
        </dl>
        <URadioGroup
          :model-value="kept.picks[unitKey(conflict)]"
          :items="options(conflict)"
          :legend="m.changesets.whatStays"
          orientation="horizontal"
          @update:model-value="(pick) => choose(conflict, pick as UnitPick)"
        />
        <UFormField
          v-if="kept.picks[unitKey(conflict)] === 'edit'"
          :label="conflict.kind === 'section' ? m.changesets.editSection : m.changesets.editField"
          :help="
            conflict.kind === 'section'
              ? m.changesets.editSectionHelp
              : plainText(conflict)
                ? m.changesets.editFieldHelp
                : m.changesets.editJsonHelp
          "
          :error="invalid(conflict)"
        >
          <UTextarea
            :model-value="kept.texts[unitKey(conflict)]"
            @update:model-value="(text) => write(conflict, String(text))"
            class="w-full font-mono"
            :rows="conflict.kind === 'section' ? 8 : 3"
            autoresize
          />
        </UFormField>
      </fieldset>
      <p class="text-sm" aria-live="polite">{{ m.changesets.left(left) }}</p>
      <UAlert
        v-if="notice !== null"
        role="alert"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        :title="notice.text"
        :actions="
          notice.reload
            ? [{ label: m.changesets.readAgain, variant: 'outline', onClick: () => void reload() }]
            : []
        "
      />
      <UButton
        :label="m.changesets.settleIt"
        icon="i-lucide-check"
        :disabled="left > 0 || generation === null"
        :loading="busy"
        @click="submit"
      />
    </template>
  </section>
</template>
