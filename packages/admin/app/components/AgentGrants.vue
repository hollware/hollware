<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryCache } from '@pinia/colada'
import { useClipboard } from '@vueuse/core'
import { computed, ref } from 'vue'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { ApiError } from '../lib/api.ts'
import type { AgentMember } from '../lib/agents.ts'
import {
  emptyGrantForm,
  GRANT_HOURS,
  grantRequest,
  usageOf,
  type GrantForm,
  type GrantRow,
} from '../lib/grants.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{ members: readonly AgentMember[] }>()

const m = useMessages()
const toast = useToast()
const cache = useQueryCache()
const clipboard = useClipboard({ legacy: true })
const grantsQuery = useQuery(operation('list_grants', { state: 'all' }))
const grants = computed<readonly GrantRow[]>(() => grantsQuery.data.value?.grants ?? [])
const form = ref<GrantForm | null>(null)
const issuing = ref(false)
const issued = ref<string | null>(null)

const memberItems = computed(() =>
  props.members.map((member) => ({ label: member.name, value: member.id })),
)
const hourItems = computed(() =>
  GRANT_HOURS.map((hours) => ({ label: m.value.agents.grants.hours(hours), value: hours })),
)

function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

function update(patch: Partial<GrantForm>) {
  if (form.value !== null) form.value = { ...form.value, ...patch }
}

async function issue() {
  if (form.value === null) return
  issuing.value = true
  try {
    const made = await api.admin<{ token: string }>('grants', grantRequest(form.value, new Date()))
    issued.value = made.token
    form.value = null
    await cache.invalidateQueries({ key: ['op', 'list_grants'] })
  } catch (error) {
    toast.add({
      title: m.value.agents.grants.notIssued,
      description: describe(error),
      color: 'error',
    })
  } finally {
    issuing.value = false
  }
}

async function revoke(grant: GrantRow) {
  try {
    await api.call('revoke_grant', { id: grant.id })
    toast.add({ title: m.value.agents.grants.revoked(grant.agent), color: 'success' })
    await cache.invalidateQueries({ key: ['op', 'list_grants'] })
  } catch (error) {
    toast.add({
      title: m.value.agents.grants.notRevoked,
      description: describe(error),
      color: 'error',
    })
  }
}

async function copyToken() {
  if (issued.value !== null) await clipboard.copy(issued.value)
}
</script>

<template>
  <section class="space-y-3" aria-labelledby="agent-grants">
    <h2 id="agent-grants" class="text-sm font-semibold text-highlighted">
      {{ m.agents.grants.title }}
    </h2>
    <p class="text-sm text-muted">{{ m.agents.grants.note }}</p>
    <UAlert
      v-if="issued !== null"
      color="success"
      :title="m.agents.grants.shownOnce"
      :description="issued"
      :actions="[
        { label: m.common.copy, onClick: copyToken },
        { label: m.common.done, onClick: () => (issued = null) },
      ]"
    />
    <p v-if="grants.length === 0" class="text-sm text-muted">{{ m.agents.grants.none }}</p>
    <ul v-else class="divide-y divide-default rounded-lg border border-default text-sm">
      <li
        v-for="grant in grants"
        :key="grant.id"
        class="flex flex-wrap items-center gap-3 px-4 py-2.5"
      >
        <div class="min-w-0 flex-1 space-y-0.5">
          <p class="flex flex-wrap items-center gap-2">
            <span class="font-mono">{{ grant.agent }}</span>
            <UBadge :label="m.agents.grants.states[grant.state]" variant="subtle" size="sm" />
          </p>
          <p v-if="grant.intent !== null" class="break-words text-muted">{{ grant.intent }}</p>
          <p class="text-xs text-dimmed">
            {{
              m.agents.grants.usage(
                usageOf(grant.usage.operations),
                usageOf(grant.usage.revisions),
                usageOf(grant.usage.bytes),
              )
            }}
            · {{ m.agents.grants.until(formatDateTime(grant.expiresAt)) }}
          </p>
        </div>
        <UButton
          v-if="grant.state === 'active'"
          :label="m.agents.grants.revoke"
          color="error"
          size="xs"
          variant="outline"
          @click="revoke(grant)"
        />
      </li>
    </ul>
    <UButton
      v-if="form === null"
      :label="m.agents.grants.issue"
      icon="i-lucide-plus"
      variant="outline"
      :disabled="members.length === 0"
      @click="form = emptyGrantForm(members[0]?.id ?? '')"
    />
    <form v-else class="space-y-4 rounded-lg border border-default p-4" @submit.prevent="issue">
      <div class="grid gap-3 sm:grid-cols-2">
        <UFormField :label="m.agents.member">
          <USelect
            :model-value="form.agent"
            :items="memberItems"
            class="w-full"
            @update:model-value="(agent: string) => update({ agent })"
          />
        </UFormField>
        <UFormField :label="m.agents.grants.expires">
          <USelect
            :model-value="form.hours"
            :items="hourItems"
            class="w-full"
            @update:model-value="(hours: number) => update({ hours })"
          />
        </UFormField>
      </div>
      <UFormField :label="m.agents.grants.intent" :help="m.agents.grants.intentHelp">
        <UTextarea
          :model-value="form.intent"
          :maxlength="500"
          class="w-full"
          @update:model-value="(intent: string) => update({ intent })"
        />
      </UFormField>
      <div class="grid gap-3 sm:grid-cols-2">
        <UFormField :label="m.agents.grants.collections" :help="m.agents.grants.listHelp">
          <UInput
            :model-value="form.collections"
            class="w-full font-mono"
            @update:model-value="(collections: string) => update({ collections })"
          />
        </UFormField>
        <UFormField :label="m.agents.grants.paths" :help="m.agents.grants.listHelp">
          <UInput
            :model-value="form.paths"
            class="w-full font-mono"
            @update:model-value="(paths: string) => update({ paths })"
          />
        </UFormField>
      </div>
      <fieldset class="grid gap-3 sm:grid-cols-3">
        <legend class="mb-2 text-sm font-medium">{{ m.agents.grants.budget }}</legend>
        <UFormField :label="m.agents.grants.operations">
          <UInput
            :model-value="form.operations"
            inputmode="numeric"
            class="w-full"
            @update:model-value="(operations: string) => update({ operations })"
          />
        </UFormField>
        <UFormField :label="m.agents.grants.revisions">
          <UInput
            :model-value="form.revisions"
            inputmode="numeric"
            class="w-full"
            @update:model-value="(revisions: string) => update({ revisions })"
          />
        </UFormField>
        <UFormField :label="m.agents.grants.bytes">
          <UInput
            :model-value="form.bytes"
            inputmode="numeric"
            class="w-full"
            @update:model-value="(bytes: string) => update({ bytes })"
          />
        </UFormField>
      </fieldset>
      <div class="flex gap-2">
        <UButton type="submit" :label="m.agents.grants.issue" :loading="issuing" />
        <UButton :label="m.common.cancel" variant="ghost" @click="form = null" />
      </div>
    </form>
  </section>
</template>
