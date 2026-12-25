import { describe, expect, it } from 'vite-plus/test'
import { checkPlacedStores, PLACED } from '../guards/placed-stores.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles } from '../support/repo.ts'

describe('placed stores', () => {
  it('the server opens the store of a site only next to its database', () => {
    const sources = readRepoFiles((path) => /^packages\/server\/src\/.+\.ts$/.test(path))
    expect(sources.map((source) => source.path)).toContain(PLACED)
    expect(describeViolations(checkPlacedStores(sources))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('reports a store opened elsewhere, by any of its ids', () => {
      const rules = (path: string, text: string) =>
        checkPlacedStores([file(path, text)]).map(({ rule }) => rule)
      for (const text of [
        'env.SITES.get(env.SITES.idFromName(site)).wake(site)',
        'SITES.getByName(site)',
        'SITES.get(SITES.idFromString(id))',
        'SITES.get(SITES.newUniqueId())',
        'env.SITES.get(id).wake(site)',
        'env.SITES?.get(id)',
        "SITES.jurisdiction('eu')",
      ]) {
        expect(rules('packages/server/src/cron.ts', text)).toEqual(['placed-stores/unplaced'])
      }
      expect(rules('packages/server/src/cron.ts', 'atSite(env, site, wake)')).toEqual([])
      expect(rules(PLACED, 'SITES.get(SITES.idFromName(site), near)')).toEqual([])
    })
  })
})
