import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    prefix: { type: 'string', default: '' },
    token: { type: 'string' },
    'solo-entries': { type: 'string', default: '10000' },
    sites: { type: 'string', default: '50' },
    'site-entries': { type: 'string', default: '1000' },
    iterations: { type: 'string', default: '200' },
    writers: { type: 'string', default: '20' },
    backends: { type: 'string', default: 'd1-shared,d1-per-site,do-sqlite' },
  },
})
if (values.url === undefined) throw new Error('--url is required')
const base = values.url.replace(/\/$/, '') + values.prefix
const soloEntries = Number(values['solo-entries'])
const siteCount = Number(values.sites)
const siteEntries = Number(values['site-entries'])
const iterations = Number(values.iterations)
const writers = Number(values.writers)
const backends = values.backends.split(',')

async function call<Answer>(path: string, body: unknown): Promise<Answer> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(values.token === undefined ? {} : { authorization: `Bearer ${values.token}` }),
      },
      body: JSON.stringify(body),
    })
    if (response.ok) return (await response.json()) as Answer
    const text = await response.text()
    if (attempt >= 3) throw new Error(`${path} answered ${response.status}: ${text.slice(0, 300)}`)
  }
}

async function seed(backend: string, site: string, entries: number): Promise<void> {
  await call('/site', { backend, site })
  for (let from = 0; from < entries; from += 500) {
    await call('/seed', { backend, site, from, count: Math.min(500, entries - from) })
  }
}

function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted.at(Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))) ?? NaN
}

type Samples = Record<'write' | 'seal' | 'pointer' | 'activate' | 'read' | 'cachedRead', number[]>

async function runs(backend: string, sites: string[], entries: number): Promise<Samples> {
  const all: Samples = { write: [], seal: [], pointer: [], activate: [], read: [], cachedRead: [] }
  for (let done = 0; done < iterations; done += 25) {
    const part = await call<Samples>('/run', {
      backend,
      sites: sites.slice(done % sites.length).concat(sites.slice(0, done % sites.length)),
      site: sites[0],
      entries,
      iterations: Math.min(25, iterations - done),
    })
    for (const key of Object.keys(all) as (keyof Samples)[]) all[key].push(...part[key])
  }
  return all
}

const rows: string[] = []
const ms = (value: number) => value.toFixed(1)
const stamp = Date.now().toString(36)

await call('/migrate', { backend: 'd1-shared' })
for (const backend of backends) {
  const solo = `solo-${stamp}`
  const multi = Array.from({ length: siteCount }, (_, index) => `multi-${stamp}-${index}`)
  const seedStart = performance.now()
  await seed(backend, solo, soloEntries)
  const soloSeed = performance.now() - seedStart
  for (const site of multi) await seed(backend, site, siteEntries)
  const soloRuns = await runs(backend, [solo], soloEntries)
  const multiRuns = await runs(backend, multi, siteEntries)
  const contention = await call<{
    total: number
    landed: number[]
    attempts: number[]
    activations: number
  }>('/contend', { backend, site: solo, writers })
  const soloSize = await call<{ bytes: number }>('/size', { backend, site: solo })
  for (const [scenario, samples] of [
    [`1×${soloEntries}`, soloRuns],
    [`${siteCount}×${siteEntries}`, multiRuns],
  ] as const) {
    for (const op of Object.keys(samples) as (keyof Samples)[]) {
      rows.push(
        `| ${backend} | ${scenario} | ${op} | ${ms(percentile(samples[op], 50))} | ${ms(percentile(samples[op], 95))} | ${ms(percentile(samples[op], 99))} |`,
      )
    }
  }
  const attempts = contention.attempts.reduce((sum, value) => sum + value, 0)
  console.error(
    `${backend}: seed ${soloEntries} in ${ms(soloSeed / 1000)} s; ${writers} writers landed ${contention.activations} activations in ${ms(contention.total)} ms (last at p95 ${ms(percentile(contention.landed, 95))} ms, ${attempts} attempts); database ${(soloSize.bytes / 1e6).toFixed(1)} MB`,
  )
}
console.log('| Backend | Scenario | Operation | p50 ms | p95 ms | p99 ms |')
console.log('| --- | --- | --- | --- | --- | --- |')
for (const row of rows) console.log(row)
