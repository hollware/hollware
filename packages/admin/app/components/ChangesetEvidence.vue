<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { useClipboard } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { ApiError, type Output } from '../lib/api.ts'
import type { AgentMember } from '../lib/agents.ts'
import {
  evidenceForm,
  evidenceRequest,
  readAgain,
  refusedForm,
  splitEvidence,
  type EvidenceForm,
} from '../lib/evidence.ts'
import { me } from '../lib/me.ts'
import { admin, operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

type Item = NonNullable<Output<'get_changeset'>['items']>[number]

const props = defineProps<{
  changeset: string
  snapshot: string
  open: boolean
  pending: boolean
  items: readonly Item[]
  nameOf: (id: string) => string
}>()

const m = useMessages()
const toast = useToast()
const clipboard = useClipboard({ legacy: true })
const listQuery = useQuery(() =>
  operation('list_evidence', { changeset: props.changeset, includeStale: true, limit: 50 }),
)
const owner = computed(() => me.value?.scopes.includes('site:owner') === true)
const agentsQuery = useQuery(() => ({
  ...admin<{ agents: AgentMember[] }>('agents'),
  enabled: owner.value,
}))
const rows = computed(() => splitEvidence(listQuery.data.value?.evidence ?? []))
const contributors = computed(() => listQuery.data.value?.contributors ?? [])
const agents = computed(() =>
  (agentsQuery.data.value?.agents ?? []).map((agent) => ({ label: agent.name, value: agent.id })),
)
const form = ref<EvidenceForm | null>(null)
const chosen = ref('')
const issued = ref<string | null>(null)
const busy = ref(false)
watch(
  () => props.snapshot,
  (snapshot) => {
    if (form.value !== null) form.value = readAgain(form.value, snapshot, props.items)
  },
)

function report(error: unknown, heading: string) {
  const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  toast.add({ title: heading, description, color: 'error' })
}

async function record() {
  if (form.value === null) return
  const text = m.value.changesets.evidence
  busy.value = true
  try {
    const answer = await api.call(
      'record_evidence',
      evidenceRequest(form.value, props.changeset, crypto.randomUUID()),
    )
    if (answer.outcome === 'recorded') {
      toast.add({ title: text.recorded, color: 'success' })
      form.value = null
    } else {
      toast.add({
        title: text.notRecorded,
        description: text.outcome[answer.outcome],
        color: 'warning',
      })
      form.value = refusedForm(form.value, answer.snapshot, props.snapshot, props.items)
    }
  } catch (error) {
    report(error, text.notRecorded)
  } finally {
    busy.value = false
  }
}

async function ask() {
  if (chosen.value === '') return
  busy.value = true
  try {
    const made = await api.admin<{ token: string }>(`changesets/${props.changeset}/review-grants`, {
      agent: chosen.value,
    })
    issued.value = made.token
  } catch (error) {
    report(error, m.value.changesets.evidence.notAsked)
  } finally {
    busy.value = false
  }
}

async function copyToken() {
  if (issued.value !== null) await clipboard.copy(issued.value)
}
</script>

<template>
  <section class="space-y-3" :aria-label="m.changesets.evidence.title">
    <h3 class="font-semibold">{{ m.changesets.evidence.title }}</h3>
    <p class="text-sm text-muted">{{ m.changesets.evidence.note }}</p>
    <p v-if="rows.current.length === 0" class="text-sm text-muted">
      {{ m.changesets.evidence.none }}
    </p>
    <ul v-else class="divide-y divide-default rounded-lg border border-default text-sm">
      <li v-for="row in rows.current" :key="row.id" class="space-y-1 px-4 py-2.5">
        <p class="flex flex-wrap items-center gap-2">
          <span class="font-mono">{{ row.check }}</span>
          <UBadge
            :label="m.changesets.evidence.verdict[row.verdict]"
            :color="
              row.verdict === 'pass' ? 'success' : row.verdict === 'warn' ? 'warning' : 'error'
            "
            variant="subtle"
            size="sm"
          />
          <UBadge
            :label="
              row.producer.independent
                ? m.changesets.evidence.independent
                : m.changesets.evidence.notIndependent
            "
            :color="row.producer.independent ? 'neutral' : 'warning'"
            variant="outline"
            size="sm"
          />
        </p>
        <p class="text-muted">
          {{
            m.changesets.evidence.by(
              nameOf(row.producer.user),
              row.producer.agent,
              formatDateTime(row.recordedAt),
            )
          }}
          <template v-if="row.producer.onBehalfOf !== null">
            · {{ m.changesets.evidence.onBehalfOf(nameOf(row.producer.onBehalfOf)) }}
          </template>
        </p>
        <p v-if="row.model !== null" class="text-xs text-dimmed">
          {{
            m.changesets.evidence.model(`${row.model.name} ${row.model.version}`, row.model.issuer)
          }}
        </p>
        <p class="text-xs text-dimmed">
          {{
            row.coverage.complete
              ? m.changesets.evidence.complete
              : m.changesets.evidence.partial(row.coverage.items.length)
          }}
        </p>
        <ul v-if="row.findings.length > 0" class="list-disc ps-5">
          <li v-for="(finding, index) in row.findings" :key="index">{{ finding.message }}</li>
        </ul>
      </li>
    </ul>
    <details v-if="rows.stale.length > 0" class="text-sm">
      <summary class="cursor-pointer text-muted">
        {{ m.changesets.evidence.staleCount(rows.stale.length) }}
      </summary>
      <ul class="mt-2 space-y-1">
        <li v-for="row in rows.stale" :key="row.id" class="text-muted">
          <span class="font-mono">{{ row.check }}</span>
          · {{ m.changesets.evidence.verdict[row.verdict] }} ·
          {{ row.staleBecause === null ? '' : m.changesets.evidence.stale[row.staleBecause] }}
        </li>
      </ul>
    </details>
    <div v-if="contributors.length > 0" class="space-y-1 text-sm">
      <p class="font-medium">{{ m.changesets.evidence.contributors }}</p>
      <ul class="space-y-0.5 text-muted">
        <li v-for="(contributor, index) in contributors" :key="index">
          {{ contributor.user === null ? m.changesets.evidence.unknown : nameOf(contributor.user) }}
          <template v-if="contributor.agent !== null"> ({{ contributor.agent }})</template>
          · {{ contributor.operations.join(', ') }}
        </li>
      </ul>
    </div>
    <div v-if="open" class="flex flex-wrap items-center gap-2">
      <UButton
        v-if="form === null"
        :label="m.changesets.evidence.add"
        icon="i-lucide-clipboard-check"
        variant="soft"
        @click="form = evidenceForm(snapshot, items)"
      />
    </div>
    <form
      v-if="form !== null"
      class="space-y-3 rounded-lg border border-default p-4"
      @submit.prevent="record"
    >
      <div class="grid gap-3 sm:grid-cols-2">
        <UFormField :label="m.changesets.evidence.check">
          <UInput v-model="form.check" class="w-full" maxlength="64" />
        </UFormField>
        <UFormField :label="m.changesets.evidence.verdictLabel">
          <USelect
            v-model="form.verdict"
            :items="
              (['pass', 'warn', 'fail', 'error'] as const).map((value) => ({
                label: m.changesets.evidence.verdict[value],
                value,
              }))
            "
            class="w-full"
          />
        </UFormField>
      </div>
      <UFormField :label="m.changesets.evidence.noteLabel">
        <UTextarea v-model="form.note" class="w-full" :rows="3" maxlength="1000" />
      </UFormField>
      <div class="flex gap-2">
        <UButton :label="m.common.cancel" variant="ghost" :disabled="busy" @click="form = null" />
        <UButton
          type="submit"
          :label="m.changesets.evidence.save"
          :loading="busy"
          :disabled="form.refused || !open"
        />
      </div>
    </form>
    <UAlert
      v-if="issued !== null"
      color="success"
      :title="m.changesets.evidence.shownOnce"
      :description="issued"
      :actions="[
        { label: m.common.copy, onClick: copyToken },
        { label: m.common.done, onClick: () => (issued = null) },
      ]"
    />
    <div
      v-if="open && pending && owner && agents.length > 0"
      class="flex flex-wrap items-end gap-2"
    >
      <UFormField :label="m.changesets.evidence.askAgent">
        <USelect v-model="chosen" :items="agents" class="w-56" />
      </UFormField>
      <UButton
        :label="m.changesets.evidence.ask"
        icon="i-lucide-bot"
        variant="outline"
        :disabled="chosen === ''"
        :loading="busy"
        @click="ask"
      />
    </div>
  </section>
</template>
