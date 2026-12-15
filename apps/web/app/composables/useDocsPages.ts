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
  const own = await useHollwareNavigation('docs', { locale, ...versionQuery(version) })
  if (own.error.value) failRead(own.error.value, route.fullPath, m.value.docs.empty)
  return computed(() => docLinks(own.data.value, locale))
}
