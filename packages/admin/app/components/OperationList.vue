<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import { useToast } from '@nuxt/ui/composables'
import { useInfiniteQuery, useQuery, useQueryCache } from '@pinia/colada'
import { computed, ref } from 'vue'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { claimedModel } from '../lib/activity.ts'
import { ApiError, type Output } from '../lib/api.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'
import DataTable from './DataTable.vue'

type Row = Output<'list_operations'>['operations'][number] & Record<string, unknown>

const props = defineProps<{ names: ReadonlyMap<string, string | null> }>()

const PAGE = 50

const m = useMessages()
const toast = useToast()
const cache = useQueryCache()
const columns = computed<TableColumn<Row>[]>(() => [
  { accessorKey: 'createdAt', header: m.value.activity.columns.when },
  { id: 'who', header: m.value.activity.columns.who },
  { accessorKey: 'name', header: m.value.activity.columns.action },
  { id: 'run', header: m.value.activity.operations.run },
  { id: 'onBehalfOf', header: m.value.activity.operations.onBehalfOf },
  { id: 'model', header: m.value.activity.operations.model },
  { id: 'state', header: m.value.activity.columns.outcome },
  { id: 'detail', header: '' },
])

const listQuery = useInfiniteQuery({
  key: ['op', 'list_operations', { limit: PAGE }],
  query: ({ pageParam }: { pageParam: string | null }) =>
    api.call('list_operations', {
      limit: PAGE,
      ...(pageParam === null ? {} : { cursor: pageParam }),
    }),
  initialPageParam: null as string | null,
  getNextPageParam: (page: Output<'list_operations'>) => page.nextCursor,
})
const rows = computed(
  () => (listQuery.data.value?.pages.flatMap((page) => page.operations) ?? []) as Row[],
)

const chosen = ref<string | null>(null)
const detailOpen = computed({
  get: () => chosen.value !== null,
  set: (value: boolean) => {
    if (!value) chosen.value = null
  },
})
const detailQuery = useQuery(() => ({
  ...operation('get_operation', { id: chosen.value ?? '' }),
  enabled: chosen.value !== null,
}))
const detail = computed(
  () =>
    (detailQuery.data.value?.outcome === 'ok' ? detailQuery.data.value.operation : null) ?? null,
)

const cancelling = ref(false)

async function cancel(id: string) {
  cancelling.value = true
  try {
    const answer = await api.call('cancel_operation', { id })
    toast.add({
      title:
        answer.outcome === 'cancelling'
          ? m.value.activity.operations.cancelling
          : m.value.activity.operations.notCancelled,
      color: answer.outcome === 'cancelling' ? 'success' : 'warning',
    })
    await cache.invalidateQueries({ key: ['op', 'get_operation'] })
    await cache.invalidateQueries({ key: ['op', 'list_operations'] })
  } catch (error) {
    toast.add({
      title: m.value.activity.operations.notCancelled,
      description: error instanceof ApiError ? `${error.message} ${error.fix}` : String(error),
      color: 'error',
    })
  } finally {
    cancelling.value = false
  }
}

const stateColor = {
  running: 'info',
  succeeded: 'success',
  refused: 'warning',
  failed: 'error',
} as const
const actionLabel = (name: string) =>
  (m.value.activity.actions as Record<string, string>)[name] ?? name
const json = (value: unknown) => JSON.stringify(value, null, 2)
const nameOf = (id: string) => props.names.get(id) ?? id
</script>

