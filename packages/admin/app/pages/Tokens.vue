<script setup lang="ts">
import type { DataColumn } from '../lib/data-table.ts'
import DataTable from '../components/DataTable.vue'
import Page from '../components/Page.vue'
import { sortable } from '../lib/columns.ts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { useClipboard } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { describe } from '../lib/api.ts'
import { formatDate, useMessages } from '../i18n/index.ts'
import { runAll, countOutcomes } from '../lib/bulk.ts'
import { useBulkReport } from '../lib/bulk-report.ts'
import { admin } from '../lib/queries.ts'
import { api } from '../lib/session.ts'
import {
  chooseScope,
  grantedBy,
  refusalOf,
  scopeGroups,
  scopesFor,
  tokenRequest,
  tokenState,
  type TokenRefusal,
} from '../lib/tokens.ts'
import type { AgentMember } from '../lib/agents.ts'
import { PERSONAL_TOKEN_TTL_DAYS } from '@hollware/core'

type Token = {
  id: string
  kind: 'personal' | 'read'
  label: string
  scopes: string[]
  user: string | null
  userKind: 'person' | 'agent' | null
  expiresAt: string | null
  revokedAt: string | null
  refused: boolean
  refusal: TokenRefusal | null
  lastUsedAt: string | null
  createdAt: string
}

const m = useMessages()
const columns = computed<DataColumn<Token>[]>(() => [
  { accessorKey: 'label', header: sortable(m.value.tokens.columns.label) },
  { accessorKey: 'kind', header: sortable(m.value.tokens.columns.kind) },
  { accessorKey: 'user', header: sortable(m.value.tokens.columns.person) },
  { accessorKey: 'scopes', header: m.value.tokens.columns.scopes },
  { accessorKey: 'expiresAt', header: sortable(m.value.tokens.columns.expires) },
  { accessorKey: 'lastUsedAt', header: sortable(m.value.tokens.columns.lastUsed) },
  { id: 'actions', header: '' },
])

const toast = useToast()
const route = useRoute()
const tokensQuery = useQuery(admin<{ tokens: Token[] }>('tokens'))
const tokens = computed(() => tokensQuery.data.value?.tokens ?? [])
const agentsQuery = useQuery(admin<{ agents: AgentMember[] }>('agents'))
const agents = computed(() => agentsQuery.data.value?.agents ?? [])
const failure = computed(() =>
  tokensQuery.error.value === null ? null : describe(tokensQuery.error.value),
)
const label = ref('')
const chosen = ref<string[]>(['content:read', 'content:write'])
const days = ref<number | undefined>(undefined)
const until = ref('')
const never = ref(false)
const read = ref(false)
const member = ref(typeof route.query['member'] === 'string' ? route.query['member'] : '')
const secret = ref<string | null>(null)
const busy = ref(false)

const owners = computed(() => [
  { label: m.value.tokens.forMe, value: '' },
  ...agents.value.map((agent) => ({ label: m.value.tokens.forAgent(agent.name), value: agent.id })),
])
const scopes = computed(() => scopeGroups(member.value))

watch(member, (chosenMember) => {
  if (chosenMember !== '') read.value = false
  chosen.value = chosen.value.filter((scope) => scopesFor(chosenMember).includes(scope))
})

function toggle(scope: string, on: boolean) {
  chosen.value = chooseScope(chosen.value, scope, on)
}

const granted = computed(() => grantedBy(chosen.value))

