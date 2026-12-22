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

const NAME: Readonly<Record<string, string>> = {
  a: 'lazy-0-ca978112ca1bbdca',
  b: 'lazy-0-3e23e8160039594a',
  c: 'lazy-2-2e7d2c03a9507ae2',
  q: 'lazy-0-8e35c2cd3bf6641b',
  s: 'lazy-0-043a718774c572bd',
  'q then s': 'lazy-1-043a718774c572bd',
  n: 'lazy-0-1b16b1df538ba12d',
  big: 'lazy-1-2a21fe6d592a19b7',
  only: 'lazy-1-f905b19542ed08c9',
  shared: 'lazy-0-a4d26868017c0ccf',
  boot: 'lazy-1-4509beb0ab401d71',
  x: 'lazy-1-8d069a19565f7f29',
  proxy: 'lazy-0-a822deccfe671739',
  virtual: 'lazy-0-3dd27627ce1bd41f',
  '/m/000.ts': 'lazy-000-4657c3371fd6db30',
  '/m/150.ts': 'lazy-150-6af6e3f5180996a3',
  '/m/299.ts': 'lazy-299-036a8297b47510c9',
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
      NAME.a,
      NAME.b,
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
      NAME.a,
      NAME.a,
      NAME.c,
      NAME.c,
      NAME.big,
      NAME.a,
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
      NAME.b,
      NAME.a,
      NAME.b,
      NAME.a,
    ])
  })

  const CHAIN: Record<string, Spec> = { 'cloudflare:workers': { external: true } }
  const links: string[] = []
  for (let index = 0; index < 300; index += 1) {
    const id = `/m/${String(index).padStart(3, '0')}.ts`
    links.push(id)
    CHAIN[id] = { imports: index === 0 ? ['cloudflare:workers'] : [links[index - 1] ?? ''] }
  }
  CHAIN.main = { entry: true, lazy: links }

  it('asks rolldown about each module at most twice in a build that names each module once', () => {
    const asked: string[] = []
    const build = freshEachCall(graphOf(CHAIN), asked)()
    const group = lazyChunks(options(0))
    const names = [...links, 'main', 'cloudflare:workers'].map((id) => group.name(id, build))
    const times = new Map<string, number>()
    for (const id of asked) times.set(id, (times.get(id) ?? 0) + 1)
    expect(asked.length).toBe(603)
    expect(times.size).toBe(302)
    expect(Math.max(...times.values())).toBe(2)
    expect([names[0], names[150], names[299]]).toEqual([
      NAME['/m/000.ts'],
      NAME['/m/150.ts'],
      NAME['/m/299.ts'],
    ])
    expect(new Set(names.slice(0, 300)).size).toBe(300)
    expect(names.slice(300)).toEqual([null, null])
  })

  it('asks rolldown about each module of the graph once a call when each call brings another context object', () => {
    const asked: string[] = []
    const context = freshEachCall(graphOf(CHAIN), asked)
    const group = lazyChunks(options(0))
    const sample = [links[299] ?? '', links[0] ?? '', 'main', links[150] ?? '']
    const perCall: number[] = []
    const names = sample.map((id) => {
      const before = asked.length
      const name = group.name(id, context())
      perCall.push(new Set(asked.slice(before)).size, asked.length - before)
      return name
    })
    expect(names).toEqual([NAME['/m/299.ts'], NAME['/m/000.ts'], null, NAME['/m/150.ts']])
    expect(perCall).toEqual([302, 302, 302, 302, 302, 302, 302, 302])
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
      expect(['main', 's'].map((id) => group.name(id, at(once)))).toEqual([null, NAME.s])
      const again = contextOf(graphOf(second))
      const names = new Map<string, string>()
      for (const id of ['s', 'n', 'main']) {
        const name = group.name(id, at(again))
        if (name !== null) names.set(id, name)
      }
      expect([...names]).toEqual([
        ['s', NAME.n],
        ['n', NAME.n],
      ])
      expect(chunkCycle(second, names)).toBe(false)
    }
  })

  it('plans a later build that rolldown hands the same context object from its new graph, whichever module it names first', () => {
    const first: Record<string, Spec> = {
      main: { entry: true, lazy: ['q'] },
      q: { imports: ['r', 's'] },
      r: {},
      s: {},
    }
    const second: Record<string, Spec> = {
      main: { entry: true, lazy: ['q', 's'] },
      q: { imports: ['r', 's'] },
      r: {},
      s: { imports: ['u'] },
      u: { imports: ['s'] },
    }
    for (const order of [
      ['s', 'u', 'q', 'r', 'main'],
      ['u', 's', 'q', 'r', 'main'],
      ['main', 'r', 'u', 'q', 's'],
    ]) {
      let current = graphOf(first)
      const reused: ChunkGraph = { getModuleInfo: (id) => current.getModuleInfo(id) }
      const group = lazyChunks(options(0))
      expect(['main', 'q', 'r', 's'].map((id) => group.name(id, reused))).toEqual([
        null,
        NAME.q,
        NAME.q,
        NAME.q,
      ])
      current = graphOf(second)
      const names = new Map<string, string>()
      for (const id of order) {
        const name = group.name(id, reused)
        if (name !== null) names.set(id, name)
      }
      expect(Object.fromEntries(names)).toEqual({
        q: NAME.q,
        r: NAME.q,
        s: NAME['q then s'],
        u: NAME['q then s'],
      })
      expect(chunkCycle(second, names)).toBe(false)
    }
  })

  it('plans a later build that rolldown hands the same context object anew when its first module is one the earlier build planned but never named', () => {
    const first: Record<string, Spec> = {
      main: { entry: true, imports: ['boot'], lazy: ['a'] },
      boot: {},
      a: { imports: ['boot'] },
    }
    const second: Record<string, Spec> = {
      main: { entry: true, lazy: ['a', 'boot'] },
      boot: {},
      a: { imports: ['boot'] },
    }
    for (const order of [
      ['boot', 'a', 'main'],
      ['main', 'boot', 'a'],
      ['a', 'main', 'boot'],
    ]) {
      let current = graphOf(first)
      const reused: ChunkGraph = { getModuleInfo: (id) => current.getModuleInfo(id) }
      const group = lazyChunks(options(0))
      expect(group.name('a', reused)).toBe(NAME.a)
      current = graphOf(second)
      expect(order.map((id) => group.name(id, reused))).toEqual(
        order.map((id) => ({ a: NAME.a, boot: NAME.boot, main: null })[id]),
      )
    }
  })

  it('plans anew when the first module named in a later build changes any of what its plan read about it', () => {
    const first: Record<string, Spec> = {
      main: { entry: true, lazy: ['x', 'w', 'y'] },
      x: {},
      w: {},
      y: {},
    }
    const changed: Record<string, Record<string, Spec>> = {
      unchanged: first,
      isEntry: { ...first, x: { entry: true } },
      code: { ...first, x: { bytes: 20 } },
      importedIds: { ...first, x: { imports: ['y'] } },
      dynamicallyImportedIds: { ...first, x: { lazy: ['y'] } },
      importers: { ...first, w: { imports: ['x'] } },
      dynamicImporters: { ...first, w: { lazy: ['x'] } },
    }
    const asked = Object.entries(changed).map(([field, second]) => {
      let current = graphOf(first)
      const lookups: string[] = []
      const reused: ChunkGraph = {
        getModuleInfo: (id) => {
          lookups.push(id)
          return current.getModuleInfo(id)
        },
      }
      const group = lazyChunks(options(0))
      for (const id of ['main', 'w', 'y']) group.name(id, reused)
      current = graphOf(second)
      lookups.length = 0
      group.name('x', reused)
      return [field, lookups.length]
    })
    expect(Object.fromEntries(asked)).toEqual({
      unchanged: 1,
      isEntry: 5,
      code: 5,
      importedIds: 5,
      dynamicallyImportedIds: 5,
      importers: 5,
      dynamicImporters: 5,
    })
  })

  it('names the chunks of a graph of virtual modules alike wherever the checkout sits on disk', () => {
    const names = ['/home/runner/work/hollware/', '/Users/me/hollware/'].map((root) => {
      const specs: Record<string, Spec> = {
        [`\0${root}src/main.ts?entry`]: { entry: true, lazy: [`\0${root}src/a.ts?proxy`] },
        [`\0${root}src/a.ts?proxy`]: {},
      }
      return [...planLazyChunks(Object.keys(specs), graphOf(specs), options(0)).values()]
    })
    expect(names).toEqual([[NAME.virtual], [NAME.virtual]])
  })

  it('names the chunks of one graph alike wherever the checkout sits on disk', () => {
    const under = (root: string): Record<string, Spec> => {
      const at = (path: string) => `${root}${path}`
      return {
        [at('src/main.ts')]: { entry: true, lazy: [at('src/a.ts'), `\0${at('ops/b.ts')}?proxy`] },
        [at('src/a.ts')]: { imports: [at('node_modules/x/index.js')] },
        [at('node_modules/x/index.js')]: {},
        [`\0${at('ops/b.ts')}?proxy`]: {},
      }
    }
    const roots = ['/home/runner/work/hollware/', '/Users/me/.t3/worktrees/hollware/t3-1/', 'C:/a/']
    const plans = roots.map((root) => {
      const specs = under(root)
      const group = lazyChunks(options(0))
      const graph = graphOf(specs)
      return Object.keys(specs).map((id) => group.name(id, graph))
    })
    expect(plans).toEqual([
      [null, NAME.x, NAME.x, NAME.proxy],
      [null, NAME.x, NAME.x, NAME.proxy],
      [null, NAME.x, NAME.x, NAME.proxy],
    ])
    const windows = under('C:\\a\\')
    const planned = planLazyChunks(Object.keys(windows), graphOf(windows), options(0))
    expect(Object.keys(windows).map((id) => planned.get(id) ?? null)).toEqual([
      null,
      NAME.x,
      NAME.x,
      NAME.proxy,
    ])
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
      NAME.a,
      NAME.a,
      NAME.only,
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
    ).toEqual([NAME.a, NAME.b, null, null, null])
    const names = planLazyChunks(['a'], graph, options(0))
    expect([...names]).toEqual([['a', NAME.a]])
  })
})

describe('lazyChunks of hollware/vite', () => {
  it('gives each call a group of its own, so two builds never share their plan', () => {
    const one = workerLazyChunks()
    const other = workerLazyChunks()
    const graph = graphOf(SITE)
    const second: Record<string, Spec> = { main: { entry: true, lazy: ['a'] }, a: {} }
    expect(one.name('a', graph)).toBe(NAME.shared)
    expect(other.name('main', graphOf(second))).toBe(null)
    expect(one.name('b', graph)).toBe(NAME.shared)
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
