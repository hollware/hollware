import { D1Store } from './d1-store.ts'
import { BACKENDS, migrate, storeFor, type Backend } from './index.ts'
import { bodyOf, pathOf, type ReleaseStore } from './store.ts'

interface Request {
  readonly backend: Backend
  readonly site: string
  readonly sites: readonly string[]
  readonly from: number
  readonly count: number
  readonly entries: number
  readonly iterations: number
  readonly writers: number
}

function parse(value: unknown): Request {
  const body = typeof value === 'object' && value !== null ? value : {}
  const read = (key: string): unknown => Reflect.get(body, key)
  const backend = read('backend')
  if (!BACKENDS.some((known) => known === backend)) throw new Error('unknown backend')
  const number = (key: string): number => {
    const raw = read(key)
    return typeof raw === 'number' ? raw : 0
  }
  const sites = read('sites')
  const site = read('site')
  return {
    backend: BACKENDS.find((known) => known === backend) ?? 'd1-shared',
    site: typeof site === 'string' ? site : '',
    sites: Array.isArray(sites) ? sites.filter((item) => typeof item === 'string') : [],
    from: number('from'),
    count: number('count'),
    entries: number('entries'),
    iterations: number('iterations'),
    writers: number('writers'),
  }
}

async function timed<Value>(samples: number[], work: () => Promise<Value>): Promise<Value> {
  const start = performance.now()
  const value = await work()
  samples.push(performance.now() - start)
  return value
}

interface Samples {
  readonly write: number[]
  readonly seal: number[]
  readonly pointer: number[]
  readonly activate: number[]
  readonly read: number[]
  readonly cachedRead: number[]
}

const pointers = new Map<string, { releaseId: string | null; at: number }>()

async function cachedRead(store: ReleaseStore, site: string, path: string): Promise<string | null> {
  let pointer = pointers.get(site)
  if (pointer === undefined || Date.now() - pointer.at > 1000) {
    pointer = { releaseId: (await store.pointer(site)).releaseId, at: Date.now() }
    pointers.set(site, pointer)
  }
  const key = new Request(`https://release.cache/${site}/${pointer.releaseId}${path}`)
  const cache = await caches.open('releases')
  const hit = await cache.match(key)
  if (hit !== undefined) return hit.text()
  const body = await store.readPublished(site, path)
  if (body === null) return null
  await cache.put(
    key,
    new Response(body, { headers: { 'cache-control': 'max-age=31536000, immutable' } }),
  )
  return body
}

async function run(store: ReleaseStore, request: Request): Promise<Samples> {
  const samples: Samples = {
    write: [],
    seal: [],
    pointer: [],
    activate: [],
    read: [],
    cachedRead: [],
  }
  for (let index = 0; index < request.iterations; index += 1) {
    const site = request.sites.at(index % request.sites.length) ?? request.site
    const target = Math.floor(Math.random() * request.entries)
    const changeset = `run-${crypto.randomUUID()}`
    const generation = await timed(samples.write, () =>
      store.writeDraft(site, changeset, pathOf(target), bodyOf(target, ` ${changeset}`)),
    )
    const sealed = await timed(samples.seal, () => store.seal(site, changeset))
    if (sealed.generation !== generation) throw new Error('the generation moved')
    const pointer = await timed(samples.pointer, () => store.pointer(site))
    const outcome = await timed(samples.activate, () =>
      store.activate(site, changeset, sealed.generation, pointer),
    )
    if (!outcome.ok) throw new Error('an activation without contention lost')
    const readPath = pathOf(Math.floor(Math.random() * request.entries))
    await timed(samples.read, () => store.readPublished(site, readPath))
    await cachedRead(store, site, readPath)
    await timed(samples.cachedRead, () => cachedRead(store, site, readPath))
  }
  return samples
}

