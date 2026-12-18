import { expect, it } from 'vite-plus/test'

import { latestOf } from '../app/lib/latest.ts'

it('applies what was asked for last, however late another arrives', async () => {
  const arrivals = new Map<string, (value: string) => void>()
  const applied: string[] = []
  const choose = latestOf(
    (key: string) => new Promise<string>((arrive) => arrivals.set(key, arrive)),
    (key, value) => applied.push(`${key} ${value}`),
  )
  const first = choose('es')
  const second = choose('en')

  arrivals.get('en')?.('English')
  arrivals.get('es')?.('Español')
  await Promise.all([first, second])

  expect(applied).toEqual(['en English'])
})
