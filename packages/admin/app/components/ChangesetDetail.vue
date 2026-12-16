<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref, watch } from 'vue'
import ChangesetDefinition from './ChangesetDefinition.vue'
import ChangesetEvidence from './ChangesetEvidence.vue'
import ChangesetItem from './ChangesetItem.vue'
import { ApiError } from '../lib/api.ts'
import {
  actionsOf,
  definitionChangeText,
  definitionChanges,
  definitionKey,
  definitionList,
  everyItemRead,
  layoutWarningText,
  menuChangeText,
  pagedItems,
  pagesOf,
  readKey,
  withPage,
  scheduledInstant,
  untilRead,
  versionChangeText,
  type ChangesetAction,
  type DefinitionKind,
  type Pages,
} from '../lib/changesets.ts'
import { shownItems, sinceApprovalCount } from '../lib/conflicts.ts'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { me } from '../lib/me.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{ id: string; nameOf: (id: string) => string }>()
const m = useMessages()
const toast = useToast()
const busy = ref(false)
const readQuery = useQuery(() => operation('get_changeset', { id: props.id }))
const read = computed(() => readQuery.data.value ?? null)
const pages = ref<Pages>(pagesOf(null, read.value))
watch(read, (now) => {
  pages.value = pagesOf(pages.value, now)
})
const nextCursor = computed(() => pages.value.cursor)
const items = computed(() => pagedItems(read.value?.items ?? [], pages.value))
const since = computed(() => sinceApprovalCount(items.value))
const onlyChanged = ref(true)
const shown = computed(() => shownItems(items.value, since.value !== null && onlyChanged.value))
const person = computed(() => ({
  scopes: me.value?.scopes ?? [],
  signIn: me.value?.signIn ?? null,
  decideWith: me.value?.decideWith ?? null,
}))
const loaded = computed(() => everyItemRead(items.value, pages.value, read.value?.total ?? 0))
const allowed = computed(() =>
  read.value === null ? [] : untilRead(actionsOf(read.value, person.value), loaded.value),
)
const previewUrl = ref<string | null>(null)
const noteOpen = ref(false)
const note = ref('')
const scheduleOpen = ref(false)
const when = ref('')
const whenError = computed(() => {
  const at = scheduledInstant(when.value)
  return at !== null && Date.parse(at) > Date.now() ? null : m.value.changesets.whenPast
})

const definitions = computed(() => (read.value === null ? [] : definitionList(read.value)))
const DEFINITION_ICON: Record<DefinitionKind, string> = {
  blocks: 'i-lucide-blocks',
  recipes: 'i-lucide-layout-template',
  layouts: 'i-lucide-panels-top-left',
}

const ICON: Record<ChangesetAction, string> = {
  rebase: 'i-lucide-git-merge',
  requestReview: 'i-lucide-send',
  approve: 'i-lucide-check',
  requestChanges: 'i-lucide-message-square-reply',
  activate: 'i-lucide-rocket',
  schedule: 'i-lucide-calendar-clock',
  cancelSchedule: 'i-lucide-calendar-x',
  abandon: 'i-lucide-trash-2',
}

function report(error: unknown, heading: string) {
  const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  toast.add({ title: heading, description, color: 'error' })
}

async function run(heading: string, work: () => Promise<void>) {
  busy.value = true
  try {
    await work()
  } catch (error) {
    report(error, heading)
  } finally {
    busy.value = false
  }
}

function warn(title: string, description: string) {
  toast.add({ title, description, color: 'warning' })
}

function warnLayouts(answer: Parameters<typeof layoutWarningText>[0]) {
  const shown = layoutWarningText(answer, m.value.changesets, props.nameOf)
  if (shown !== null) warn(shown.title, shown.description)
}

async function activate(publishAt?: string | null) {
  const changeset = read.value?.changeset
  if (changeset === undefined) return
  const text = m.value.changesets
  await run(text.notActivated, async () => {
    const answer = await api.call('activate_changeset', {
      id: changeset.id,
      generation: changeset.generation,
      ...(publishAt === undefined ? {} : { publishAt }),
    })
    if (answer.outcome === 'activated') {
      toast.add({ title: text.activated(answer.replacedDrafts?.length ?? 0), color: 'success' })
      warnLayouts(answer)
    } else if (answer.outcome === 'scheduled' && answer.job) {
      toast.add({ title: text.scheduled(formatDateTime(answer.job.runAt)), color: 'success' })
    } else if (answer.outcome === 'cancelled') {
      toast.add({ title: text.cancelled, color: 'success' })
    } else {
      warn(text.notActivated, text.activation[answer.outcome])
    }
    scheduleOpen.value = false
  })
}

