import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessages } from '../i18n/index.ts'
import { definitionWriter } from './definition-writer.ts'
import {
  alertOf,
  menuNames,
  NEW_CHANGESET,
  withStale,
  writable,
  type DefinitionKind,
} from './menus.ts'
import { usePicked } from './picked.ts'
import { operation } from './queries.ts'
import { api } from './session.ts'

export type { DefinitionWrite } from './definition-writer.ts'

export function useDefinitionWrite() {
  const m = useMessages()
  const toast = useToast()
  const route = useRoute()
  const router = useRouter()
  const busy = ref(false)
  const chosen = computed(() => {
    const value = route.query['changeset']
    return typeof value === 'string' && value !== '' ? value : NEW_CHANGESET
  })

  function pick(value: string) {
    return router.replace({
      query: { ...route.query, changeset: value === NEW_CHANGESET ? undefined : value },
    })
  }

  return {
    busy,
    chosen,
    pick,
    ...definitionWriter({
      api,
      text: () => m.value.definition,
      chosen: () => chosen.value,
      pick,
      notify: (notice) => void toast.add(notice),
      busy,
    }),
  }
}

export function useDefinitionPage<Answer>(options: {
  readonly param: string
  readonly kind: DefinitionKind
  readonly read: (name: string, changeset: string | null) => Promise<Answer>
}) {
  const m = useMessages()
  const route = useRoute()
  const router = useRouter()
  const writes = useDefinitionWrite()
  const { chosen } = writes
  const siteQuery = useQuery(operation('describe_site', {}))
  const site = computed(() => siteQuery.data.value?.site ?? null)
  const described = computed(() => site.value?.[options.kind] ?? [])
  const name = usePicked(() => {
    const value = route.query[options.param]
    return typeof value === 'string' && value !== '' ? value : null
  }, described)
  const openQuery = useQuery(operation('list_changesets', { status: 'open', limit: 100 }))
  const query = useQuery(() => ({
    key: [options.param, name.value ?? '', chosen.value],
    query: () =>
      withStale(api, chosen.value, options.kind, name.value ?? '', options.read, m.value),
    enabled: name.value !== null,
  }))
  return {
    ...writes,
    siteQuery,
    site,
    name,
    names: computed(() => menuNames(described.value, name.value)),
    changesets: computed(() => [
      { label: m.value.definition.newChangeset, value: NEW_CHANGESET },
      ...(openQuery.data.value?.changesets ?? []).map((one) => ({
        label: one.title,
        value: one.id,
      })),
    ]),
    query,
    read: computed(() => query.data.value?.read ?? null),
    locked: computed(() => !writable(chosen.value, query)),
    alert: computed(() =>
      alertOf(query.error.value, query.data.value?.stale, m.value, () => void query.refetch()),
    ),
    siteAlert: computed(() =>
      alertOf(siteQuery.error.value, false, m.value, () => void siteQuery.refetch()),
    ),
    open: (value: string) =>
      void router.replace({ query: { ...route.query, [options.param]: value } }),
  }
}
