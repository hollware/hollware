<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables'
import { useInfiniteQuery, useQuery } from '@pinia/colada'
import { useClipboard } from '@vueuse/core'
import { computed, ref, useTemplateRef } from 'vue'
import Page from '../components/Page.vue'
import { formatDate, useMessages } from '../i18n/index.ts'
import { ApiError, type Output } from '../lib/api.ts'
import { ACCEPTED_FILES, altToEdit, kindOf, markdownOf, sizeOf, usageLink } from '../lib/images.ts'
import { can, me } from '../lib/me.ts'
import { operation } from '../lib/queries.ts'
import { api } from '../lib/session.ts'

type Asset = NonNullable<Output<'get_asset'>['asset']>

const m = useMessages()
const toast = useToast()
const file = ref<File | null>(null)
const alt = ref('')
const busy = ref(false)
const input = useTemplateRef('input')
const clipboard = useClipboard({ legacy: true })
const editing = ref<Asset | null>(null)
const editedAlt = ref('')
const editedLocale = ref('')
const siteQuery = useQuery(operation('describe_site', {}))
const locales = computed(() => siteQuery.data.value?.site?.locales ?? [])
const defaultLocale = computed(() => siteQuery.data.value?.site?.defaultLocale ?? '')
const viewing = ref<string | null>(null)

const viewedQuery = useQuery(() => ({
  ...operation('get_asset', { id: viewing.value ?? '' }),
  enabled: viewing.value !== null,
}))
const usagesQuery = useQuery(() => ({
  ...operation('list_asset_usages', { id: viewing.value ?? '', limit: 100 }),
  enabled: viewing.value !== null,
}))
const viewed = computed(() => viewedQuery.data.value?.asset ?? null)
const usages = computed(() => usagesQuery.data.value?.usages ?? [])
const counts = computed(() => usagesQuery.data.value?.counts ?? null)
const usagesFailure = computed(() =>
  usagesQuery.error.value === null ? null : describe(usagesQuery.error.value),
)

function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

const assetsQuery = useInfiniteQuery({
  key: ['pages', 'list_assets', { limit: 24 }],
  query: ({ pageParam }) =>
    api.call('list_assets', { limit: 24, ...(pageParam === null ? {} : { cursor: pageParam }) }),
  initialPageParam: null as string | null,
  getNextPageParam: (last) => last.nextCursor,
})
const { hasNextPage, loadNextPage } = assetsQuery
const assets = computed<Asset[]>(
  () => assetsQuery.data.value?.pages.flatMap((page) => page.assets) ?? [],
)
const failure = computed(() =>
  assetsQuery.error.value === null ? null : describe(assetsQuery.error.value),
)

function choose(event: Event) {
  const target = event.target
  file.value = target instanceof HTMLInputElement ? (target.files?.[0] ?? null) : null
}

