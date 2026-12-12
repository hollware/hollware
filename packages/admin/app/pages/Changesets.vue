<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ChangesetDetail from '../components/ChangesetDetail.vue'
import ChangesetRow from '../components/ChangesetRow.vue'
import Page from '../components/Page.vue'
import ReleaseChanges from '../components/ReleaseChanges.vue'
import { ApiError, type Output } from '../lib/api.ts'
import { signedInToDecide, undoneBy } from '../lib/changesets.ts'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { can, me } from '../lib/me.ts'
import { personName } from '../lib/people.ts'
import { admin, operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

type Release = Output<'list_releases'>['releases'][number]
type Status = 'open' | 'activated' | 'abandoned'

const m = useMessages()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const title = ref('')
const busy = ref(false)
const status = ref<Status>('open')
const writes = computed(() => can(me.value, 'content:write'))
const publishes = computed(() => can(me.value, 'content:publish'))
const decides = computed(() =>
  signedInToDecide({
    scopes: me.value?.scopes ?? [],
    signIn: me.value?.signIn ?? null,
    decideWith: me.value?.decideWith ?? null,
  }),
)
const signInMessage = computed(() =>
  m.value.changesets.signInToDecide((me.value?.decideWith ?? []).join(', ')),
)
const listQuery = useQuery(() => operation('list_changesets', { status: status.value, limit: 100 }))
const listed = computed(() => listQuery.data.value?.changesets ?? null)
const chosenId = computed(() => (typeof route.query['id'] === 'string' ? route.query['id'] : null))
const releasesQuery = useQuery(operation('list_releases', { limit: 20 }))
const releases = computed(() => releasesQuery.data.value?.releases ?? [])
const peopleQuery = useQuery(() => ({
  ...admin<{ people: { id: string; name: string | null }[] }>('people'),
  enabled: can(me.value, 'schema:admin'),
}))
const names = computed(
  () => new Map((peopleQuery.data.value?.people ?? []).map((person) => [person.id, person.name])),
)

function nameOf(id: string): string {
  if (id === me.value?.user?.id) return m.value.person.you
  return personName(id, names.value.get(id) ?? null, m.value.people.formerPerson)
}

const statuses = computed(() =>
  (['open', 'activated', 'abandoned'] as const).map((value) => ({
    value,
    label: m.value.changesets.status[value],
  })),
)

function report(error: unknown, heading: string) {
  const description = error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  toast.add({ title: heading, description, color: 'error' })
}

async function create() {
  if (title.value.trim() === '') return
  busy.value = true
  try {
    const answer = await api.call('create_changeset', { title: title.value })
    title.value = ''
    await router.push({ query: { id: answer.changeset.id } })
  } catch (error) {
    report(error, m.value.changesets.notOpened)
  } finally {
    busy.value = false
  }
}

const shownChanges = ref<string | null>(null)

const going = ref<Release | null>(null)
const goingOpen = computed({
  get: () => going.value !== null,
  set: (open: boolean) => {
    if (!open) going.value = null
  },
})
const undone = computed(() =>
  going.value === null ? [] : undoneBy(releases.value, going.value.id),
)

async function rollback() {
  const target = going.value
  if (target === null) return
  busy.value = true
  try {
    const seen = releasesQuery.data.value?.base
    if (seen === undefined) return
    const answer = await api.call('rollback_release', { id: target.id, seen })
    toast.add({
      title:
        answer.outcome === 'rolled_back'
          ? m.value.changesets.rolledBack(answer.restored?.length ?? 0)
          : m.value.changesets.notRolledBack,
      ...(answer.outcome === 'rolled_back'
        ? {}
        : { description: m.value.changesets.rollback[answer.outcome] }),
      color: answer.outcome === 'rolled_back' ? 'success' : 'warning',
    })
    going.value = null
  } catch (error) {
    report(error, m.value.changesets.notRolledBack)
  } finally {
    busy.value = false
  }
}

function releaseLabel(release: Release): string {
  return `${m.value.changesets.releaseKind[release.kind]} · ${formatDateTime(release.createdAt)}`
}
</script>

<template>
  <Page :title="m.changesets.title" :description="m.changesets.help">
    <div class="max-w-3xl space-y-8">
      <template v-if="chosenId !== null">
        <RouterLink :to="{ query: {} }" class="text-sm text-primary underline">
          {{ m.changesets.all }}
        </RouterLink>
        <ChangesetDetail :id="chosenId" :name-of="nameOf" />
      </template>
      <template v-else>
        <form v-if="writes" class="flex items-end gap-2" @submit.prevent="create">
          <UFormField :label="m.changesets.newTitle" class="flex-1">
            <UInput v-model="title" class="w-full" maxlength="200" />
          </UFormField>
          <UButton
            type="submit"
            :label="m.changesets.open"
            icon="i-lucide-plus"
            :loading="busy"
            :disabled="title.trim() === ''"
          />
        </form>
        <section class="space-y-3" :aria-label="m.changesets.title">
          <URadioGroup
            v-model="status"
            :legend="m.changesets.shown"
            :items="statuses"
            orientation="horizontal"
            variant="table"
            size="sm"
          />
          <p v-if="listed === null" class="text-muted">{{ m.common.loading }}</p>
          <p v-else-if="listed.length === 0" class="text-sm text-muted">
            {{ m.changesets.none(status) }}
          </p>
          <ul v-else class="divide-y divide-default rounded-lg border border-default text-sm">
            <li v-for="changeset in listed" :key="changeset.id">
              <ChangesetRow :changeset="changeset" :name-of="nameOf" />
            </li>
          </ul>
        </section>
        <section v-if="releases.length > 0" class="space-y-2" :aria-label="m.changesets.releases">
          <h2 class="font-semibold">{{ m.changesets.releases }}</h2>
          <ul class="divide-y divide-default rounded-lg border border-default text-sm">
            <li v-for="release in releases" :key="release.id" class="space-y-2 px-3 py-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {{ releaseLabel(release) }}
                  <span v-if="release.createdBy !== null" class="text-muted">
                    · {{ nameOf(release.createdBy) }}
                  </span>
                  <UBadge v-if="release.current" :label="m.changesets.live" class="ms-2" />
                </span>
                <span class="flex gap-2">
                  <UButton
                    :label="m.changesets.whatChanged"
                    variant="ghost"
                    size="xs"
                    :aria-expanded="shownChanges === release.id"
                    @click="shownChanges = shownChanges === release.id ? null : release.id"
                  />
                  <UButton
                    v-if="publishes && !release.current"
                    :label="m.changesets.goBack"
                    icon="i-lucide-undo-2"
                    variant="soft"
                    size="xs"
                    :disabled="!decides"
                    :title="decides ? undefined : signInMessage"
                    @click="going = release"
                  />
                </span>
              </div>
              <ReleaseChanges v-if="shownChanges === release.id" :id="release.id" />
            </li>
          </ul>
          <p v-if="publishes && !decides" class="text-sm text-muted">
            {{ signInMessage }}
          </p>
        </section>
      </template>
    </div>

    <UModal
      v-model:open="goingOpen"
      :title="going === null ? '' : m.changesets.goBackTitle(formatDateTime(going.createdAt))"
    >
      <template #body>
        <div class="space-y-2 text-sm">
          <p>{{ m.changesets.goBackUndoes(undone.length) }}</p>
          <ul class="list-disc ps-5">
            <li v-for="release in undone" :key="release.id" class="space-y-1">
              <p>{{ releaseLabel(release) }}</p>
              <ReleaseChanges :id="release.id" />
            </li>
          </ul>
          <p class="text-muted">{{ m.changesets.goBackBody }}</p>
        </div>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="going = null" />
        <UButton
          :label="m.changesets.goBack"
          icon="i-lucide-undo-2"
          color="error"
          :loading="busy"
          @click="rollback"
        />
      </template>
    </UModal>
  </Page>
</template>
