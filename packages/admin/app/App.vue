<script setup lang="ts">
import type { DropdownMenuItem, NavigationMenuItem } from '@nuxt/ui'
import { useQuery } from '@pinia/colada'
import { refDebounced, useDocumentVisibility, useIntervalFn } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { defineShortcuts, useToast } from '@nuxt/ui/composables'
import ShortcutsHelp from './components/ShortcutsHelp.vue'
import {
  currentLocale,
  LANGUAGES,
  setLocale,
  uiLocale,
  useMessages,
  type Locale,
} from './i18n/index.ts'
import { commandGroups } from './lib/commands.ts'
import { me, useSiteMenu, type Me } from './lib/me.ts'
import { openEntry } from './lib/open-entry.ts'
import { tellSignInTrouble } from './lib/guard.ts'
import { filesGone } from './lib/stale.ts'
import { releaseNotesUrl, type Release } from './lib/release.ts'
import { admin, operation } from './lib/queries.ts'
import { settingsGroups } from './lib/settings.ts'
import { KIND_ICON, kindOf } from './lib/singleton.ts'
import { api, auth } from './lib/session.ts'

const route = useRoute()
const m = useMessages()
const toast = useToast()
async function chooseLanguage(locale: Locale) {
  try {
    await setLocale(locale)
  } catch {}
}
watch(
  filesGone,
  (times) => {
    if (times === 0) return
    toast.add({
      id: 'files-gone',
      title: m.value.filesGone.title,
      description: m.value.filesGone.body,
      color: 'warning',
      duration: 0,
      actions: [{ label: m.value.filesGone.again, onClick: () => window.location.reload() }],
    })
  },
  { immediate: true },
)
tellSignInTrouble(
  toast,
  () => m.value.pane.tryAgain,
  () => window.location.reload(),
)
const signed = computed(() => route.matched.length > 0 && route.meta['open'] !== true)

const meQuery = useQuery({ ...admin<Me>('me'), enabled: signed })
watch(
  () => meQuery.data.value,
  (read) => {
    if (read !== undefined) me.value = read
  },
  { immediate: true },
)

const releaseQuery = useQuery({
  ...admin<Release>('version'),
  enabled: signed,
  staleTime: 3_600_000,
})
const release = computed(() => releaseQuery.data.value)
const update = computed(() =>
  release.value?.newer === true && release.value.latest !== null ? release.value.latest : null,
)

const waitingQuery = useQuery({
  ...operation('list_reviews', { status: 'pending', limit: 50 }),
  enabled: signed,
})
const siteQuery = useQuery({ ...operation('describe_site', {}), enabled: signed })
const pending = computed(() => waitingQuery.data.value?.reviews.length ?? 0)
const collections = computed(
  () => siteQuery.data.value?.site.collections.map((collection) => collection.name) ?? [],
)

const visibility = useDocumentVisibility()
useIntervalFn(() => {
  if (signed.value && visibility.value === 'visible') void waitingQuery.refetch()
}, 30_000)

const roleKey = computed(
  () => me.value?.sites.find((membership) => membership.site === me.value?.site)?.role ?? '',
)
const role = computed(() => m.value.roles[roleKey.value] ?? roleKey.value)

const siteItems = useSiteMenu()

const inSettings = computed(() => route.path.startsWith('/settings'))
const settingsLinks = computed<NavigationMenuItem[][]>(() =>
  settingsGroups(me.value?.scopes ?? []).map((group) => [
    { label: m.value.settings.groups[group.key], type: 'label' },
    ...group.sections.map((section) => ({
      label: m.value.settings.sections[section.key],
      icon: section.icon,
      to: section.to,
      exact: section.exact,
    })),
  ]),
)