const handlers: Record<ChangesetAction, () => Promise<void> | void> = {
  rebase: () =>
    run(m.value.changesets.notRebased, async () => {
      const answer = await api.call('rebase_changeset', { id: props.id })
      if (answer.outcome === 'rebased') {
        toast.add({
          title: m.value.changesets.rebased(answer.rebased?.length ?? 0),
          color: 'success',
        })
      } else if (answer.outcome === 'conflicts') {
        warn(
          m.value.changesets.notRebased,
          m.value.changesets.rebaseConflicts(answer.conflicts?.length ?? 0),
        )
      } else {
        warn(m.value.changesets.notRebased, m.value.changesets.rebase[answer.outcome])
      }
    }),
  requestReview: () =>
    run(m.value.changesets.notAsked, async () => {
      const answer = await api.call('request_review', { changeset: props.id })
      if (answer.outcome === 'pending_review') {
        toast.add({ title: m.value.changesets.reviewAsked, color: 'success' })
        warnLayouts(answer)
      } else {
        warn(m.value.changesets.notAsked, m.value.changesets.asked[answer.outcome])
      }
    }),
  approve: () =>
    run(m.value.changesets.notApproved, async () => {
      const shown = read.value
      const review = shown?.review
      if (
        review === null ||
        review === undefined ||
        shown?.changeset === undefined ||
        shown.hash === undefined ||
        shown.base === undefined
      )
        return
      const answer = await api.call('approve_review', {
        id: review.id,
        seen: { generation: shown.changeset.generation, hash: shown.hash, base: shown.base },
      })
      if (answer.outcome === 'approved') {
        toast.add({ title: m.value.changesets.approvedToast, color: 'success' })
      } else {
        const known = m.value.changesets.decision
        warn(
          m.value.changesets.notApproved,
          answer.outcome in known ? known[answer.outcome as keyof typeof known] : answer.outcome,
        )
      }
    }),
  requestChanges: () => {
    note.value = ''
    noteOpen.value = true
  },
  activate: () => activate(),
  schedule: () => {
    const soon = new Date(Date.now() + 3_600_000)
    when.value = new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16)
    scheduleOpen.value = true
  },
  cancelSchedule: () => activate(null),
  abandon: () =>
    run(m.value.changesets.notAbandoned, async () => {
      const answer = await api.call('abandon_changeset', { id: props.id })
      toast.add({
        title:
          answer.outcome === 'abandoned'
            ? m.value.changesets.abandoned
            : m.value.changesets.notOpen,
        color: answer.outcome === 'abandoned' ? 'success' : 'warning',
      })
    }),
}

async function sendBack() {
  const review = read.value?.review
  if (review === null || review === undefined || note.value.trim() === '') return
  await run(m.value.changesets.notSentBack, async () => {
    const answer = await api.call('request_changes', { id: review.id, note: note.value })
    if (answer.outcome === 'changes_requested') {
      toast.add({ title: m.value.changesets.changesAsked, color: 'success' })
    } else {
      warn(m.value.changesets.notSentBack, m.value.changesets.decision[answer.outcome])
    }
    noteOpen.value = false
  })
}

async function reread() {
  await readQuery.refetch()
}

async function loadMore() {
  const cursor = pages.value.cursor
  if (cursor === null) return
  const asked = { at: pages.value.at, cursor }
  await run(m.value.changesets.more, async () => {
    const answer = await api.call('get_changeset', { id: props.id, cursor })
    if (answer.outcome === 'conflict') {
      await readQuery.refetch()
      return
    }
    pages.value = withPage(pages.value, asked, answer)
  })
}

async function preview() {
  previewUrl.value = null
  await run(m.value.changesets.notPreviewed, async () => {
    const answer = await api.call('preview_changeset', { id: props.id })
    if (answer.url === undefined) warn(m.value.changesets.notPreviewed, m.value.changesets.notOpen)
    else previewUrl.value = answer.url
  })
}
</script>