async function upload() {
  if (file.value === null || alt.value.trim() === '') return
  busy.value = true
  try {
    const answer = await api.upload(file.value, {
      filename: file.value.name,
      alt: alt.value.trim(),
    })
    if (answer.asset === undefined) {
      toast.add({
        title: m.value.images.refused,
        description: `${answer.problem?.message ?? ''} ${answer.problem?.fix ?? ''}`.trim(),
        color: 'error',
      })
      return
    }
    toast.add({
      title: answer.outcome === 'exists' ? m.value.images.exists : m.value.images.uploaded,
      color: 'success',
    })
    file.value = null
    alt.value = ''
    if (input.value !== null) input.value.value = ''
  } catch (error) {
    toast.add({ title: m.value.images.refused, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

async function copy(asset: Asset) {
  await clipboard.copy(markdownOf(asset))
  toast.add({ title: m.value.images.copied, color: 'success' })
}

function edit(asset: Asset) {
  editing.value = asset
  editedLocale.value = defaultLocale.value
  editedAlt.value = asset.alt
}

function editIn(locale: string) {
  editedLocale.value = locale
  if (editing.value !== null) {
    editedAlt.value = altToEdit(editing.value, locale, defaultLocale.value)
  }
}

async function saveAlt() {
  const asset = editing.value
  if (asset === null || editedAlt.value.trim() === '') return
  busy.value = true
  try {
    const answer = await api.call('update_asset', {
      id: asset.id,
      alt: editedAlt.value.trim(),
      ...(editedLocale.value === '' ? {} : { locale: editedLocale.value }),
    })
    const reached = answer.usages
    toast.add({
      title: m.value.images.altSaved,
      ...(reached === undefined
        ? {}
        : {
            description: m.value.images.altReaches(
              reached.published,
              reached.draft,
              reached.changeset,
            ),
          }),
      color: 'success',
    })
    editing.value = null
  } catch (error) {
    toast.add({ title: m.value.images.altNotSaved, description: describe(error), color: 'error' })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Page :title="m.images.title">
    <p class="text-muted text-sm">{{ m.images.intro }}</p>

    <form class="flex flex-wrap items-end gap-3" @submit.prevent="upload">
      <UFormField :label="m.images.file" required>
        <input
          ref="input"
          type="file"
          :aria-label="m.images.file"
          :accept="ACCEPTED_FILES"
          class="text-sm"
          @change="choose"
        />
      </UFormField>
      <UFormField :label="m.images.alt" :help="m.images.altHelp" required class="min-w-72 flex-1">
        <UInput v-model="alt" class="w-full" />
      </UFormField>
      <UButton type="submit" :loading="busy" :disabled="file === null || alt.trim() === ''">
        {{ m.images.upload }}
      </UButton>
    </form>

    <UAlert v-if="failure" color="error" :title="failure" />

    <p v-else-if="assets.length === 0" class="text-muted text-sm">{{ m.images.none }}</p>

    <ul v-else class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      <li
        v-for="asset in assets"
        :key="asset.id"
        class="border-default flex flex-col gap-2 rounded-md border p-2"
      >
        <video
          v-if="kindOf(asset.format) === 'video'"
          :src="asset.url"
          :aria-label="asset.alt"
          controls
          preload="metadata"
          class="bg-elevated aspect-video w-full rounded object-contain"
        />
        <a
          v-else-if="kindOf(asset.format) === 'pdf'"
          :href="asset.url"
          target="_blank"
          rel="noopener"
          class="bg-elevated text-muted flex aspect-video w-full flex-col items-center justify-center gap-1 rounded text-sm"
        >
          <UIcon name="i-lucide-file-text" class="size-8" />
          {{ m.images.openPdf }}
        </a>
        <img
          v-else
          :src="asset.url"
          :srcset="asset.srcset ?? undefined"
          sizes="320px"
          :alt="asset.alt"
          loading="lazy"
          class="bg-elevated aspect-video w-full rounded object-contain"
        />
        <p class="truncate text-sm font-medium" :title="asset.alt">{{ asset.alt }}</p>
        <p class="text-muted text-xs">
          {{ asset.filename }} · {{ sizeOf(asset.bytes) }}
          <template v-if="asset.width !== null"> · {{ asset.width }}×{{ asset.height }}</template>
          <template v-if="(asset.widths ?? []).length > 0">
            · {{ m.images.copies((asset.widths ?? []).join(', ')) }}</template
          >
          · {{ formatDate(asset.createdAt) }}
        </p>
        <div class="flex flex-wrap gap-2">
          <UButton size="xs" variant="soft" icon="i-lucide-copy" @click="copy(asset)">
            {{ m.images.copy }}
          </UButton>
          <UButton
            size="xs"
            variant="ghost"
            icon="i-lucide-link"
            :aria-label="m.images.usedInOf(asset.filename)"
            @click="viewing = asset.id"
          >
            {{ m.images.usedIn }}
          </UButton>
          <UButton
            v-if="can(me, 'content:publish')"
            size="xs"
            variant="ghost"
            icon="i-lucide-pencil"
            :aria-label="m.images.editAltOf(asset.filename)"
            @click="edit(asset)"
          >
            {{ m.images.editAlt }}
          </UButton>
        </div>
      </li>
    </ul>

    <UButton v-if="hasNextPage" variant="ghost" @click="loadNextPage()">{{
      m.images.more
    }}</UButton>
    <UModal
      :open="viewing !== null"
      :title="viewed === null ? m.images.usedIn : m.images.usedInOf(viewed.filename)"
      @update:open="(open) => (open ? null : (viewing = null))"
    >
      <template #body>
        <UAlert v-if="usagesFailure" color="error" :title="usagesFailure" />
        <p v-else-if="usagesQuery.isPending.value" class="text-muted text-sm">
          {{ m.common.loading }}
        </p>
        <div v-else class="flex flex-col gap-3">
          <p v-if="counts !== null" class="text-muted text-sm">
            {{ m.images.counts(counts.published, counts.draft, counts.changeset) }}
          </p>
          <p v-if="usages.length === 0" class="text-muted text-sm">{{ m.images.unused }}</p>
          <ul v-else class="flex flex-col gap-2">
            <li
              v-for="usage in usages"
              :key="`${usage.state}:${usage.revision}:${usage.path}`"
              class="border-default flex flex-col gap-1 rounded-md border p-2 text-sm"
            >
              <div class="flex flex-wrap items-center gap-2">
                <UBadge
                  :label="m.images.states[usage.state]"
                  :color="usage.state === 'published' ? 'success' : 'neutral'"
                  variant="soft"
                  size="sm"
                />
                <RouterLink :to="usageLink(usage)" class="font-medium underline">
                  {{ usage.entry.collection }}/{{ usage.entry.locale }}/{{ usage.entry.slugPath }}
                </RouterLink>
                <span v-if="usage.entry.contentVersion" class="text-muted">
                  {{ usage.entry.contentVersion }}
                </span>
              </div>
              <p class="text-muted text-xs">
                {{
                  usage.section?.heading
                    ? m.images.inSection(usage.section.heading)
                    : usage.path.startsWith('/frontmatter')
                      ? m.images.inFrontmatter
                      : m.images.inBody
                }}
                ·
                {{ usage.ownAlt === null ? m.images.sharedAlt : m.images.ownAlt(usage.ownAlt) }}
              </p>
            </li>
          </ul>
          <p v-if="usagesQuery.data.value?.nextCursor" class="text-muted text-xs">
            {{ m.images.moreUses }}
          </p>
        </div>
      </template>
    </UModal>
    <UModal
      :open="editing !== null"
      :title="m.images.editAlt"
      @update:open="(open) => (open ? null : (editing = null))"
    >
      <template #body>
        <form id="edit-alt" class="flex flex-col gap-3" @submit.prevent="saveAlt">
          <UFormField
            v-if="locales.length > 1"
            :label="m.images.altLocale"
            :help="m.images.altLocaleHelp(defaultLocale)"
          >
            <USelect
              :model-value="editedLocale"
              :items="locales"
              class="w-full"
              @update:model-value="editIn"
            />
          </UFormField>
          <UFormField :label="m.images.alt" :help="m.images.altHelp" required>
            <UInput v-model="editedAlt" class="w-full" />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <UButton :label="m.common.cancel" variant="ghost" @click="editing = null" />
        <UButton
          type="submit"
          form="edit-alt"
          :label="m.common.save"
          :loading="busy"
          :disabled="editedAlt.trim() === ''"
        />
      </template>
    </UModal>
  </Page>
</template>