const links = computed<NavigationMenuItem[][]>(() => [
  [
    { label: m.value.nav.home, icon: 'i-lucide-house', to: '/', exact: true },
    {
      label: m.value.nav.reviews,
      icon: 'i-lucide-inbox',
      to: '/reviews',
      ...(pending.value > 0 ? { badge: String(pending.value) } : {}),
    },
    { label: m.value.nav.changesets, icon: 'i-lucide-layers', to: '/changesets' },
    {
      label: m.value.nav.entries,
      icon: 'i-lucide-file-text',
      to: '/entries',
      active: route.path === '/entries' && route.query['collection'] === undefined,
    },
    { label: m.value.nav.images, icon: 'i-lucide-image', to: '/images' },
  ],
  [
    { label: m.value.nav.collections, type: 'label' },
    ...(siteQuery.data.value?.site.collections ?? []).map((collection) => {
      const kind = kindOf(collection)
      return {
        label: collection.name,
        icon: KIND_ICON[kind],
        ...(kind === 'list' ? {} : { badge: m.value.singleton.kinds[kind] }),
        to: { path: '/entries', query: { collection: collection.name } },
        active:
          (route.path === '/entries' && route.query['collection'] === collection.name) ||
          (kind !== 'list' && route.path.startsWith(`/entries/${collection.name}/`)),
      }
    }),
  ],
  [
    {
      label: m.value.nav.settings,
      icon: 'i-lucide-settings',
      to: '/settings',
    },
  ],
])

const shortcutsOpen = ref(false)
const router = useRouter()
defineShortcuts({
  c: () => void router.push('/entries/new'),
  'g-h': () => void router.push('/'),
  'g-e': () => void router.push('/entries'),
  'g-r': () => void router.push('/reviews'),
  'g-i': () => void router.push('/images'),
  'g-s': () => void router.push('/settings'),
  '?': () => {
    shortcutsOpen.value = true
  },
})

const searchOpen = ref(false)
const term = ref('')
const query = refDebounced(
  computed(() => term.value.trim()),
  250,
)
const foundQuery = useQuery(() => ({
  ...operation('search', { query: query.value, limit: 8 }),
  enabled: query.value.length >= 2,
}))
const found = computed(() =>
  query.value.length >= 2 ? (foundQuery.data.value?.results ?? []) : [],
)
const searching = computed(() => foundQuery.isLoading.value)
const draftsQuery = useQuery(() => ({
  key: ['drafts', ...collections.value],
  query: async () =>
    (
      await Promise.all(
        collections.value.map((collection) =>
          api.call('list_entries', { collection, status: 'draft', limit: 100 }),
        ),
      )
    ).flatMap((list) => list.entries),
  enabled: searchOpen.value && collections.value.length > 0,
}))

const searchGroups = computed(() =>
  commandGroups(
    {
      query: term.value,
      site: me.value?.site ?? null,
      role: roleKey.value === '' ? null : roleKey.value,
      scopes: me.value?.scopes ?? [],
      sites: me.value?.sites ?? [],
      collections: collections.value,
      entry: openEntry.value,
      found: found.value,
      drafts: draftsQuery.data.value ?? [],
      waiting: waitingQuery.data.value?.reviews ?? [],
      switchSite: (site) => void auth.switchSite(site, '/admin/'),
    },
    m.value,
  ),
)

const personItems = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: me.value?.user?.name ?? m.value.person.you,
      description: m.value.person.roleOf(role.value, me.value?.site ?? ''),
      type: 'label',
    },
  ],
  [
    { label: m.value.person.account, icon: 'i-lucide-circle-user', to: '/settings/account' },
    { label: m.value.nav.settings, icon: 'i-lucide-settings', to: '/settings' },
    {
      label: m.value.shortcuts.title,
      icon: 'i-lucide-keyboard',
      kbds: ['?'],
      onSelect: () => {
        shortcutsOpen.value = true
      },
    },
    {
      label: m.value.person.language,
      icon: 'i-lucide-languages',
      children: [
        LANGUAGES.map(({ locale, name }) => ({
          label: name,
          type: 'checkbox' as const,
          checked: currentLocale.value === locale,
          onSelect: () => void chooseLanguage(locale),
        })),
      ],
    },
  ],
  [
    {
      label: m.value.person.signOut,
      icon: 'i-lucide-log-out',
      onSelect: () => void auth.signOut(),
    },
  ],
])

const initial = computed(() => (me.value?.user?.name ?? '?').trim().charAt(0).toUpperCase())
</script>