<template>
  <p v-if="read === null" class="text-muted">{{ m.common.loading }}</p>
  <p v-else-if="read.changeset === undefined" class="text-sm text-muted">
    {{ m.changesets.missing }}
  </p>
  <article v-else class="space-y-6" :aria-label="m.changesets.details">
    <header class="space-y-1">
      <h2 class="text-lg font-semibold">{{ read.changeset.title }}</h2>
      <p class="text-sm text-muted">
        <UBadge
          :label="m.changesets.status[read.changeset.status]"
          variant="subtle"
          size="sm"
          class="me-1"
        />
        {{
          m.changesets.openedBy(
            nameOf(read.changeset.createdBy),
            formatDateTime(read.changeset.createdAt),
          )
        }}
      </p>
      <p v-if="read.changeset.abandonedAt !== null" class="text-sm text-muted">
        {{ m.changesets.abandonedAt(formatDateTime(read.changeset.abandonedAt)) }}
      </p>
      <p v-if="read.changeset.activatedAt !== null" class="text-sm text-muted">
        {{ m.changesets.activatedAt(formatDateTime(read.changeset.activatedAt)) }}
      </p>
      <p v-if="read.hash !== undefined" class="font-mono text-xs text-muted">
        {{ m.changesets.generation(read.changeset.generation, read.hash) }}
      </p>
      <p v-if="read.base !== undefined" class="text-xs text-muted">
        {{ m.changesets.base(read.base.releaseId, read.base.activationSeq) }}
      </p>
    </header>

    <section class="space-y-2" :aria-label="m.changesets.review">
      <h3 class="font-semibold">{{ m.changesets.review }}</h3>
      <p v-if="read.review" class="text-sm">
        {{
          m.changesets.pending(
            nameOf(read.review.requestedBy),
            formatDateTime(read.review.requestedAt),
          )
        }}
      </p>
      <template v-if="read.approval">
        <p class="text-sm">
          <UBadge
            :label="m.changesets.approvedState[read.approval.status]"
            :color="read.approval.status === 'valid' ? 'success' : 'warning'"
            variant="subtle"
            size="sm"
            class="me-1"
          />
          {{
            m.changesets.approved(
              nameOf(read.approval.decidedBy),
              formatDateTime(read.approval.decidedAt),
              read.approval.generation,
            )
          }}
        </p>
        <p v-if="read.approval.reason !== null" class="text-sm text-warning">
          {{ m.changesets.approvalVoid[read.approval.reason] }}
        </p>
        <template v-if="since !== null">
          <p class="text-sm">
            {{ m.changesets.sinceSummary(since.changed, since.added, since.same) }}
          </p>
          <p v-if="(read.approval.dropped?.length ?? 0) > 0" class="text-sm text-muted">
            {{ m.changesets.dropped(read.approval.dropped?.length ?? 0) }}
          </p>
          <USwitch v-model="onlyChanged" :label="m.changesets.onlyChanged" />
        </template>
      </template>
      <p v-if="!read.review && !read.approval" class="text-sm text-muted">
        {{ m.changesets.noReview }}
      </p>
      <p v-if="read.scheduled" class="text-sm">
        <UIcon name="i-lucide-calendar-clock" class="me-1 align-middle" />
        {{ m.changesets.goesLive(formatDateTime(read.scheduled.runAt)) }}
      </p>
    </section>

    <ChangesetEvidence
      v-if="read.evidence !== undefined"
      :changeset="read.changeset.id"
      :snapshot="read.evidence.snapshot"
      :open="read.changeset.status === 'open'"
      :pending="read.review !== null && read.review !== undefined"
      :items="items"
      :name-of="nameOf"
    />

    <section
      v-if="(read.menus?.length ?? 0) > 0"
      class="space-y-2"
      :aria-label="m.changesets.menuChanges"
    >
      <h3 class="font-semibold">{{ m.changesets.menuChanges }}</h3>
      <ul class="space-y-1 text-sm">
        <li
          v-for="change in read.menus"
          :key="change.name"
          class="flex flex-wrap items-center gap-2"
        >
          <UIcon name="i-lucide-list-tree" class="align-middle" />
          <span>{{ menuChangeText(change, m.changesets) }}</span>
          <UBadge
            v-if="change.stale"
            :label="m.changesets.menuStale"
            color="warning"
            variant="subtle"
            size="sm"
          />
          <ULink
            v-if="read.changeset.status === 'open'"
            :to="{
              path: '/settings/site/menus',
              query: { menu: change.name, changeset: read.changeset.id },
            }"
            class="text-primary underline"
          >
            {{ m.changesets.editMenu(change.name) }}
          </ULink>
        </li>
      </ul>
    </section>

    <section
      v-if="(read.versions?.length ?? 0) > 0"
      class="space-y-2"
      :aria-label="m.changesets.versionChanges"
    >
      <h3 class="font-semibold">{{ m.changesets.versionChanges }}</h3>
      <ul class="space-y-1 text-sm">
        <li
          v-for="change in read.versions"
          :key="`${change.collection}:${change.alias ?? change.contentVersion}:${change.field ?? ''}`"
        >
          <UIcon name="i-lucide-git-branch" class="me-1 align-middle" />
          {{ versionChangeText(change, m.changesets) }}
        </li>
      </ul>
    </section>

    <section
      v-if="definitions.length > 0"
      class="space-y-2"
      :aria-label="m.changesets.definitionChanges"
    >
      <h3 class="font-semibold">{{ m.changesets.definitionChanges }}</h3>
      <ul class="space-y-2 text-sm">
        <li
          v-for="change in definitions"
          :key="definitionKey(readKey(read) ?? '', change)"
          class="space-y-1"
        >
          <div class="flex flex-wrap items-center gap-2">
            <UIcon :name="DEFINITION_ICON[change.kind]" class="align-middle" />
            <span>{{ definitionChangeText(change, m.changesets) }}</span>
            <UBadge
              v-if="change.stale"
              :label="m.changesets.menuStale"
              color="warning"
              variant="subtle"
              size="sm"
            />
          </div>
          <ChangesetDefinition
            v-if="read.hash !== undefined"
            :changeset="read.changeset.id"
            :generation="read.changeset.generation"
            :hash="read.hash"
            :change="change"
            @moved="reread"
          />
        </li>
      </ul>
    </section>

    <section class="space-y-4" :aria-label="m.changesets.items">
      <h3 class="font-semibold">{{ m.changesets.items }}</h3>
      <p v-if="items.length === 0 && definitionChanges(read) === 0" class="text-sm text-muted">
        {{ m.changesets.noItems }}
      </p>
      <ChangesetItem
        v-for="item in shown"
        :key="item.entry.id"
        :changeset="read.changeset.id"
        :at="readKey(read) ?? ''"
        :item="item"
        @moved="reread"
      />
      <UButton
        v-if="nextCursor !== null"
        :label="m.changesets.more"
        icon="i-lucide-chevrons-down"
        variant="soft"
        :loading="busy"
        @click="loadMore"
      />
    </section>

    <section v-if="allowed.length > 0" class="space-y-2" :aria-label="m.changesets.actions">
      <h3 class="font-semibold">{{ m.changesets.actions }}</h3>
      <ul class="space-y-2">
        <li
          v-for="{ action, off } in allowed"
          :key="action"
          class="flex flex-wrap items-center gap-2"
        >
          <UButton
            :label="m.changesets.action[action]"
            :icon="ICON[action]"
            :color="
              action === 'abandon' ? 'error' : action === 'activate' ? 'secondary' : 'primary'
            "
            :variant="action === 'activate' ? 'solid' : 'soft'"
            :disabled="off !== null"
            :loading="busy"
            :aria-describedby="off === null ? undefined : `off-${action}`"
            @click="handlers[action]()"
          />
          <span v-if="off !== null" :id="`off-${action}`" class="text-sm text-muted">
            {{
              off === 'signIn'
                ? m.changesets.signInToDecide((person.decideWith ?? []).join(', '))
                : m.changesets.off[off]
            }}
          </span>
        </li>
      </ul>
      <div v-if="read.changeset.status === 'open'" class="flex flex-wrap items-center gap-2">
        <UButton
          :label="m.changesets.preview"
          icon="i-lucide-eye"
          variant="ghost"
          :loading="busy"
          @click="preview"
        />
        <a
          v-if="previewUrl !== null"
          :href="previewUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-sm text-primary underline"
          @click="previewUrl = null"
        >
          {{ m.changesets.openPreview }}
        </a>
      </div>
    </section>

    <UModal v-model:open="noteOpen" :title="m.changesets.note">
      <template #body>
        <UFormField :label="m.changesets.noteLabel">
          <UTextarea v-model="note" class="w-full" :rows="4" maxlength="4000" />
        </UFormField>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="noteOpen = false" />
        <UButton
          :label="m.changesets.action.requestChanges"
          :disabled="note.trim() === ''"
          :loading="busy"
          @click="sendBack"
        />
      </template>
    </UModal>

    <UModal v-model:open="scheduleOpen" :title="m.changesets.scheduleTitle">
      <template #body>
        <UFormField
          :label="m.changesets.when"
          :help="m.changesets.whenHelp"
          :error="whenError ?? undefined"
        >
          <UInput v-model="when" type="datetime-local" class="w-full" />
        </UFormField>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="scheduleOpen = false" />
        <UButton
          :label="m.changesets.action.schedule"
          :disabled="whenError !== null"
          :loading="busy"
          @click="activate(scheduledInstant(when))"
        />
      </template>
    </UModal>
  </article>
</template>
