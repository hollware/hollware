import type { Locale } from './useLocale'

export function useDocsVersion() {
  const route = useRoute()
  return computed(() => {
    const version = route.params['version']
    return typeof version === 'string' ? version : undefined
  })
}

export const versionQuery = (version: string | undefined) =>
  version === undefined ? {} : { contentVersion: version }

export async function useDocsVersions() {
  const { data } = await useHollwareSite()
  return computed(() => docsVersionsOf(data.value?.site))
}

export async function useDocsPages(locale: Locale, version: string | undefined) {
  const route = useRoute()
  const { m } = useLocale()
  const [own, english] = await Promise.all([
    useHollwareNavigation('docs', { locale, ...versionQuery(version) }),
    locale === 'en'
      ? null
      : useHollwareNavigation('docs', { locale: 'en', ...versionQuery(version) }),
  ])
  const failed = own.error.value ?? english?.error.value
  if (failed) failRead(failed, route.fullPath, m.value.docs.empty)
  return computed(() => docLinks(own.data.value, locale, english?.data.value ?? null))
}
