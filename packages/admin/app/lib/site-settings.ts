import { useToast } from '@nuxt/ui/composables/useToast'
import { useQuery } from '@pinia/colada'
import { computed } from 'vue'
import { useMessages } from '../i18n/index.ts'
import type { Output } from './api.ts'
import { arrived, useDraft, type Draft, type DraftOptions } from './draft.ts'
import { operation } from './queries.ts'
import { api } from './session.ts'
import { useStructureChange } from './structure.ts'

export type Structure = Output<'get_structure'>
export type Definition = Structure['definition']

export type SettingsForm<Part> = Omit<DraftOptions<Definition, Part>, 'read' | 'at'>

const NO_FORM: SettingsForm<null> = { part: () => null, fill: () => {}, values: () => null }

export function useSiteSettings() {
  const toast = useToast()
  const m = useMessages()
  const query = useQuery(operation('get_structure', {}))
  const structure = computed(() => query.data.value ?? null)

  const read = () => arrived(query.refetch())
  let saving: Draft<Structure> | null = null
  let landed = false

  const change = useStructureChange(async (answer) => {
    landed = true
    await saving?.reload(read)
    toast.add({
      title:
        answer.outcome === 'updated' ? m.value.common.savedApplies : m.value.common.nothingChanged,
      color: 'success',
    })
  })

  async function load() {
    if (saving === null || change.busy.value) return
    change.busy.value = true
    try {
      if (await saving.reload(read)) change.conflict.value = false
    } finally {
      change.busy.value = false
    }
  }

  function section<Part>({ part, fill, values }: SettingsForm<Part>) {
    const draft = useDraft<Structure, Part>({
      read: () => query.data.value,
      part: (read) => part(read.definition),
      fill,
      values,
    })
    async function save(next: (definition: Definition) => Definition): Promise<boolean> {
      if (change.busy.value || change.impact.value !== null) return false
      saving = draft
      const held = draft.held()
      if (held === null) {
        change.conflict.value = true
        return false
      }
      const { version } = held.read
      const definition = next(held.read.definition)
      landed = false
      await change.run((confirm) => api.call('update_site', { version, definition, confirm }))
      return landed
    }
    function drop() {
      draft.drop()
      if (saving !== draft) return
      saving = null
      change.conflict.value = false
    }
    return { save, drop }
  }

  return { structure, change, load, section, whole: () => section(NO_FORM) }
}
