import { expect, it } from 'vite-plus/test'
import { nextTick, ref } from 'vue'

import { useKept, useTypedOver } from '../app/lib/kept.ts'

it('keeps a name that is gone while something is typed in it, and lets it go once it is not', () => {
  const names = ref<readonly string[]>(['blog', 'reports'])
  const { shown, typing } = useKept(() => names.value)

  typing('reports', true)
  names.value = ['blog']
  expect(shown.value).toEqual(['blog', 'reports'])

  typing('reports', true)
  expect(shown.value).toEqual(['blog', 'reports'])

  typing('reports', false)
  expect(shown.value).toEqual(['blog'])
})

it('compares what is typed with the last read while the next one is not there', async () => {
  const read = ref<{ field: string } | null | undefined>(undefined)
  const field = ref('')
  const typed = useTypedOver(
    () => read.value,
    (stored) => field.value !== (stored?.field ?? ''),
  )
  field.value = 'kind'
  expect(typed.value).toBe(false)

  read.value = { field: 'tag' }
  await nextTick()
  expect(typed.value).toBe(true)

  read.value = undefined
  await nextTick()
  expect(typed.value).toBe(true)

  read.value = null
  await nextTick()
  expect(typed.value).toBe(true)

  field.value = ''
  expect(typed.value).toBe(false)
})
