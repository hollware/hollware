<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import ChangesetConflicts from './ChangesetConflicts.vue'
import DiffView from './DiffView.vue'
import VerdictList from './VerdictList.vue'
import { itemAt, readKey, type ChangesetItemSummary } from '../lib/changesets.ts'
import { titleOf } from '../lib/entries.ts'
import { useMessages } from '../i18n/index.ts'
import { operation } from '../lib/queries.ts'

const props = defineProps<{ changeset: string; at: string; item: ChangesetItemSummary }>()
const emit = defineEmits<{ moved: [] }>()
const m = useMessages()
const open = ref(false)
const settling = ref(false)
const porting = ref(false)
const wholeQuery = useQuery(() => {
  const read = operation('get_changeset', { id: props.changeset, item: props.item.entry.id })
  return { ...read, key: [...read.key, props.at], enabled: open.value }
})
const whole = computed(() => itemAt(wholeQuery.data.value, props.at))
watch(
  () => wholeQuery.data.value,
  (answer) => {
    if (answer !== undefined && readKey(answer) !== props.at) emit('moved')
  },
)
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
      <UBadge
        v-if="item.sinceApproval !== undefined"
        :label="m.changesets.sinceApproval[item.sinceApproval]"
        :color="item.sinceApproval === 'same' ? 'neutral' : 'warning'"
        variant="outline"
        size="sm"
      />
    </div>
    <p v-if="item.movedFrom !== null" class="text-sm text-muted">
      {{ m.changesets.movedFrom(item.movedFrom) }}
    </p>
    <div v-if="item.stale && item.port === undefined" class="flex flex-wrap items-center gap-2">
      <UBadge :label="m.changesets.stale" color="warning" variant="subtle" size="sm" />
      <UButton
        :label="settling ? m.changesets.hideSettle : m.changesets.settle"
        icon="i-lucide-git-merge"
        variant="soft"
        size="sm"
        :aria-expanded="settling"
        @click="settling = !settling"
      />
    </div>
    <ChangesetConflicts
      v-if="item.stale && item.port === undefined && settling"
      :changeset="changeset"
      :item="item.entry.id"
      :title="titleOf(item.entry)"
    />
    <div v-if="item.port !== undefined" class="flex flex-wrap items-center gap-2">
      <UBadge :label="m.changesets.port.waits" color="warning" variant="subtle" size="sm" />
      <span class="text-xs text-muted">
        {{ m.changesets.port.from(item.port.from.contentVersion ?? item.port.from.collection) }}
      </span>
      <UButton
        :label="porting ? m.changesets.hideSettle : m.changesets.settle"
        icon="i-lucide-git-merge"
        variant="soft"
        size="sm"
        :aria-expanded="porting"
        @click="porting = !porting"
      />
    </div>
    <ChangesetConflicts
      v-if="item.port !== undefined && porting"
      port
      :changeset="changeset"
      :item="item.entry.id"
      :title="titleOf(item.entry)"
    />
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
        <template v-if="whole.sinceApproval === 'changed'">
          <h5 class="text-sm font-semibold">{{ m.changesets.sinceApproval.changed }}</h5>
          <template
            v-if="whole.approved !== null && whole.approved !== undefined && whole.proposed != null"
          >
            <p class="text-sm text-muted">{{ m.changesets.sinceSides }}</p>
            <DiffView :original="whole.approved" :modified="whole.proposed" />
          </template>
          <p v-else-if="whole.proposed != null" class="text-sm text-muted">
            {{ m.changesets.approvedNowEdits }}
          </p>
          <p v-else class="text-sm text-muted">{{ m.changesets.approvedKeptSite }}</p>
        </template>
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
