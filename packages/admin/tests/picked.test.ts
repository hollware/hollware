import { expect, it } from 'vite-plus/test'
import { computed, nextTick, ref } from 'vue'

import { usePicked } from '../app/lib/picked.ts'

it('stays on the first name it opened when that one is gone, until another is asked for', async () => {
  const names = ref<string[]>([])
  const asked = ref<string | null>(null)
  const picked = usePicked(
    () => asked.value,
    computed(() => names.value),
  )
  expect(picked.value).toBeNull()

  names.value = ['footer', 'main']
  await nextTick()
  expect(picked.value).toBe('footer')
  names.value = ['main']
  await nextTick()
  expect(picked.value).toBe('footer')
  asked.value = 'main'
  expect(picked.value).toBe('main')
})
