import { env } from 'cloudflare:workers'
import { expect, it, onTestFinished, vi } from 'vitest'
import { contentStore, siteDb } from '../../src/site/content.ts'
import { atSite, hintOf } from '../../src/site/near.ts'
import { structureOf } from '../../src/http/operation-context.ts'
import { seedSite } from '../support/sites.ts'

const NOW = new Date('2026-12-25T00:00:00.000Z')

function served(region: () => string | undefined | Promise<string>) {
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
                return { meta: { served_by_region: await region() } }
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
    { waitUntil: () => undefined },
  ).wake?.(key)

  expect(opened).toEqual([
    { locationHint: 'enam' },
    { locationHint: 'enam' },
    { locationHint: 'enam' },
  ])
  expect(asked).toEqual(['SELECT 1'])
})

const unplaced = (site: string, message: string) => ({ kind: 'store_unplaced', site, message })

function logs() {
  const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  onTestFinished(() => logged.mockRestore())
  return () => logged.mock.calls.map(([line]): unknown => JSON.parse(String(line)))
}

it('opens the store with no hint while the database fails, names each site it opened so once, and asks again after thirty seconds', async () => {
  const logged = logs()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  onTestFinished(() => void vi.useRealTimers())
  let down = true
  const { asked, opened, bindings } = served(() => {
    if (down) throw new Error('D1 is unavailable')
    return 'WEUR'
  })
  const open = (after: number, site = 'near-down') => {
    vi.setSystemTime(NOW.getTime() + after)
    return atSite(bindings, site, async () => 'opened')
  }

  const during = await Promise.all([open(0), open(0)])
  during.push(await open(29_998, 'near-new'), await open(29_999))
  expect(asked).toHaveLength(2)
  during.push(await open(30_000))
  expect(asked).toHaveLength(3)
  down = false
  const after = await open(60_000)

  expect([...during, after]).toEqual(['opened', 'opened', 'opened', 'opened', 'opened', 'opened'])
  expect(opened).toEqual([{}, {}, {}, {}, {}, { locationHint: 'weur' }])
  expect(logged()).toEqual([
    unplaced('near-down', 'Error: D1 is unavailable'),
    unplaced('near-new', 'Error: D1 is unavailable'),
  ])
})

it('makes the store of a new site only near a database that answers, while other opens and wakes still go without it', async () => {
  logs()
  const key = `near-${crypto.randomUUID().slice(0, 8)}`
  await seedSite(env.DB, key)
  let down = true
  const { opened, bindings } = served(() => {
    if (down) throw new Error('D1 is unavailable')
    return 'ENAM'
  })
  await atSite(bindings, 'near-before', async () => 'opened')
  down = false
  await atSite(bindings, 'near-resting', async () => 'opened')

  const background: Promise<unknown>[] = []
  const structure = structureOf(
    { clock: { now: () => NOW }, log: () => undefined },
    { ...bindings, HOLLWARE_PUBLIC_URL: 'https://hollware.test' },
    { waitUntil: (work) => void background.push(work) },
  )
  await structure.wake?.(key)
  down = true
  structure.place?.(key)
  await Promise.all(background)
  expect(opened).toEqual([{}, {}, {}])
  down = false
  structure.place?.(key)
  await Promise.all(background)

  expect(opened).toEqual([{}, {}, {}, { locationHint: 'enam' }])
})

it('waits two seconds for the database, then opens the store with no hint, and takes the region that comes late', async () => {
  const logged = logs()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => void vi.useRealTimers())
  const late = Promise.withResolvers<string>()
  const { asked, opened, bindings } = served(() => late.promise)
  const open = () => atSite(bindings, 'near-late', async () => 'opened')

  const waiting = open()
  await vi.advanceTimersByTimeAsync(1_999)
  expect(opened).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  await waiting
  expect(opened).toEqual([{}])
  expect(logged()).toEqual([unplaced('near-late', 'Error: D1 did not answer in 2000 ms')])

  late.resolve('APAC')
  await vi.advanceTimersByTimeAsync(0)
  await open()
  expect(opened).toEqual([{}, { locationHint: 'apac' }])
  expect(asked).toEqual(['SELECT 1'])
})

it('names a site it opens while the database is in a region it does not know, and leaves a new one unmade', async () => {
  const logged = logs()
  const { opened, bindings } = served(() => 'MOON')
  const background: Promise<unknown>[] = []

  structureOf(
    { clock: { now: () => NOW }, log: () => undefined },
    { ...bindings, HOLLWARE_PUBLIC_URL: 'https://hollware.test' },
    { waitUntil: (work) => void background.push(work) },
  ).place?.('near-moon')
  await Promise.all(background)
  expect(opened).toEqual([])
  await atSite(bindings, 'near-moon', async () => 'opened')

  expect(opened).toEqual([{}])
  expect(logged()).toEqual([unplaced('near-moon', 'Error: D1 is in an unknown region, MOON')])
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