<template>
  <section class="space-y-3">
    <p class="text-sm text-muted">{{ m.activity.operations.intro }}</p>
    <DataTable
      :data="rows"
      :columns="columns"
      :empty="m.activity.operations.empty"
      :loading="listQuery.isLoading.value"
      :page-size="1000"
    >
      <template #createdAt-cell="{ row }">
        <span class="whitespace-nowrap">{{ formatDateTime(row.original.createdAt) }}</span>
      </template>
      <template #who-cell="{ row }">
        {{ nameOf(row.original.actor) }}
        <span v-if="row.original.agent !== null" class="block text-xs break-all text-muted">
          {{ m.activity.via(row.original.agent) }}
        </span>
      </template>
      <template #name-cell="{ row }">
        {{ actionLabel(row.original.name) }}
      </template>
      <template #run-cell="{ row }">
        <span class="font-mono text-xs break-all">{{ row.original.run ?? '' }}</span>
      </template>
      <template #onBehalfOf-cell="{ row }">
        {{ row.original.onBehalfOf === null ? '' : nameOf(row.original.onBehalfOf) }}
      </template>
      <template #model-cell="{ row }">
        <template v-if="claimedModel(row.original.claims) !== null">
          <span class="break-all">{{ claimedModel(row.original.claims)?.model }}</span>
          <span class="block text-xs text-muted">{{ m.activity.operations.claimed }}</span>
        </template>
      </template>
      <template #state-cell="{ row }">
        <UBadge
          :label="m.activity.operations.states[row.original.state]"
          :color="stateColor[row.original.state]"
          variant="subtle"
        />
      </template>
      <template #detail-cell="{ row }">
        <div class="text-right">
          <UButton
            icon="i-lucide-chevron-right"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="m.activity.showDetail(actionLabel(row.original.name))"
            @click="chosen = row.original.id"
          />
        </div>
      </template>
    </DataTable>
    <div v-if="listQuery.hasNextPage.value" class="flex justify-center">
      <UButton
        :label="m.activity.loadMore"
        color="neutral"
        variant="outline"
        :loading="listQuery.isLoading.value"
        @click="listQuery.loadNextPage()"
      />
    </div>
    <UModal
      v-model:open="detailOpen"
      :title="detail === null ? m.activity.operations.title : actionLabel(detail.name)"
    >
      <template #body>
        <dl v-if="detail !== null" class="space-y-3 text-sm">
          <div>
            <dt class="font-semibold">{{ m.activity.operations.key }}</dt>
            <dd class="font-mono text-xs break-all">{{ detail.key }}</dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.run }}</dt>
            <dd class="font-mono text-xs break-all">{{ detail.run ?? m.activity.none }}</dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.parent }}</dt>
            <dd class="font-mono text-xs break-all">{{ detail.parent ?? m.activity.none }}</dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.agent }}</dt>
            <dd class="break-all">{{ detail.agent ?? m.activity.none }}</dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.onBehalfOf }}</dt>
            <dd>
              {{ detail.onBehalfOf === null ? m.activity.none : nameOf(detail.onBehalfOf) }}
            </dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.model }}</dt>
            <dd v-if="claimedModel(detail.claims) === null">{{ m.activity.none }}</dd>
            <dd v-else class="break-all">
              {{ claimedModel(detail.claims)?.model }}
              <span class="block text-xs text-muted">
                {{ m.activity.operations.claimedBy(claimedModel(detail.claims)?.issuer ?? '') }}
              </span>
            </dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.inputDigest }}</dt>
            <dd class="font-mono text-xs break-all">{{ detail.inputDigest ?? m.activity.none }}</dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.resultDigest }}</dt>
            <dd class="font-mono text-xs break-all">
              {{ detail.resultDigest ?? m.activity.none }}
            </dd>
          </div>
          <div v-if="detail.progress !== undefined">
            <dt class="font-semibold">{{ m.activity.operations.progress }}</dt>
            <dd>
              {{
                m.activity.operations.progressOf(
                  detail.progress.phase,
                  detail.progress.done,
                  detail.progress.total,
                )
              }}
              <span v-if="detail.progress.retries > 0" class="block text-xs text-muted">
                {{ m.activity.operations.retries(detail.progress.retries) }}
              </span>
              <span
                v-if="detail.progress.cancelRequestedAt !== null"
                class="block text-xs text-muted"
              >
                {{ m.activity.operations.cancelAsked }}
              </span>
              <UButton
                v-if="
                  detail.progress.job === 'running' && detail.progress.cancelRequestedAt === null
                "
                class="mt-2"
                :label="m.activity.operations.cancel"
                color="error"
                variant="outline"
                size="xs"
                :loading="cancelling"
                @click="cancel(detail.id)"
              />
            </dd>
          </div>
          <div>
            <dt class="font-semibold">{{ m.activity.operations.answer }}</dt>
            <dd>
              <pre
                tabindex="0"
                role="region"
                :aria-label="m.activity.operations.answer"
                class="max-h-96 overflow-auto font-mono text-xs"
                >{{
                  detail.withheld === true
                    ? m.activity.operations.withheld
                    : detail.answer === null
                      ? m.activity.none
                      : json(detail.answer)
                }}</pre>
            </dd>
          </div>
        </dl>
      </template>
    </UModal>
  </section>
</template>
