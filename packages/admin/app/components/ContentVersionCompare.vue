<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables'
import { computed, ref } from 'vue'
import { useMessages } from '../i18n/index.ts'
import { ApiError, type Output } from '../lib/api.ts'
import { appendComparison, versionEntryPath } from '../lib/content-versions.ts'
import { api } from '../lib/session.ts'

const props = defineProps<{ family: string; keys: readonly string[] }>()

const m = useMessages()
const toast = useToast()
const from = ref('')
const to = ref('')
const view = ref<'published' | 'head'>('published')
const busy = ref(false)
const shown = ref<Output<'compare_content_versions'> | null>(null)
const compared = ref({ from: '', to: '' })

const views = computed(() =>
  (['published', 'head'] as const).map((value) => ({
    label: m.value.versions.compareView[value],
    value,
  })),
)

async function load(cursor: string | null) {
  if (from.value === '' || to.value === '') return
  busy.value = true
  try {
    const page = await api.call('compare_content_versions', {
      collection: props.family,
      from: from.value,
      to: to.value,
      view: view.value,
      limit: 50,
      ...(cursor === null ? {} : { cursor }),
    })
    shown.value = appendComparison(cursor === null ? null : shown.value, page)
    compared.value = { from: from.value, to: to.value }
  } catch (error) {
    toast.add({
      title: m.value.versions.notCompared,
      description: error instanceof ApiError ? `${error.message} ${error.fix}` : String(error),
      color: 'error',
    })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="space-y-3">
    <h3 class="text-sm font-semibold">{{ m.versions.compareTitle }}</h3>
    <p class="text-sm text-muted">{{ m.versions.compareHelp }}</p>
    <div class="flex flex-wrap items-end gap-3">
      <UFormField :label="m.versions.compareFrom">
        <USelect v-model="from" :items="[...keys]" class="w-32 font-mono" />
      </UFormField>
      <UFormField :label="m.versions.compareTo">
        <USelect v-model="to" :items="[...keys]" class="w-32 font-mono" />
      </UFormField>
      <USelect v-model="view" :items="views" class="w-56" />
      <UButton
        :label="m.versions.compareAction"
        variant="outline"
        :loading="busy"
        :disabled="from === '' || to === '' || from === to"
        @click="load(null)"
      />
    </div>
    <div v-if="shown !== null" class="grid gap-4 md:grid-cols-2">
      <div v-for="side in ['from', 'to'] as const" :key="side" class="space-y-1">
        <h4 class="text-sm font-semibold">{{ m.versions.onlyIn(compared[side]) }}</h4>
        <p v-if="shown.onlyIn[side].length === 0" class="text-sm text-muted">
          {{ m.versions.noPages }}
        </p>
        <ul v-else class="text-sm">
          <li v-for="page in shown.onlyIn[side]" :key="`${page.pageKey}:${page.locale}`">
            <RouterLink
              class="font-mono hover:underline"
              :to="versionEntryPath(family, compared[side], page)"
            >
              {{ page.locale }}/{{ page.path ?? page.slug }}
            </RouterLink>
          </li>
        </ul>
      </div>
      <div class="space-y-1 md:col-span-2">
        <h4 class="text-sm font-semibold">{{ m.versions.changed }}</h4>
        <p v-if="shown.changed.length === 0" class="text-sm text-muted">{{ m.versions.noPages }}</p>
        <ul v-else class="divide-y divide-default rounded-md border border-default text-sm">
          <li
            v-for="page in shown.changed"
            :key="`${page.pageKey}:${page.locale}`"
            class="space-y-1 p-2"
          >
            <div class="flex flex-wrap gap-3 font-mono">
              <RouterLink
                class="hover:underline"
                :to="
                  versionEntryPath(family, compared.from, {
                    locale: page.locale,
                    slug: page.from.slug,
                  })
                "
              >
                {{ compared.from }} · {{ page.locale }}/{{ page.from.path ?? page.from.slug }}
              </RouterLink>
              <RouterLink
                class="hover:underline"
                :to="
                  versionEntryPath(family, compared.to, { locale: page.locale, slug: page.to.slug })
                "
              >
                {{ compared.to }} · {{ page.locale }}/{{ page.to.path ?? page.to.slug }}
              </RouterLink>
            </div>
            <div class="flex flex-wrap gap-1">
              <UBadge
                v-for="section in page.sections"
                :key="section.id"
                :label="`${section.heading ?? m.versions.intro}: ${m.versions.sectionChange[section.change]}`"
                variant="soft"
                color="neutral"
              />
            </div>
            <p v-if="page.fields.length > 0" class="text-xs text-muted">
              {{ m.versions.fields(page.fields.join(', ')) }}
            </p>
          </li>
        </ul>
      </div>
      <div class="space-y-1 md:col-span-2">
        <h4 class="text-sm font-semibold">{{ m.versions.identical }}</h4>
        <p v-if="shown.identical.length === 0" class="text-sm text-muted">
          {{ m.versions.noPages }}
        </p>
        <ul v-else class="text-sm">
          <li
            v-for="page in shown.identical"
            :key="`${page.pageKey}:${page.locale}`"
            class="flex flex-wrap gap-3 font-mono"
          >
            <RouterLink
              class="hover:underline"
              :to="
                versionEntryPath(family, compared.from, {
                  locale: page.locale,
                  slug: page.from.slug,
                })
              "
            >
              {{ compared.from }} · {{ page.locale }}/{{ page.from.path ?? page.from.slug }}
            </RouterLink>
            <RouterLink
              class="hover:underline"
              :to="
                versionEntryPath(family, compared.to, { locale: page.locale, slug: page.to.slug })
              "
            >
              {{ compared.to }} · {{ page.locale }}/{{ page.to.path ?? page.to.slug }}
            </RouterLink>
          </li>
        </ul>
      </div>
      <UButton
        v-if="shown.nextCursor !== null"
        :label="m.versions.compareMore"
        variant="outline"
        :loading="busy"
        @click="load(shown.nextCursor)"
      />
    </div>
  </section>
</template>
