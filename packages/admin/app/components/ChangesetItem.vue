<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import DiffView from './DiffView.vue'
import VerdictList from './VerdictList.vue'
import { ApiError } from '../lib/api.ts'
import { resolutionsOf, type ChangesetItemSummary } from '../lib/changesets.ts'
import { titleOf } from '../lib/entries.ts'
import { useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{ changeset: string; generation: number; item: ChangesetItemSummary }>()
const m = useMessages()
const toast = useToast()
const busy = ref(false)
const open = ref(false)

async function resolve(take: 'ours' | 'theirs') {
  const text = m.value.changesets
  busy.value = true
  try {
    const read = await api.call('get_changeset', {
      id: props.changeset,
      item: props.item.entry.id,
      conflicts: true,
    })
    const answer = await api.call('resolve_item', {
      id: props.changeset,
      item: props.item.entry.id,
      generation: read.changeset?.generation ?? props.generation,
      resolutions: resolutionsOf(read.items?.[0]?.conflicts ?? [], take),
    })
    if (answer.outcome === 'resolved') toast.add({ title: text.resolved, color: 'success' })
    else
      toast.add({
        title: text.notResolved,
        description: text.resolve[answer.outcome],
        color: 'warning',
      })
  } catch (error) {
    const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
    toast.add({ title: text.notResolved, description, color: 'error' })
  } finally {
    busy.value = false
  }
}
const wholeQuery = useQuery(() => ({
  ...operation('get_changeset', { id: props.changeset, item: props.item.entry.id }),
  enabled: open.value,
}))
const whole = computed(() => wholeQuery.data.value?.items?.[0] ?? null)
</script>

<template>
  <article :aria-label="titleOf(item.entry)" class="space-y-3 rounded-lg border border-default p-4">
    <div class="flex flex-wrap items-center gap-2">
      <h4 class="min-w-0 flex-1 truncate text-sm font-semibold">{{ titleOf(item.entry) }}</h4>
      <span class="font-mono text-xs text-muted">{{ item.entry.locale }}</span>
      <UBadge
        v-for="change in item.changes"
        :key="change"
        :label="m.changesets.change[change]"
        :color="change === 'unpublished' ? 'warning' : 'neutral'"
        variant="subtle"
        size="sm"
      />
      <UBadge
        v-if="item.checks !== null"
        :label="m.changesets.checks(item.checks.errors, item.checks.warnings)"
        :color="item.checks.errors > 0 ? 'error' : item.checks.warnings > 0 ? 'warning' : 'success'"
        variant="subtle"
        size="sm"
      />
    </div>
    <p v-if="item.movedFrom !== null" class="text-sm text-muted">
      {{ m.changesets.movedFrom(item.movedFrom) }}
    </p>
    <div v-if="item.stale" class="flex flex-wrap items-center gap-2">
      <UBadge :label="m.changesets.stale" color="warning" variant="subtle" size="sm" />
      <UButton
        :label="m.changesets.keepOurs"
        variant="soft"
        size="sm"
        :loading="busy"
        @click="resolve('ours')"
      />
      <UButton
        :label="m.changesets.takeTheirs"
        variant="soft"
        size="sm"
        :loading="busy"
        @click="resolve('theirs')"
      />
    </div>
    <UButton
      :label="open ? m.changesets.hideChanges : m.changesets.showChanges"
      :icon="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
      variant="ghost"
      size="sm"
      :aria-expanded="open"
      @click="open = !open"
    />
    <template v-if="open">
      <p v-if="whole === null" class="text-sm text-muted">{{ m.common.loading }}</p>
      <template v-else>
        <template v-if="whole.diff !== undefined && whole.diff !== ''">
          <p class="text-sm text-muted">{{ m.changesets.sides(whole.published != null) }}</p>
          <DiffView :original="whole.published ?? ''" :modified="whole.proposed ?? ''" />
        </template>
        <p v-else class="text-sm text-muted">{{ m.changesets.keepsMarkdown }}</p>
        <VerdictList :verdict="whole.verdict ?? null" />
      </template>
    </template>
  </article>
</template>
