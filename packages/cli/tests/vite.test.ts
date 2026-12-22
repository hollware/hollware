import { describe, expect, it } from 'vite-plus/test'
import {
  lazyChunks,
  stableKey,
  type ChunkGraph,
  type ChunkModule,
  type LazyChunksOptions,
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

function planLazyChunks(
  ids: readonly string[],
  graph: ChunkGraph,
  options: LazyChunksOptions,
): Map<string, string> {
  const group = lazyChunks(options)
  const named = new Map<string, string>()
  for (const id of ids) {
    const name = group.name(id, graph)
    if (name !== null) named.set(id, name)
  }
  return named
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
  a: 'lazy-0-569aef8084bed10e',
  b: 'lazy-0-291efd24af726b5c',
  wide: 'lazy-0-fc8b33eab8ab01ed',
  big: 'lazy-1-fc8b33eab8ab01ed',
  c: 'lazy-2-fc8b33eab8ab01ed',
  '/repo/a/x.ts': 'lazy-0-db67141625c0ea07',
  '/repo/b/x.ts': 'lazy-0-fc2eb4d3a2129ced',
  'under a': 'lazy-1-3e7e6452611f6145',
  'under b': 'lazy-0-3e7e6452611f6145',
  'under p': 'lazy-2-3e7e6452611f6145',
  '/m/000.ts': 'lazy-000-b2dc9308fd279584',
  '/m/150.ts': 'lazy-150-b2dc9308fd279584',
  '/m/299.ts': 'lazy-299-b2dc9308fd279584',
  s: 'lazy-0-e48abc9d838d531b',
  n: 'lazy-0-9759aa4f5ee627d8',
  hollow: 'lazy-0-d8736c9d6387d3b7',
  only: 'lazy-1-d8736c9d6387d3b7',
  shared: 'lazy-0-9071c7399b1c8dec',
}

const options = (mergeBytes: number, root = '/repo') => ({
  root,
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
      root: '/repo',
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
      root: '/repo',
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
      const names = planLazyChunks(ids, graphOf(specs), {
        root: '/repo',
        mergeBytes: 2_000,
        earlier: [],
      })
      const unmerged = planLazyChunks(ids, graphOf(specs), {
        root: '/repo',
        mergeBytes: 0,
        earlier: [],
      })
      expect([...names.keys()].sort()).toEqual([...unmerged.keys()].sort())
      expect(chunkCycle(specs, names)).toBe(false)
      if (new Set(names.values()).size < new Set(unmerged.values()).size) merged += 1
    }
    expect(merged).toBe(272)
  })
})

