import { describe, expect, it } from 'vite-plus/test'
import {
  lazyChunks,
  planLazyChunks,
  type ChunkGraph,
  type ChunkModule,
} from '../src/vite/chunks.ts'
import { lazyChunks as workerLazyChunks, previewChunks, readChunks } from '../src/vite.ts'

interface Spec {
  readonly entry?: boolean
  readonly external?: boolean
  readonly empty?: boolean
  readonly bytes?: number
  readonly imports?: readonly string[]
  readonly lazy?: readonly string[]
}

function graphOf(specs: Readonly<Record<string, Spec>>): ChunkGraph {
  const modules = new Map<string, ChunkModule>()
  for (const [id, spec] of Object.entries(specs)) {
    modules.set(id, {
      id,
      isEntry: spec.entry === true,
      code: spec.external === true || spec.empty === true ? null : 'x'.repeat(spec.bytes ?? 10),
      importedIds: spec.imports ?? [],
      dynamicallyImportedIds: spec.lazy ?? [],
      importers: Object.keys(specs).filter((other) => specs[other]?.imports?.includes(id)),
      dynamicImporters: Object.keys(specs).filter((other) => specs[other]?.lazy?.includes(id)),
    })
  }
  return { getModuleInfo: (id) => modules.get(id) ?? null }
}

function freshEachCall(graph: ChunkGraph, asked: string[] = []): () => ChunkGraph {
  return () => ({
    getModuleInfo: (id) => {
      asked.push(id)
      return graph.getModuleInfo(id)
    },
  })
}

function chunksOf(names: ReadonlyMap<string, string>): string[][] {
  const byName = new Map<string, string[]>()
  for (const [id, name] of names) byName.set(name, [...(byName.get(name) ?? []), id].sort())
  return [...byName.values()].sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''))
}

function chunkCycle(specs: Readonly<Record<string, Spec>>, names: ReadonlyMap<string, string>) {
  const edges = new Map<string, Set<string>>()
  for (const [id, name] of names) {
    for (const target of specs[id]?.imports ?? []) {
      const to = names.get(target)
      if (to === undefined || to === name) continue
      edges.set(name, new Set([...(edges.get(name) ?? []), to]))
    }
  }
  const state = new Map<string, 'open' | 'done'>()
  const visit = (name: string): boolean => {
    if (state.get(name) === 'open') return true
    if (state.get(name) === 'done') return false
    state.set(name, 'open')
    const found = [...(edges.get(name) ?? [])].some(visit)
    state.set(name, 'done')
    return found
  }
  return [...new Set(names.values())].some(visit)
}

const SITE: Record<string, Spec> = {
  main: { entry: true, imports: ['boot'], lazy: ['a', 'b', '/ops/search.ts'] },
  boot: {},
  a: { imports: ['shared', 'boot'] },
  b: { imports: ['shared'] },
  shared: {},
  '/ops/search.ts': { imports: ['helper'] },
  helper: {},
}

const options = (mergeBytes: number) => ({
  mergeBytes,
  earlier: [(id: string) => id.endsWith('/search.ts')],
})

describe('planLazyChunks', () => {
  it('leaves the startup and what an earlier group captures to them, and splits the rest by the entries that load it', () => {
    const names = planLazyChunks(Object.keys(SITE), graphOf(SITE), options(0))
    expect(chunksOf(names)).toEqual([['a'], ['b'], ['shared']])
  })

  it('merges each chunk under the size into the one loaded by the most of the same entries', () => {
    const names = planLazyChunks(Object.keys(SITE), graphOf(SITE), options(1_000))
    expect(chunksOf(names)).toEqual([['a', 'b', 'shared']])
    const large = { ...SITE, b: { imports: ['shared'], bytes: 5_000 } }
    expect(chunksOf(planLazyChunks(Object.keys(large), graphOf(large), options(1_000)))).toEqual([
      ['a', 'b', 'shared'],
    ])
  })

  it('merges a chunk under the size that shares no entry with any other into another, which an entry then loads with it', () => {
    const apart: Record<string, Spec> = {
      main: { entry: true, lazy: ['x', 'y', 'z'] },
      x: { imports: ['common'] },
      y: { imports: ['common'] },
      z: {},
      common: {},
    }
    const names = planLazyChunks(Object.keys(apart), graphOf(apart), {
      mergeBytes: 1_000,
      earlier: [],
    })
    expect(chunksOf(names)).toEqual([['common', 'x', 'y', 'z']])
  })

  it('merges a chain one neighbour at a time, so no chunk imports one that imports it back', () => {
    const chain: Record<string, Spec> = {
      main: { entry: true, lazy: ['p', 'q', 'r'] },
      p: { imports: ['q'] },
      q: { imports: ['r'], bytes: 5_000 },
      r: {},
    }
    const names = planLazyChunks(Object.keys(chain), graphOf(chain), {
      mergeBytes: 1_000,
      earlier: [],
    })
    expect(chunksOf(names)).toEqual([['p', 'q', 'r']])
    expect(chunkCycle(chain, names)).toBe(false)
  })

  it('makes no chunk that imports one that imports it back, whatever the graph', () => {
    let seed = 7
    const next = (below: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed % below
    }
    let merged = 0
    for (let graph = 0; graph < 300; graph += 1) {
      const size = 8 + next(24)
      const ids = Array.from({ length: size }, (_, n) => `m${n}`)
      const specs: Record<string, Spec> = {}
      for (const [n, id] of ids.entries()) {
        const later = ids.slice(n + 1)
        specs[id] = {
          entry: n === 0,
          bytes: 1 + next(800),
          imports: later.filter(() => next(5) === 0),
          lazy: later.filter(() => next(7) === 0),
        }
      }
      const names = planLazyChunks(ids, graphOf(specs), { mergeBytes: 2_000, earlier: [] })
      const unmerged = planLazyChunks(ids, graphOf(specs), { mergeBytes: 0, earlier: [] })
      expect([...names.keys()].sort()).toEqual([...unmerged.keys()].sort())
      expect(chunkCycle(specs, names)).toBe(false)
      if (new Set(names.values()).size < new Set(unmerged.values()).size) merged += 1
    }
    expect(merged).toBe(272)
  })
})