async function make() {
  busy.value = true
  try {
    const made = await api.admin<{ secret: string }>(
      'tokens',
      tokenRequest({
        label: label.value,
        read: read.value,
        scopes: chosen.value,
        days: days.value,
        until: until.value,
        never: never.value,
        member: member.value,
      }),
    )
    secret.value = made.secret
    label.value = ''
  } catch (error) {
    toast.add({ title: m.value.tokens.notMade, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

async function revoke(token: Token) {
  try {
    await api.admin(`tokens/${token.id}/revoke`, {})
    toast.add({ title: m.value.tokens.revokedToast(token.label), color: 'success' })
  } catch (error) {
    toast.add({ title: m.value.tokens.notRevoked, description: describe(error), color: 'error' })
  }
}

const reportBulk = useBulkReport()
const revoking = ref<Token[]>([])
const revokeOpen = computed({
  get: () => revoking.value.length > 0,
  set: (value: boolean) => {
    if (!value) revoking.value = []
  },
})
const live = (token: Token) => token.revokedAt === null
const stateOf = (token: Token) => tokenState(token, new Date())

async function revokeMany() {
  const chosenTokens = revoking.value
  revoking.value = []
  const results = await runAll(chosenTokens, async (token) => {
    await api.admin(`tokens/${token.id}/revoke`, {})
    return { outcome: 'revoked' }
  })
  reportBulk(countOutcomes(results))
}

const clipboard = useClipboard({ legacy: true })

async function copy() {
  if (secret.value !== null) await clipboard.copy(secret.value)
}

const day = (value: string | null) => (value === null ? '—' : formatDate(value))
</script>

<template>
  <Page :title="m.tokens.title">
    <div class="space-y-6">
      <UAlert
        v-if="failure !== null"
        color="warning"
        :title="m.tokens.ownerOnly"
        :description="failure"
      />
      <template v-else>
        <form class="flex max-w-3xl flex-wrap items-end gap-4" @submit.prevent="make">
          <UFormField :label="m.tokens.label" class="min-w-56 flex-1">
            <UInput
              v-model="label"
              class="w-full"
              :placeholder="m.tokens.labelPlaceholder"
              required
            />
          </UFormField>
          <UFormField v-if="agents.length > 0" :label="m.tokens.whose">
            <USelect v-model="member" :items="owners" class="w-56" />
          </UFormField>
          <UFormField :label="m.tokens.days">
            <UInput
              v-model.number="days"
              type="number"
              :min="1"
              :max="365"
              :placeholder="read ? m.tokens.never : m.tokens.defaultDays(PERSONAL_TOKEN_TTL_DAYS)"
              :disabled="(never && !read) || until !== ''"
              class="w-40"
            />
          </UFormField>
          <UFormField :label="m.tokens.until">
            <UInput v-model="until" type="date" :disabled="never && !read" class="w-44" />
          </UFormField>
          <UCheckbox v-if="!read" v-model="never" :label="m.tokens.never" />
          <UCheckbox
            v-if="member === ''"
            v-model="read"
            :label="m.tokens.read"
            :description="m.tokens.readDescription"
          />
          <fieldset v-if="!read" class="flex flex-wrap gap-3">
            <legend class="sr-only">{{ m.tokens.scopes }}</legend>
            <UCheckbox
              v-for="scope in scopes.broad"
              :key="scope"
              :label="scope"
              :model-value="chosen.includes(scope)"
              @update:model-value="(on) => toggle(scope, on === true)"
            />
            <details class="w-full text-sm">
              <summary class="cursor-pointer text-muted">{{ m.tokens.fineScopes }}</summary>
              <div class="mt-2 flex flex-wrap gap-3">
                <UCheckbox
                  v-for="scope in scopes.fine"
                  :key="scope"
                  :label="scope"
                  :model-value="chosen.includes(scope)"
                  @update:model-value="(on) => toggle(scope, on === true)"
                />
              </div>
            </details>
          </fieldset>
          <p v-if="!read" class="w-full text-sm" role="status">
            {{ m.tokens.grants(granted.join(', ')) }}
          </p>
          <p v-if="member !== ''" class="w-full text-sm text-muted">{{ m.tokens.agentNote }}</p>
          <p
            v-if="!read && chosen.includes('content:publish')"
            class="w-full text-sm text-warning"
            role="note"
          >
            {{ m.tokens.publishesAloneHelp }}
          </p>
          <UButton type="submit" :label="m.tokens.make" :loading="busy" />
        </form>
        <UAlert
          v-if="secret !== null"
          color="success"
          :title="m.tokens.copyNow"
          :description="secret"
          :actions="[
            { label: m.common.copy, onClick: copy },
            { label: m.common.done, onClick: () => (secret = null) },
          ]"
        />
        <DataTable
          :data="tokens"
          :columns="columns"
          :filter-label="m.tokens.filter"
          :empty="m.tokens.empty"
          selectable
          :row-label="(token: Token) => token.label"
        >
          <template #bulk="{ selected }">
            <UButton
              v-if="selected.some(live)"
              :label="m.bulk.revoke(selected.filter(live).length)"
              icon="i-lucide-ban"
              color="error"
              variant="outline"
              size="sm"
              @click="revoking = selected.filter(live)"
            />
          </template>
          <template #label-cell="{ row }">
            <span class="font-medium">{{ row.original.label }}</span>
            <p v-if="stateOf(row.original) === 'refused'" class="text-xs text-warning" role="note">
              {{ m.tokens.refusedNote[refusalOf(row.original)] }}
            </p>
          </template>
          <template #user-cell="{ row }">
            <span>{{ row.original.user ?? '—' }}</span>
            <UBadge
              v-if="row.original.userKind === 'agent'"
              :label="m.tokens.agent"
              color="neutral"
              variant="subtle"
              size="sm"
              class="ml-2"
            />
          </template>
          <template #scopes-cell="{ row }">
            <span class="font-mono text-xs">{{ row.original.scopes.join(' ') }}</span>
            <UBadge
              v-if="row.original.scopes.includes('content:publish')"
              :label="m.tokens.publishesAlone"
              color="warning"
              variant="subtle"
              size="sm"
              class="ml-2"
            />
          </template>
          <template #expiresAt-cell="{ row }">{{ day(row.original.expiresAt) }}</template>
          <template #lastUsedAt-cell="{ row }">{{ day(row.original.lastUsedAt) }}</template>
          <template #actions-cell="{ row }">
            <div class="text-right">
              <UBadge
                v-if="stateOf(row.original) === 'revoked'"
                :label="m.tokens.revoked"
                color="neutral"
                variant="subtle"
              />
              <UBadge
                v-if="stateOf(row.original) === 'expired'"
                :label="m.tokens.expired"
                color="neutral"
                variant="subtle"
                class="mr-2"
              />
              <UBadge
                v-if="stateOf(row.original) === 'refused'"
                :label="m.tokens.refused"
                color="warning"
                variant="subtle"
                class="mr-2"
              />
              <UButton
                v-if="stateOf(row.original) !== 'revoked'"
                :label="m.tokens.revoke"
                color="error"
                variant="ghost"
                size="sm"
                @click="revoke(row.original)"
              />
            </div>
          </template>
        </DataTable>
        <UModal v-model:open="revokeOpen" :title="m.bulk.revokeTitle(revoking.length)">
          <template #body>
            <p class="text-sm">{{ m.bulk.revokeBody }}</p>
          </template>
          <template #footer>
            <UButton :label="m.common.cancel" variant="ghost" @click="revoking = []" />
            <UButton :label="m.bulk.revoke(revoking.length)" color="error" @click="revokeMany" />
          </template>
        </UModal>
      </template>
    </div>
  </Page>
</template>
