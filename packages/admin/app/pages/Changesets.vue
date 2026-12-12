<script setup lang="ts">
import { useQuery } from '@pinia/colada'
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Page from '../components/Page.vue'
import { ApiError } from '../lib/api.ts'
import { formatDateTime, useMessages } from '../i18n/index.ts'
import { can, me } from '../lib/me.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

const m = useMessages()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const title = ref('')
const busy = ref(false)
const writes = computed(() => can(me.value, 'content:write'))
const publishes = computed(() => can(me.value, 'content:publish'))
const openQuery = useQuery(operation('list_changesets', { status: 'open', limit: 100 }))
const open = computed(() => openQuery.data.value?.changesets ?? null)
const chosenId = computed(() => (typeof route.query['id'] === 'string' ? route.query['id'] : null))
const chosenQuery = useQuery(() => ({
  ...operation('get_changeset', { id: chosenId.value ?? '' }),
  enabled: chosenId.value !== null,
}))
const chosen = computed(() => (chosenId.value === null ? null : (chosenQuery.data.value ?? null)))
const releasesQuery = useQuery(operation('list_releases', { limit: 20 }))
const releases = computed(() => releasesQuery.data.value?.releases ?? [])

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
    await openQuery.refetch()
    await router.push({ query: { id: answer.changeset.id } })
  } catch (error) {
    report(error, m.value.changesets.notOpened)
  } finally {
    busy.value = false
  }
}

const previewUrl = ref<string | null>(null)

async function preview(id: string) {
  busy.value = true
  previewUrl.value = null
  try {
    const answer = await api.call('preview_changeset', { id })
    if (answer.url === undefined) {
      toast.add({ title: m.value.changesets.notOpen, color: 'warning' })
      return
    }
    previewUrl.value = answer.url
  } catch (error) {
    report(error, m.value.changesets.notPreviewed)
  } finally {
    busy.value = false
  }
}

async function activate(id: string, generation: number) {
  busy.value = true
  try {
    const answer = await api.call('activate_changeset', { id, generation })
    if (answer.outcome === 'activated') {
      toast.add({
        title: m.value.changesets.activated(answer.replacedDrafts?.length ?? 0),
        color: 'success',
      })
    } else {
      toast.add({
        title: m.value.changesets.notActivated,
        description: m.value.changesets.activation[answer.outcome],
        color: 'warning',
      })
    }
    await Promise.all([openQuery.refetch(), chosenQuery.refetch()])
  } catch (error) {
    report(error, m.value.changesets.notActivated)
  } finally {
    busy.value = false
  }
}

async function changesOf(id: string) {
  try {
    const answer = await api.call('get_release', { id })
    toast.add({ title: m.value.changesets.releaseChanges(answer.changes?.length ?? 0) })
  } catch (error) {
    report(error, m.value.changesets.notRolledBack)
  }
}

async function rollback(id: string) {
  busy.value = true
  try {
    const answer = await api.call('rollback_release', { id })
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
    await releasesQuery.refetch()
  } catch (error) {
    report(error, m.value.changesets.notRolledBack)
  } finally {
    busy.value = false
  }
}

async function abandon(id: string) {
  busy.value = true
  try {
    const answer = await api.call('abandon_changeset', { id })
    toast.add({
      title:
        answer.outcome === 'abandoned' ? m.value.changesets.abandoned : m.value.changesets.notOpen,
      color: answer.outcome === 'abandoned' ? 'success' : 'warning',
    })
    await Promise.all([openQuery.refetch(), chosenQuery.refetch()])
  } catch (error) {
    report(error, m.value.changesets.notAbandoned)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Page :title="m.changesets.title" :description="m.changesets.help">
    <div class="max-w-2xl space-y-6">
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
      <section
        v-if="chosen !== null"
        class="space-y-2 rounded-lg border border-default p-4"
        :aria-label="m.changesets.details"
      >
        <p v-if="chosen.changeset === undefined" class="text-sm text-muted">
          {{ m.changesets.missing }}
        </p>
        <template v-else>
          <h2 class="font-semibold">{{ chosen.changeset.title }}</h2>
          <p class="text-sm text-muted">
            {{ m.changesets.status[chosen.changeset.status] }} ·
            {{ m.changesets.openedAt(formatDateTime(chosen.changeset.createdAt)) }}
          </p>
          <p v-if="chosen.changeset.abandonedAt !== null" class="text-sm text-muted">
            {{ m.changesets.abandonedAt(formatDateTime(chosen.changeset.abandonedAt)) }}
          </p>
          <p v-if="chosen.changeset.activatedAt !== null" class="text-sm text-muted">
            {{ m.changesets.activatedAt(formatDateTime(chosen.changeset.activatedAt)) }}
          </p>
          <UButton
            v-if="
              publishes && chosen.changeset.status === 'open' && chosen.approval?.status === 'valid'
            "
            :label="m.changesets.activate"
            icon="i-lucide-rocket"
            :loading="busy"
            @click="activate(chosen.changeset.id, chosen.changeset.generation)"
          />
          <div v-if="chosen.changeset.status === 'open'" class="flex flex-wrap items-center gap-2">
            <UButton
              :label="m.changesets.preview"
              icon="i-lucide-eye"
              variant="soft"
              :loading="busy"
              @click="preview(chosen.changeset.id)"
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
          <UButton
            v-if="writes && chosen.changeset.status === 'open'"
            :label="m.changesets.abandon"
            icon="i-lucide-trash-2"
            color="error"
            variant="soft"
            :loading="busy"
            @click="abandon(chosen.changeset.id)"
          />
        </template>
      </section>
      <p v-if="open === null" class="text-muted">{{ m.common.loading }}</p>
      <p v-else-if="open.length === 0" class="text-sm text-muted">{{ m.changesets.none }}</p>
      <ul v-else class="divide-y divide-default rounded-lg border border-default text-sm">
        <li v-for="changeset in open" :key="changeset.id">
          <RouterLink
            :to="{ query: { id: changeset.id } }"
            class="flex items-center justify-between gap-2 px-3 py-2 hover:bg-elevated"
          >
            <span>{{ changeset.title }}</span>
            <span class="text-muted tabular-nums">{{ formatDateTime(changeset.createdAt) }}</span>
          </RouterLink>
        </li>
      </ul>
      <section v-if="releases.length > 0" class="space-y-2" :aria-label="m.changesets.releases">
        <h2 class="font-semibold">{{ m.changesets.releases }}</h2>
        <ul class="divide-y divide-default rounded-lg border border-default text-sm">
          <li
            v-for="release in releases"
            :key="release.id"
            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
          >
            <span>
              {{ m.changesets.releaseKind[release.kind] }} ·
              <span class="text-muted tabular-nums">{{ formatDateTime(release.createdAt) }}</span>
              <UBadge v-if="release.current" :label="m.changesets.status.activated" class="ms-2" />
            </span>
            <span class="flex gap-2">
              <UButton
                :label="m.changesets.whatChanged"
                variant="ghost"
                size="xs"
                @click="changesOf(release.id)"
              />
              <UButton
                v-if="publishes && !release.current"
                :label="m.changesets.goBack"
                icon="i-lucide-undo-2"
                variant="soft"
                size="xs"
                :loading="busy"
                @click="rollback(release.id)"
              />
            </span>
          </li>
        </ul>
      </section>
    </div>
  </Page>
</template>
