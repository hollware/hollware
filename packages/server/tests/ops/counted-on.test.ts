import { expect, it } from 'vite-plus/test'

import { countedOn } from '../../src/ops/changeset.ts'

it('counts on every path an entry was read at, once each', async () => {
  const paths = ['ana', 'anita', 'ana']
  const counted = countedOn({
    lookupMany: async () => [
      { id: 'ent_1', status: 'published', translationGroup: null, slugPath: paths.shift() ?? '' },
      { id: 'ent_2', status: 'draft', translationGroup: null, slugPath: 'draft' },
      null,
    ],
    translations: async () => [],
  })

  for (let reads = 0; reads < 3; reads += 1) await counted.entries.lookupMany([])

  expect(counted.targets()).toEqual([
    { id: 'ent_1', slugPath: 'ana' },
    { id: 'ent_1', slugPath: 'anita' },
  ])
})
