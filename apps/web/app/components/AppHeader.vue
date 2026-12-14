<script setup lang="ts">
const route = useRoute()
const { locale, m, to } = useLocale()
const settings = await useSettings()
const version = useDocsVersion()
const { data } = useHollwareNavigation(
  'docs',
  () => ({ locale: locale.value, ...versionQuery(version.value) }),
  { lazy: true },
)
const { data: english } = useHollwareNavigation(
  'docs',
  () => ({ locale: 'en', ...versionQuery(version.value) }),
  { lazy: true },
)
const pages = computed(() =>
  docLinks(data.value, locale.value, locale.value === 'en' ? null : (english.value ?? null)),
)

const links = computed(() =>
  settings.value.navigation.map((link) => ({
    label: link.label,
    to: link.href,
    ...(isExternal(link.href) ? { target: '_blank' } : {}),
  })),
)

const other = computed(() => pathIn(locale.value === 'en' ? 'es' : 'en', basePath(route.path)))
const inDocs = computed(() => /^\/(es\/)?(docs|reference)/.test(route.path))
</script>

<template>
  <UHeader :to="to('/')" :title="settings.title" class="backdrop-blur-md bg-default/70">
    <template #title>
      <AppLogo />
    </template>

    <UNavigationMenu :items="links" variant="link" />

    <template #right>
      <UButton
        :to="other"
        :label="m.language.switchTo"
        :aria-label="m.language.switch"
        :hreflang="locale === 'en' ? 'es' : 'en'"
        icon="i-lucide-languages"
        color="neutral"
        variant="ghost"
      />
      <UButton
        to="https://github.com/hollware/hollware"
        target="_blank"
        icon="i-lucide-github"
        color="neutral"
        variant="ghost"
        :aria-label="m.nav.github"
      />
    </template>

    <template #body>
      <UNavigationMenu :items="links" orientation="vertical" class="-mx-2.5" />
      <template v-if="inDocs">
        <USeparator class="my-5" />
        <DocsSidebar :pages="pages" />
      </template>
    </template>
  </UHeader>
</template>