describe('lazyChunks', () => {
  const plan = (calls: (group: ReturnType<typeof lazyChunks>) => (string | null)[]) =>
    calls(lazyChunks(options(1_000)))

  const sameChunks = (ids: readonly string[], names: readonly (string | null)[]) => {
    const pairs = new Map<string, string>()
    for (const [index, id] of ids.entries()) {
      const name = names[index]
      if (name !== null && name !== undefined) pairs.set(id, name)
    }
    return chunksOf(pairs)
  }

  const WIDE: Record<string, Spec> = {
    main: { entry: true, imports: ['boot'], lazy: ['a', 'b', 'c', 'big', '/ops/search.ts'] },
    boot: {},
    a: { imports: ['shared', 'boot'], bytes: 5_000 },
    b: { imports: ['shared'] },
    c: { imports: ['own'], bytes: 5_000 },
    own: {},
    big: { bytes: 5_000 },
    shared: {},
    '/ops/search.ts': { imports: ['helper'] },
    helper: {},
  }
  const ids = Object.keys(WIDE)

  it('names the same chunks whether rolldown tests every module before naming or interleaves the two, in any order', () => {
    const graph = graphOf(WIDE)
    const batched = plan((group) => {
      for (const id of ids) expect(group.test(id)).toBe(true)
      return ids.map((id) => group.name(id, graph))
    })
    expect(sameChunks(ids, batched)).toEqual([['a', 'b', 'shared'], ['big'], ['c', 'own']])
    const interleaved = plan((group) =>
      ids.map((id) => {
        group.test(id)
        return group.name(id, graph)
      }),
    )
    expect(interleaved).toEqual(batched)
    const reversed = plan((group) => [...ids].reverse().map((id) => group.name(id, graph)))
    expect(sameChunks([...ids].reverse(), reversed)).toEqual(sameChunks(ids, batched))
    const untested = plan((group) => ids.map((id) => group.name(id, graph)))
    expect(untested).toEqual(batched)
  })

  it('breaks a tie between chunks the same way whichever module rolldown names first', () => {
    const tie: Record<string, Spec> = {
      main: { entry: true, lazy: ['x', 'y', 'z'] },
      x: { bytes: 5_000 },
      y: { bytes: 5_000 },
      z: {},
    }
    const graph = graphOf(tie)
    for (const order of [
      ['x', 'y', 'z'],
      ['z', 'y', 'x'],
      ['y', 'z', 'x'],
    ]) {
      const names = plan((group) => order.map((id) => group.name(id, graph)))
      expect(sameChunks(order, names)).toEqual([['x', 'z'], ['y']])
    }
  })

  it('gives a graph that does not reach the first module named chunks of its own', () => {
    const two: Record<string, Spec> = {
      main: { entry: true, lazy: ['a'] },
      a: {},
      other: { entry: true, lazy: ['b'] },
      b: {},
    }
    const graph = graphOf(two)
    const group = lazyChunks(options(1_000))
    expect(['a', 'b', 'main', 'other'].map((id) => group.name(id, graph))).toEqual([
      'lazy-0',
      'lazy-1',
      null,
      null,
    ])
  })

  it('names the same chunks when rolldown hands it another context object on each call', () => {
    const graph = graphOf(WIDE)
    const shared = plan((group) => ids.map((id) => group.name(id, graph)))
    const context = freshEachCall(graph)
    expect(plan((group) => ids.map((id) => group.name(id, context())))).toEqual(shared)
    expect(shared).toEqual([
      null,
      null,
      'lazy-0',
      'lazy-0',
      'lazy-2',
      'lazy-2',
      'lazy-1',
      'lazy-0',
      null,
      null,
    ])
  })

  it('gives two graphs that do not reach each other distinct names, whatever the context objects', () => {
    const two: Record<string, Spec> = {
      main: { entry: true, lazy: ['a'] },
      a: { bytes: 5_000 },
      other: { entry: true, lazy: ['b'] },
      b: { bytes: 5_000 },
    }
    const context = freshEachCall(graphOf(two))
    const group = lazyChunks(options(1_000))
    expect(['b', 'a', 'b', 'a'].map((id) => group.name(id, context()))).toEqual([
      'lazy-0',
      'lazy-1',
      'lazy-0',
      'lazy-1',
    ])
  })

  it('asks rolldown for each module once in a build, and names the same chunks when each call brings another context object', () => {
    const wide: Record<string, Spec> = { main: { entry: true, lazy: [] } }
    const lazy: string[] = []
    for (let index = 0; index < 300; index += 1) {
      const id = `/m/${String(index).padStart(3, '0')}.ts`
      lazy.push(id)
      wide[id] = { imports: index === 0 ? ['cloudflare:workers'] : [lazy[index - 1] ?? ''] }
    }
    wide.main = { entry: true, lazy }
    wide['cloudflare:workers'] = { external: true }
    const asked: string[] = []
    const build = freshEachCall(graphOf(wide), asked)()
    const group = lazyChunks(options(0))
    const names = [...lazy, 'main', 'cloudflare:workers', ...lazy].map((id) =>
      group.name(id, build),
    )
    expect(asked.length).toBe(302)
    expect(new Set(asked).size).toBe(302)
    expect(names.slice(0, 3)).toEqual(['lazy-0', 'lazy-1', 'lazy-2'])
    expect(names[299]).toBe('lazy-299')
    expect(names.slice(300, 302)).toEqual([null, null])
    expect(names.slice(302)).toEqual(names.slice(0, 300))
    const context = freshEachCall(graphOf(wide))
    const fresh = lazyChunks(options(0))
    const sample = [lazy[299] ?? '', lazy[0] ?? '', 'main', lazy[150] ?? '']
    expect(sample.map((id) => fresh.name(id, context()))).toEqual([
      'lazy-299',
      'lazy-0',
      null,
      'lazy-150',
    ])
  })

  it('plans a later build through the same group from its own graph, so a module that joins a planned one shares its chunk', () => {
    const first: Record<string, Spec> = {
      main: { entry: true, lazy: ['s'] },
      s: { bytes: 5_000 },
    }
    const second: Record<string, Spec> = {
      main: { entry: true, lazy: ['s', 'n'] },
      s: { imports: ['n'], bytes: 5_000 },
      n: { imports: ['s'], bytes: 5_000 },
    }
    for (const contextOf of [
      (graph: ChunkGraph) => freshEachCall(graph)(),
      (graph: ChunkGraph) => freshEachCall(graph),
    ]) {
      const group = lazyChunks(options(0))
      const once = contextOf(graphOf(first))
      const at = (context: ChunkGraph | (() => ChunkGraph)) =>
        typeof context === 'function' ? context() : context
      expect(['main', 's'].map((id) => group.name(id, at(once)))).toEqual([null, 'lazy-0'])
      const again = contextOf(graphOf(second))
      const names = new Map<string, string>()
      for (const id of ['s', 'n', 'main']) {
        const name = group.name(id, at(again))
        if (name !== null) names.set(id, name)
      }
      expect([...names]).toEqual([
        ['s', 'lazy-1'],
        ['n', 'lazy-1'],
      ])
      expect(chunkCycle(second, names)).toBe(false)
    }
  })

  it('plans two environments that share module ids apart, each as a group of its own would', () => {
    const client: Record<string, Spec> = {
      main: { entry: true, lazy: ['x', 'y'] },
      x: { imports: ['common'] },
      y: { imports: ['common'] },
      common: {},
    }
    const worker: Record<string, Spec> = {
      main: { entry: true, lazy: ['common'] },
      common: { imports: ['x'] },
      x: {},
    }
    const group = lazyChunks(options(0))
    const browser = graphOf(client)
    const server = graphOf(worker)
    const calls: [ChunkGraph, string][] = [
      [browser, 'x'],
      [server, 'common'],
      [browser, 'common'],
      [server, 'x'],
      [browser, 'y'],
    ]
    const named = new Map<ChunkGraph, Map<string, string>>([
      [browser, new Map()],
      [server, new Map()],
    ])
    for (const [graph, id] of calls) {
      const name = group.name(id, graph)
      if (name !== null) named.get(graph)?.set(id, name)
    }
    expect(chunksOf(named.get(browser) ?? new Map())).toEqual([['common'], ['x'], ['y']])
    expect(chunksOf(named.get(server) ?? new Map())).toEqual([['common', 'x']])
  })

  it('walks, sizes at 0 bytes and names a bundled module whose code rolldown reports as null', () => {
    const hollow: Record<string, Spec> = {
      main: { entry: true, lazy: ['a', 'C:/src/empty.ts'] },
      a: { bytes: 5_000 },
      'C:/src/empty.ts': { empty: true, lazy: ['only'] },
      only: { bytes: 5_000 },
    }
    const group = lazyChunks(options(1_000))
    const context = freshEachCall(graphOf(hollow))
    expect(['a', 'C:/src/empty.ts', 'only'].map((id) => group.name(id, context()))).toEqual([
      'lazy-0',
      'lazy-0',
      'lazy-1',
    ])
  })

  it('leaves out the external modules rolldown never bundles, so they neither join two graphs nor make a chunk', () => {
    const joined: Record<string, Spec> = {
      main: { entry: true, lazy: ['a'] },
      a: { imports: ['cloudflare:workers'] },
      other: { entry: true, lazy: ['b'] },
      b: { imports: ['cloudflare:workers', 'node:buffer', 'unresolved'] },
      'cloudflare:workers': { external: true },
      'node:buffer': { external: true },
    }
    const graph = graphOf(joined)
    const group = lazyChunks(options(1_000))
    expect(
      ['a', 'b', 'cloudflare:workers', 'node:buffer', 'unresolved'].map((id) =>
        group.name(id, graph),
      ),
    ).toEqual(['lazy-0', 'lazy-1', null, null, null])
    const names = planLazyChunks(['a'], graph, options(0))
    expect([...names]).toEqual([['a', 'lazy-0']])
  })
})