describe('stableKey', () => {
  it('keys a module by its path under the root, after its last node_modules, or as it is, keeping a NUL and a query', () => {
    expect(
      [
        ['/repo/packages/server/src/a.ts', '/repo'],
        ['/repo/packages/server/src/a.ts', '/repo/'],
        ['C:\\repo\\src\\a.ts?raw', 'c:\\repo'],
        ['\0/repo/src/a.ts?proxy', '/repo'],
        ['/repo/node_modules/.pnpm/y@1.0.0/node_modules/y/index.js', '/repo'],
        ['/Users/me/Library/pnpm/store/v10/links/y/1.0.0/h/node_modules/y/index.js', '/repo'],
        ['D:\\store\\node_modules\\@s\\y\\dist\\x.mjs?v=1', '/repo'],
        ['/opt/shared/x.ts', '/repo'],
        ['/repository/x.ts', '/repo'],
        ['virtual:hollware', '/repo'],
      ].map(([id = '', root = '']) => stableKey(id, root)),
    ).toEqual([
      'packages/server/src/a.ts',
      'packages/server/src/a.ts',
      'src/a.ts?raw',
      '\0src/a.ts?proxy',
      'node_modules/y/index.js',
      'node_modules/y/index.js',
      'node_modules/@s/y/dist/x.mjs?v=1',
      '/opt/shared/x.ts',
      '/repository/x.ts',
      'virtual:hollware',
    ])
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

  it('gives every module the same name whatever order rolldown names or tests them in', () => {
    const graph = graphOf(WIDE)
    const batched = plan((group) => {
      for (const id of ids) expect(group.test(id)).toBe(true)
      return ids.map((id) => group.name(id, graph))
    })
    expect(batched).toEqual([
      null,
      null,
      NAME.wide,
      NAME.wide,
      NAME.c,
      NAME.c,
      NAME.big,
      NAME.wide,
      null,
      null,
    ])
    expect(sameChunks(ids, batched)).toEqual([['a', 'b', 'shared'], ['big'], ['c', 'own']])
    const interleaved = plan((group) =>
      ids.map((id) => {
        group.test(id)
        return group.name(id, graph)
      }),
    )
    expect(interleaved).toEqual(batched)
    for (const order of [[...ids].reverse(), ['own', 'shared', 'main', 'big', 'c', 'a', 'b']]) {
      const named = plan((group) => order.map((id) => group.name(id, graph)))
      const byId = new Map(order.map((id, index) => [id, named[index]]))
      expect(ids.filter((id) => byId.has(id)).map((id) => byId.get(id))).toEqual(
        batched.filter((_, index) => byId.has(ids[index] ?? '')),
      )
    }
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
    for (const order of [
      ['a', 'b', 'main', 'other'],
      ['other', 'b', 'main', 'a'],
    ]) {
      const group = lazyChunks(options(1_000))
      const names = new Map(order.map((id) => [id, group.name(id, graph)]))
      expect(['a', 'b', 'main', 'other'].map((id) => names.get(id))).toEqual([
        NAME.a,
        NAME.b,
        null,
        null,
      ])
    }
  })

  it('gives two graphs that do not reach each other distinct names, even with the same layout under the root', () => {
    const twins: Record<string, Spec> = {
      '/repo/a/main.ts': { entry: true, lazy: ['/repo/a/x.ts'] },
      '/repo/a/x.ts': { bytes: 5_000 },
      '/repo/b/main.ts': { entry: true, lazy: ['/repo/b/x.ts'] },
      '/repo/b/x.ts': { bytes: 5_000 },
    }
    const graph = graphOf(twins)
    for (const order of [
      ['/repo/a/x.ts', '/repo/b/x.ts'],
      ['/repo/b/x.ts', '/repo/a/x.ts'],
    ]) {
      const group = lazyChunks(options(0))
      const names = new Map(order.map((id) => [id, group.name(id, graph)]))
      expect([names.get('/repo/a/x.ts'), names.get('/repo/b/x.ts')]).toEqual([
        NAME['/repo/a/x.ts'],
        NAME['/repo/b/x.ts'],
      ])
    }
  })

  it('names the chunks of a graph alike from any checkout, whatever sits outside it', () => {
    const under = (root: string, store: string): Record<string, Spec> => ({
      [`${root}src/main.ts`]: {
        entry: true,
        lazy: [`${root}src/a.ts`, `\0${root}ops/b.ts?proxy`, `${store}node_modules/p/lazy.js`],
      },
      [`${root}src/a.ts`]: { imports: [`${store}node_modules/y/index.js`, '/opt/shared/z.ts'] },
      [`${store}node_modules/y/index.js`]: {},
      '/opt/shared/z.ts': {},
      [`\0${root}ops/b.ts?proxy`]: {},
      [`${store}node_modules/p/lazy.js`]: {},
    })
    const plans = [
      ['/home/runner/work/hollware/', '/home/runner/work/hollware/node_modules/.pnpm/y@1.0.0/'],
      ['/Users/me/.t3/worktrees/hollware/t3-1/', '/Users/me/Library/pnpm/store/v10/links/y/1/h/'],
      ['C:\\a\\', 'D:\\pnpm\\store\\v10\\links\\y\\1\\h\\'],
    ].map(([root = '', store = '']) => {
      const specs = under(root, store)
      const group = lazyChunks(options(0, root))
      const graph = graphOf(specs)
      return Object.keys(specs).map((id) => group.name(id, graph))
    })
    const [first] = plans
    expect(first).toEqual([
      null,
      NAME['under a'],
      NAME['under a'],
      NAME['under a'],
      NAME['under b'],
      NAME['under p'],
    ])
    expect(plans).toEqual([first, first, first])
  })

  const CHAIN: Record<string, Spec> = { 'cloudflare:workers': { external: true } }
  const links: string[] = []
  for (let index = 0; index < 300; index += 1) {
    const id = `/m/${String(index).padStart(3, '0')}.ts`
    links.push(id)
    CHAIN[id] = { imports: index === 0 ? ['cloudflare:workers'] : [links[index - 1] ?? ''] }
  }
  CHAIN.main = { entry: true, lazy: links }

  it('asks rolldown about each module once in a build, and answers the rest of the build from its plan', () => {
    const asked: string[] = []
    const build = freshEachCall(graphOf(CHAIN), asked)()
    const group = lazyChunks(options(0))
    const order = [links[150] ?? '', ...links, 'main', 'cloudflare:workers', 'unknown']
    const names = order.map((id) => group.name(id, build))
    expect(asked.length).toBe(303)
    expect(new Set(asked).size).toBe(303)
    expect([names[0], names[1], names[300]]).toEqual([
      NAME['/m/150.ts'],
      NAME['/m/000.ts'],
      NAME['/m/299.ts'],
    ])
    expect(new Set(names.slice(1, 301)).size).toBe(300)
    expect(names.slice(301)).toEqual([null, null, null])
    asked.length = 0
    expect(order.map((id) => group.name(id, build))).toEqual(names)
    expect(asked).toEqual([])
  })

  it('plans the graph anew for each context object, as rolldown hands each build one of its own', () => {
    const asked: string[] = []
    const context = freshEachCall(graphOf(CHAIN), asked)
    const group = lazyChunks(options(0))
    const sample = [links[299] ?? '', links[0] ?? '', 'main', links[150] ?? '']
    const perCall = sample.map((id) => {
      const before = asked.length
      group.name(id, context())
      return asked.length - before
    })
    expect(perCall).toEqual([302, 302, 302, 302])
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
    const group = lazyChunks(options(0))
    const once = graphOf(first)
    expect(['main', 's'].map((id) => group.name(id, once))).toEqual([null, NAME.s])
    const again = graphOf(second)
    const names = new Map<string, string>()
    for (const id of ['s', 'n', 'main']) {
      const name = group.name(id, again)
      if (name !== null) names.set(id, name)
    }
    expect([...names]).toEqual([
      ['s', NAME.n],
      ['n', NAME.n],
    ])
    expect(chunkCycle(second, names)).toBe(false)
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
    const graph = graphOf(hollow)
    expect(['a', 'C:/src/empty.ts', 'only'].map((id) => group.name(id, graph))).toEqual([
      NAME.hollow,
      NAME.hollow,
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
    const asked: string[] = []
    const graph = freshEachCall(graphOf(joined), asked)()
    const group = lazyChunks(options(1_000))
    expect(
      ['a', 'b', 'cloudflare:workers', 'node:buffer', 'unresolved'].map((id) =>
        group.name(id, graph),
      ),
    ).toEqual([NAME.a, NAME.b, null, null, null])
    expect(asked.toSorted()).toEqual([
      'a',
      'b',
      'cloudflare:workers',
      'main',
      'node:buffer',
      'other',
      'unresolved',
    ])
    const names = planLazyChunks(['a'], graph, options(0))
    expect([...names]).toEqual([['a', NAME.a]])
  })
})

describe('lazyChunks of hollware/vite', () => {
  it('gives each call a group of its own, so two builds never share their plan', () => {
    const one = workerLazyChunks({ root: '/repo' })
    const other = workerLazyChunks({ root: '/repo' })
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
    const { name } = workerLazyChunks({ root: '/repo', mergeBytes: 0 })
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
      const { name } = workerLazyChunks({ root: '/repo' })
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
    const { name } = workerLazyChunks({ root: '/repo', mergeBytes: 0, earlier: [] })
    const graph = graphOf(SITE)
    expect(name('/ops/search.ts', graph)).not.toBe(null)
    expect(name('a', graph)).not.toBe(name('b', graph))
  })
})