async function contend(store: ReleaseStore, request: Request) {
  const site = request.site
  const prepared = await Promise.all(
    Array.from({ length: request.writers }, async (_, index) => {
      const changeset = `contend-${crypto.randomUUID()}`
      await store.writeDraft(site, changeset, pathOf(index), bodyOf(index, ` ${changeset}`))
      const sealed = await store.seal(site, changeset)
      return { changeset, generation: sealed.generation }
    }),
  )
  const before = await store.pointer(site)
  const start = performance.now()
  const writers = await Promise.all(
    prepared.map(async ({ changeset, generation }) => {
      let attempts = 0
      for (;;) {
        attempts += 1
        const pointer = await store.pointer(site)
        const outcome = await store.activate(site, changeset, generation, pointer)
        if (outcome.ok) return { attempts, landed: performance.now() - start }
        if (attempts > 100) throw new Error('a writer never landed')
      }
    }),
  )
  const after = await store.pointer(site)
  return {
    total: performance.now() - start,
    landed: writers.map((writer) => writer.landed),
    attempts: writers.map((writer) => writer.attempts),
    activations: after.seq - before.seq,
  }
}

export async function bench(request: globalThis.Request, env: Env): Promise<Response> {
  const token = Reflect.get(env, 'SPIKE_TOKEN')
  if (typeof token === 'string' && request.headers.get('authorization') !== `Bearer ${token}`) {
    return new Response('forbidden', { status: 403 })
  }
  const action = new URL(request.url).pathname.replace(/^\/direct/, '')
  if (request.method !== 'POST') return new Response('not found', { status: 404 })
  if (action === '/where') {
    const colo = async () => {
      const trace = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text()
      return /colo=(\w+)/.exec(trace)?.[1] ?? 'unknown'
    }
    const d1 = await env.SHARED_DB.prepare(`SELECT 1`).run()
    const site = env.SITE.get(env.SITE.idFromName('where'), { locationHint: 'enam' })
    return Response.json({ runner: await colo(), d1: d1.meta, siteStore: await site.colo() })
  }
  if (action === '/sqltime') {
    const db = env.SHARED_DB
    const sites = await db
      .prepare(
        `SELECT site_id FROM channel WHERE site_id LIKE 'solo-%' ORDER BY rowid DESC LIMIT 1`,
      )
      .first<{ site_id: string }>()
    const site = sites?.site_id ?? 'none'
    const read = await db
      .prepare(
        `SELECT blobs.body FROM published JOIN blobs ON blobs.hash = published.blob_hash WHERE published.site_id = ? AND published.path = ?`,
      )
      .bind(site, pathOf(1234))
      .run()
    const pointer = await db
      .prepare(`SELECT release_id, seq FROM channel WHERE site_id = ?`)
      .bind(site)
      .run()
    return Response.json({
      site,
      readMs: read.meta.timings?.sql_duration_ms,
      readRows: read.meta.rows_read,
      pointerMs: pointer.meta.timings?.sql_duration_ms,
    })
  }
  if (action === '/migrate') {
    await migrate(env)
    return Response.json({ ok: true })
  }
  const input = parse(await request.json())
  const store = storeFor(env, input.backend)
  if (action === '/site') {
    await store.ensureSite(input.site)
    return Response.json({ ok: true })
  }
  if (action === '/seed') {
    await store.seed(input.site, input.from, input.count)
    return Response.json({ ok: true })
  }
  if (action === '/run') return Response.json(await run(store, input))
  if (action === '/activate-sql') {
    const d1 = new D1Store(() => env.SHARED_DB)
    const site = input.site
    const changeset = `sql-${crypto.randomUUID()}`
    await d1.writeDraft(site, changeset, pathOf(7), bodyOf(7, changeset))
    const sealed = await d1.seal(site, changeset)
    const outcome = await d1.activate(site, changeset, sealed.generation, await d1.pointer(site))
    return Response.json({ ok: outcome.ok, activationSqlMs: d1.lastBatchMs })
  }
  if (action === '/contend') return Response.json(await contend(store, input))
  if (action === '/size') return Response.json({ bytes: await store.size(input.site) })
  return new Response('not found', { status: 404 })
}