describe('lazyChunks of hollware/vite', () => {
  it('gives each call a group of its own, so two builds never share their plan', () => {
    const one = workerLazyChunks()
    const other = workerLazyChunks()
    const graph = graphOf(SITE)
    const second: Record<string, Spec> = { main: { entry: true, lazy: ['a'] }, a: {} }
    expect(one.name('a', graph)).toBe('lazy-0')
    expect(other.name('main', graphOf(second))).toBe(null)
    expect(one.name('b', graph)).toBe('lazy-0')
  })

  it('leaves to the read and preview groups exactly what readChunks() and previewChunks() take', () => {
    const read = readChunks()
    const preview = previewChunks()
    expect([read.name, preview.name]).toEqual(['read', 'preview'])
    const take = (test: RegExp | string, id: string) =>
      typeof test === 'string' ? id.includes(test) : test.test(id)
    const ids = [
      '/src/ops/search.ts',
      '/dist/indexed-0a9f.mjs',
      '/src/ops/searching.ts',
      '/src/ops/candidate.ts',
      '/src/ops/other.ts',
    ]
    expect(ids.map((id) => take(read.test, id))).toEqual([true, true, false, false, false])
    expect(ids.map((id) => take(preview.test, id))).toEqual([false, false, false, true, false])
    const site: Record<string, Spec> = { main: { entry: true, lazy: ids } }
    for (const id of ids) site[id] = {}
    const { name } = workerLazyChunks({ mergeBytes: 0 })
    const graph = graphOf(site)
    expect(ids.map((id) => name(id, graph) === null)).toEqual(
      ids.map((id) => take(read.test, id) || take(preview.test, id)),
    )
  })

  it('merges a lazy chunk under 96 KiB, and leaves the reads and the previews to their groups', () => {
    const plan = (bytes: number) => {
      const site: Record<string, Spec> = {
        main: { entry: true, lazy: ['a', 'b', '/src/ops/search.ts', '/src/ops/candidate.ts'] },
        a: { imports: ['common'], bytes: 98_304 },
        b: { imports: ['common'], bytes },
        common: { bytes: 98_304 },
        '/src/ops/search.ts': {},
        '/src/ops/candidate.ts': {},
      }
      const { name } = workerLazyChunks()
      const graph = graphOf(site)
      return Object.keys(site).map((id) => name(id, graph))
    }
    const [, a, b, common, search, candidate] = plan(98_303)
    expect([search, candidate]).toEqual([null, null])
    expect(b).toBe(common)
    expect(a).not.toBe(common)
    const [, , apart, other] = plan(98_304)
    expect(apart).not.toBe(other)
  })

  it('takes the size and the earlier groups it is given', () => {
    const { name } = workerLazyChunks({ mergeBytes: 0, earlier: [] })
    const graph = graphOf(SITE)
    expect(name('/ops/search.ts', graph)).not.toBe(null)
    expect(name('a', graph)).not.toBe(name('b', graph))
  })
})
