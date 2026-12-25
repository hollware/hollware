import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { contentStore, siteDb } from '../../src/site/content.ts'
import { atSite, hintOf } from '../../src/site/near.ts'
import { structureOf } from '../../src/http/operation-context.ts'
import { seedSite } from '../support/sites.ts'

const NOW = new Date('2026-12-25T00:00:00.000Z')

function served(region: () => string | undefined) {
  const asked: unknown[] = []
  const opened: unknown[] = []
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property !== 'prepare') return Reflect.get(target, property).bind(target)
      return (query: string) =>
        query === 'SELECT 1'
          ? {
              run: async () => {
                asked.push(query)
                return { meta: { served_by_region: region() } }
              },
            }
          : target.prepare(query)
    },
  })
  const SITES = new Proxy(env.SITES, {
    get(target, property) {
      if (property !== 'get') return Reflect.get(target, property).bind(target)
      return (id: DurableObjectId, options: DurableObjectNamespaceGetDurableObjectOptions) => {
        opened.push(options)
        return target.get(id, options)
      }
    },
  })
  return { asked, opened, bindings: { ...env, DB, SITES } }
}

it('opens the store of a site next to the primary of the database, on every way to it, asking where it is once', async () => {
  const key = `near-${crypto.randomUUID().slice(0, 8)}`
  await seedSite(env.DB, key)
  const { asked, opened, bindings } = served(() => 'ENAM')

  await siteDb(bindings, key).prepare('SELECT 1').all()
  await contentStore(bindings).lookup(key).translations('docs', 'none')
  await structureOf(
    { clock: { now: () => NOW }, log: () => undefined },
    { ...bindings, HOLLWARE_PUBLIC_URL: 'https://hollware.test' },
  ).wake?.(key)

  expect(opened).toEqual([
    { locationHint: 'enam' },
    { locationHint: 'enam' },
    { locationHint: 'enam' },
  ])
  expect(asked).toEqual(['SELECT 1'])
})

it('opens no store while the database does not say where it is, and asks again at the next call', async () => {
  let down = true
  const { opened, bindings } = served(() => {
    if (down) throw new Error('D1 is unavailable')
    return 'WEUR'
  })

  await expect(atSite(bindings, 'near-down', async () => 'opened')).rejects.toThrow(
    'D1 is unavailable',
  )
  const before = [...opened]
  down = false
  const answer = await atSite(bindings, 'near-down', async () => 'opened')

  expect([before, answer, opened]).toEqual([[], 'opened', [{ locationHint: 'weur' }]])
})

it('hints each region of a database, and none it does not know', () => {
  expect(['WNAM', 'ENAM', 'WEUR', 'EEUR', 'APAC', 'OC', 'MOON', '', undefined].map(hintOf)).toEqual(
    [
      { locationHint: 'wnam' },
      { locationHint: 'enam' },
      { locationHint: 'weur' },
      { locationHint: 'eeur' },
      { locationHint: 'apac' },
      { locationHint: 'oc' },
      {},
      {},
      {},
    ],
  )
})
