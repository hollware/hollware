import { expect, it } from 'vite-plus/test'
import { ref } from 'vue'

import { useKept } from '../app/lib/kept.ts'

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