<template>
  <UApp :locale="uiLocale">
    <RouterView v-if="route.meta['open'] === true" />
    <UDashboardGroup v-else unit="rem">
      <a
        href="#dashboard-panel-main"
        class="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-default focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-highlighted focus:ring-2 focus:ring-primary"
        >{{ m.nav.skip }}</a
      >
      <UDashboardSidebar
        id="admin"
        role="navigation"
        :aria-label="m.nav.admin"
        collapsible
        resizable
        :default-size="15"
        :min-size="12"
        :max-size="22"
        class="bg-elevated/25"
        :ui="{ footer: 'border-t border-default' }"
      >
        <template #header="{ collapsed }">
          <UDropdownMenu :items="siteItems" :content="{ align: 'start' }" :ui="{ content: 'w-56' }">
            <UButton
              color="neutral"
              variant="ghost"
              block
              :square="collapsed"
              :trailing-icon="collapsed ? undefined : 'i-lucide-chevrons-up-down'"
              class="data-[state=open]:bg-elevated"
              :ui="{ trailingIcon: 'text-dimmed ms-auto' }"
              :aria-label="`${me?.site ?? 'Hollware'} · ${m.nav.site}`"
            >
              <svg
                viewBox="0 0 204 243"
                class="h-5 w-auto shrink-0 fill-secondary"
                aria-hidden="true"
              >
                <path
                  fill-rule="evenodd"
                  d="M109.3 17.8c-7.4 7.2-10.8 18-8.4 26.9 1.4 5.2 7.6 13.1 13.3 17 25.5 17.3 35.6 26.4 44.6 40.3 8.9 13.8 14.9 35.1 13.7 48.5-2.1 22.1-9.5 38.7-23.9 53.1-10.8 10.7-22.3 17.5-35.7 20.9-8.7 2.3-8.9 1.9-1.4-3.1 8.1-5.2 12.3-9.1 17-15.4 5.4-7.4 8.4-16.6 4.2-13.2-3 2.5-15 8.2-17.2 8.2-1.3 0-3.8 1.5-5.8 3.5-4.4 4.4-6.3 4.4-8.1 0-.5-1.17-1-2.33-1.5-3.5-2.97 0-5.93 0-8.9 0-2.93 0-5.87 0-8.8 0-.57 1.17-1.13 2.33-1.7 3.5-.9 1.9-2.2 3.5-2.8 3.5-.7 0-2.9-1.8-4.9-4-2.1-2.3-4.6-4-5.9-4-3 0-14.1-4.7-16.7-7.1-2.8-2.6-3.7-2.4-2.9 .8 2.3 9.5 14.4 22.5 26.8 29 4.5 2.3 1.8 2.8-5 .8-24.4-7.1-45.8-28.3-51.7-51.2-2-7.5-2-21-.2-28 3.2-11.8 14.6-27 24.7-32.9 3-1.7 9.2-5.3 13.8-8 4.5-2.7 9.9-6.4 11.8-8.3 1.2-1.17 2.4-2.33 3.6-3.5-.23 1.6-.47 3.2-.7 4.8-.4 2.6-1.9 7.7-3.2 11.4-6.8 17.9-3 30 10.9 34.7 4 1.3 4.9 1.3 8.3-.1 2.2-.9 5.8-3.4 8.2-5.7 7.3-7.1 8.9-17.3 5.2-33.2-2.6-10.9-7.2-20-15.4-30-8.1-9.8-10.1-15.2-9.3-24.2 1.3-13.5 14-27.6 30.1-33.3 7.6-2.7 8.3-2.4 3.9 1.8zM137.2 151.8c-5.9 9.1-12.8 15-28 24.1-8.3 5-8.9 5.6-7.1 7.8 4.1 4.9 18.9 7.3 27.1 4.4 9-3 15.8-13.9 15.8-25.1 0-4.9-2.4-14.5-3.9-15.5-.5-.2-2.3 1.6-3.9 4.3zM41.2 155.2c-2.6 7.5-2.7 9.7-.6 16.7 2.6 8.9 10.9 16.2 20.2 17.7 8.3 1.3 20.2-3.3 20.2-7.9 0-.7-1.7-2.1-3.7-3.1-8.7-4.1-22.5-14.8-26.9-20.8-2.4-3.3-4.4-6.6-4.4-7.4 0-.8-.6-1.4-1.3-1.4-.7 0-2.3 2.8-3.5 6.2z"
                />
              </svg>
              <span v-if="!collapsed" class="truncate font-semibold text-highlighted">{{
                me?.site ?? 'Hollware'
              }}</span>
            </UButton>
          </UDropdownMenu>
        </template>

        <template #default="{ collapsed }">
          <template v-if="inSettings">
            <UButton
              :label="collapsed ? undefined : m.settings.back"
              :aria-label="collapsed ? m.settings.back : undefined"
              icon="i-lucide-arrow-left"
              color="neutral"
              variant="ghost"
              :square="collapsed"
              block
              class="justify-start"
              to="/"
            />
            <UNavigationMenu
              v-for="(group, index) in settingsLinks"
              :key="index"
              as="div"
              :collapsed="collapsed"
              :items="group"
              orientation="vertical"
              tooltip
              popover
            />
          </template>
          <template v-else>
            <UDashboardSearchButton :collapsed="collapsed" class="bg-transparent ring-default" />
            <UButton
              :label="collapsed ? undefined : m.entries.newEntry"
              :aria-label="collapsed ? m.entries.newEntry : undefined"
              icon="i-lucide-square-pen"
              color="neutral"
              variant="ghost"
              :square="collapsed"
              block
              class="justify-start"
              to="/entries/new"
            >
              <template v-if="!collapsed" #trailing>
                <UKbd value="C" class="ms-auto" />
              </template>
            </UButton>
            <UNavigationMenu
              v-for="(group, index) in links"
              :key="index"
              as="div"
              :collapsed="collapsed"
              :items="group"
              orientation="vertical"
              tooltip
              popover
              :class="index === links.length - 1 ? 'mt-auto' : undefined"
            />
          </template>
        </template>

        <template #footer="{ collapsed }">
          <div class="flex w-full flex-col gap-1">
            <UButton
              v-if="update !== null"
              :to="releaseNotesUrl(update)"
              target="_blank"
              rel="noopener noreferrer"
              :label="collapsed ? undefined : m.release.available(update)"
              :aria-label="m.release.notes(update)"
              icon="i-lucide-circle-arrow-up"
              color="primary"
              variant="soft"
              size="sm"
              :square="collapsed"
              block
              class="justify-start"
              data-testid="release-available"
            />
            <p
              v-if="release !== undefined && !collapsed"
              class="px-2.5 font-mono text-xs text-dimmed"
              data-testid="release-installed"
            >
              {{ m.release.installed(release.installed) }}
            </p>
            <UDropdownMenu
              :items="personItems"
              :content="{ align: 'start', side: 'top' }"
              :ui="{ content: 'w-56' }"
            >
              <UButton
                color="neutral"
                variant="ghost"
                block
                :square="collapsed"
                class="data-[state=open]:bg-elevated"
                :aria-label="collapsed ? `${me?.user?.name ?? m.person.you} · ${role}` : undefined"
              >
                <UAvatar :text="initial" size="2xs" aria-hidden="true" />
                <span v-if="!collapsed" class="truncate">{{ me?.user?.name ?? m.person.you }}</span>
                <span v-if="!collapsed" class="ms-auto font-mono text-xs text-muted">{{
                  role
                }}</span>
              </UButton>
            </UDropdownMenu>
          </div>
        </template>
      </UDashboardSidebar>

      <UDashboardSearch
        v-model:open="searchOpen"
        v-model:search-term="term"
        :groups="searchGroups"
        :loading="searching"
        :color-mode="false"
        :placeholder="m.search.placeholder"
      />

      <UDashboardPanel v-if="me === null" id="main">
        <template #body>
          <UAlert
            v-if="meQuery.error.value !== null"
            color="error"
            :title="m.account.failed"
            :actions="[
              {
                label: m.pane.tryAgain,
                loading: meQuery.asyncStatus.value === 'loading',
                onClick: () => void meQuery.refetch(),
              },
            ]"
          />
          <p v-else role="status">{{ m.common.loading }}</p>
        </template>
      </UDashboardPanel>
      <RouterView v-else />
      <ShortcutsHelp v-model:open="shortcutsOpen" />
    </UDashboardGroup>
  </UApp>
</template>
