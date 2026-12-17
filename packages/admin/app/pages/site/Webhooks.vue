<script setup lang="ts">
import Page from '../../components/Page.vue'
import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { useClipboard } from '@vueuse/core'
import { computed, ref } from 'vue'
import StructureDialogs from '../../components/StructureDialogs.vue'
import { ApiError } from '../../lib/api.ts'
import { formatDateTime, useMessages } from '../../i18n/index.ts'
import { admin } from '../../lib/queries.ts'
import { api } from '../../lib/session.ts'
import { useSiteSettings, type Definition } from '../../lib/site-settings.ts'

const toast = useToast()
const m = useMessages()
const hookName = ref('')
const hookUrl = ref('')
const madeSecret = ref<{ webhook: string; secret: string } | null>(null)

const { structure, change, load, whole } = useSiteSettings()
const { save } = whole()

interface Delivery {
  readonly event: string
  readonly kind: string
  readonly entry: {
    readonly collection: string
    readonly locale: string
    readonly slug: string
  } | null
  readonly subscriber: string
  readonly attempts: number
  readonly lastError: string | null
  readonly triedAt: string
  readonly abandonedAt: string | null
}

const deliveriesQuery = useQuery(admin<{ deliveries: Delivery[] }>('deliveries'))
const failed = computed(() => deliveriesQuery.data.value?.deliveries ?? [])
const sending = ref<string | null>(null)
const clipboard = useClipboard({ legacy: true })

const webhooks = computed(() => structure.value?.definition.events.webhooks ?? [])
const validHook = computed(
  () =>
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(hookName.value) &&
    /^https:\/\/\S+$/.test(hookUrl.value) &&
    !webhooks.value.some((webhook) => webhook.name === hookName.value),
)

type Webhooks = Definition['events']['webhooks']

function saveWebhooks(next: (webhooks: Webhooks) => Webhooks) {
  return save((definition) => ({
    ...definition,
    events: { ...definition.events, webhooks: next(definition.events.webhooks) },
  }))
}

async function addWebhook() {
  const name = hookName.value
  const url = hookUrl.value
  if (!(await saveWebhooks((webhooks) => [...webhooks, { name, url }]))) return
  hookName.value = ''
  hookUrl.value = ''
  await makeSecret(name)
}

function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

async function makeSecret(webhook: string) {
  try {
    const answer = await api.call('make_webhook_secret', { webhook })
    if (answer.outcome === 'made' && answer.secret !== undefined) {
      madeSecret.value = { webhook, secret: answer.secret }
    } else {
      toast.add({
        title: m.value.site.noSecret,
        description:
          answer.outcome === 'unavailable' ? m.value.site.noSealSecret : m.value.site.ownSecret,
        color: 'warning',
      })
    }
  } catch (error) {
    toast.add({ title: m.value.site.noSecret, description: describe(error), color: 'error' })
  }
}

async function sendAgain(event: string) {
  sending.value = event
  try {
    await api.admin(`events/${event}/retry`, {})
    toast.add({ title: m.value.site.sentAgain, color: 'success' })
  } catch (error) {
    toast.add({ title: m.value.site.notSentAgain, description: describe(error), color: 'error' })
  } finally {
    sending.value = null
  }
}

async function copySecret() {
  if (madeSecret.value !== null) await clipboard.copy(madeSecret.value.secret)
}
</script>

<template>
  <Page
    :title="m.settings.sections.webhooks"
    :description="m.site.webhooksNote"
    :frozen="change.busy.value"
  >
    <div v-if="structure !== null" class="max-w-2xl space-y-4">
      <StructureDialogs
        :impact="change.impact.value"
        :problems="change.problems.value"
        :conflict="change.conflict.value"
        :failure="change.failure.value"
        @confirm="change.confirmPending"
        @cancel="change.cancel"
        @reload="load"
      />
      <ul
        v-if="webhooks.length > 0"
        class="divide-y divide-default rounded-lg border border-default text-sm"
      >
        <li
          v-for="webhook in webhooks"
          :key="webhook.name"
          class="flex flex-wrap items-center gap-3 px-4 py-2.5"
        >
          <span class="font-mono">{{ webhook.name }}</span>
          <span class="min-w-0 flex-1 truncate text-muted">{{ webhook.url }}</span>
          <span class="text-xs text-muted">{{
            webhook.secret === undefined ? m.site.signedByHollware : m.site.signedBy(webhook.secret)
          }}</span>
          <UButton
            v-if="webhook.secret === undefined"
            :label="m.site.newSecret"
            size="xs"
            variant="outline"
            @click="makeSecret(webhook.name)"
          />
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            :aria-label="m.site.removeWebhook(webhook.name)"
            :disabled="change.busy.value"
            @click="saveWebhooks((held) => held.filter((other) => other.name !== webhook.name))"
          />
        </li>
      </ul>
      <UAlert
        v-if="madeSecret !== null"
        color="success"
        :title="m.site.secretShown(madeSecret.webhook)"
        :description="madeSecret.secret"
        :actions="[
          { label: m.common.copy, onClick: copySecret },
          { label: m.common.done, onClick: () => (madeSecret = null) },
        ]"
      />
      <form
        class="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-end"
        @submit.prevent="addWebhook"
      >
        <UFormField :label="m.common.name">
          <UInput
            v-model="hookName"
            class="w-full font-mono"
            :placeholder="m.site.hookPlaceholder"
          />
        </UFormField>
        <UFormField :label="m.site.url">
          <UInput v-model="hookUrl" class="w-full" :placeholder="m.site.hookUrlPlaceholder" />
        </UFormField>
        <UButton
          type="submit"
          :label="m.site.add"
          :disabled="!validHook"
          :loading="change.busy.value"
        />
      </form>
      <section v-if="failed.length > 0" class="space-y-2 pt-4" aria-labelledby="failed-deliveries">
        <h2 id="failed-deliveries" class="text-sm font-semibold text-highlighted">
          {{ m.site.failedTitle }}
        </h2>
        <p class="text-sm text-muted">{{ m.site.failedNote }}</p>
        <ul class="divide-y divide-default rounded-lg border border-default text-sm">
          <li
            v-for="delivery in failed"
            :key="`${delivery.event}:${delivery.subscriber}`"
            class="flex flex-wrap items-start gap-3 px-4 py-2.5"
          >
            <div class="min-w-0 flex-1 space-y-0.5">
              <p class="break-words">
                <span class="font-mono">{{ delivery.subscriber.replace(/^webhook:/, '') }}</span>
                <span class="text-muted">
                  · {{ delivery.kind
                  }}{{
                    delivery.entry === null
                      ? ''
                      : ` · ${delivery.entry.collection}/${delivery.entry.locale}/${delivery.entry.slug}`
                  }}</span
                >
              </p>
              <p v-if="delivery.lastError !== null" class="text-xs break-words text-muted">
                {{ delivery.lastError }}
              </p>
              <p class="text-xs text-dimmed">
                {{
                  delivery.abandonedAt === null
                    ? m.site.retrying(delivery.attempts)
                    : m.site.gaveUp(delivery.attempts)
                }}
                · {{ formatDateTime(delivery.triedAt) }}
              </p>
            </div>
            <UButton
              :label="m.site.sendAgain"
              size="xs"
              variant="outline"
              :loading="sending === delivery.event"
              @click="sendAgain(delivery.event)"
            />
          </li>
        </ul>
      </section>
    </div>
    <p v-else class="text-muted">{{ m.common.loading }}</p>
  </Page>
</template>
