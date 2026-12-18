import { useToast } from '@nuxt/ui/composables'
import { useQuery } from '@pinia/colada'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessages } from '../i18n/index.ts'
import { ApiError } from './api.ts'
import type { Draft, Held } from './draft.ts'
import {
  menuNames,
  NEW_CHANGESET,
  saveToChangeset,
  staleIn,
  type DefinitionKind,
  type Named,
} from './menus.ts'
import { usePicked } from './picked.ts'
import { operation } from './queries.ts'
import { api } from './session.ts'

interface Answered {
  readonly outcome: string
  readonly currentRevision?: number | undefined
}

export interface DefinitionWrite<Read, Answer extends Answered> {
  readonly form: Draft<Read>
  readonly reads: () => Promise<boolean>
  readonly revision: () => number
  readonly title: string
  readonly done: string
  readonly send: (changeset: string, held: Held<Read>) => Promise<Answer>
  readonly refusal: (answer: Answer) => string | null
  readonly start: () => void
  readonly seen?: (answer: Answer) => void
  readonly named?: Named
}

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

  function describe(error: unknown) {
    return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  }

  function failed(error: unknown) {
    toast.add({ title: m.value.definition.notSaved, description: describe(error), color: 'error' })
  }

  function refused<Read>(
    description: string,
    form: Draft<Read> | null,
    reads: () => Promise<boolean>,
  ) {
    const again =
      form === null
        ? null
        : form.again(async () => {
            if (busy.value) return
            busy.value = true
            try {
              await form.reload(reads)
            } finally {
              busy.value = false
            }
          })
    toast.add({
      title: m.value.definition.notSaved,
      description,
      color: 'warning',
      ...(again === null
        ? {}
        : { actions: [{ label: m.value.definition.reload, onClick: () => void again() }] }),
    })
  }

  async function write<Read, Answer extends Answered>(input: DefinitionWrite<Read, Answer>) {
    const { form, reads } = input
    const held = form.held()
    if (held === null) return refused(m.value.definition.conflict(input.revision()), form, reads)
    const asked = chosen.value
    busy.value = true
    input.start()
    try {
      const saved = await saveToChangeset(
        api,
        asked,
        input.title,
        (one) => input.send(one, held),
        input.named,
      )
      if (saved === null) return refused(m.value.definition.stale, null, reads)
      const { changeset, answer } = saved
      if (asked !== changeset) await pick(changeset)
      input.seen?.(answer)
      if (answer.outcome === 'recorded' || answer.outcome === 'unchanged') {
        await form.reload(reads)
        toast.add({
          title: answer.outcome === 'unchanged' ? m.value.definition.unchanged : input.done,
          color: 'success',
          actions: [
            {
              label: m.value.definition.openChangeset,
              to: { path: '/changesets', query: { id: changeset } },
            },
          ],
        })
      } else if (answer.outcome === 'conflict') {
        refused(m.value.definition.conflict(answer.currentRevision ?? 0), form, reads)
      } else {
        const refusal = input.refusal(answer)
        if (refusal !== null) refused(refusal, null, reads)
      }
    } catch (error) {
      failed(error)
    } finally {
      busy.value = false
    }
  }

  return { busy, chosen, pick, describe, failed, write }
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
      options.read(name.value ?? '', chosen.value === NEW_CHANGESET ? null : chosen.value),
    enabled: name.value !== null,
  }))
  const staleQuery = useQuery(() => ({
    key: ['stale', options.kind, name.value ?? '', chosen.value],
    query: () => staleIn(api, chosen.value, { kind: options.kind, name: name.value ?? '' }),
    enabled: name.value !== null && chosen.value !== NEW_CHANGESET,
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
    read: computed(() => query.data.value ?? null),
    stale: computed(() => chosen.value !== NEW_CHANGESET && staleQuery.data.value === true),
    open: (value: string) =>
      void router.replace({ query: { ...route.query, [options.param]: value } }),
  }
}
