import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createBuilder } from 'vite-plus'
import { afterAll, describe, expect, it } from 'vite-plus/test'
import {
  chunkPlanner,
  stableKey,
  type ChunkGraph,
  type ChunkModule,
  type LazyChunksGroup,
  type LazyChunksOptions,
} from '../src/vite/chunks.ts'
import { hollware, hollwareChunks, type HollwareChunksPlugin } from '../src/vite.ts'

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

type PlanOptions = LazyChunksOptions & { readonly root: string }

function lazyChunks(options: PlanOptions): LazyChunksGroup {
  const planner = chunkPlanner(options)
  planner.start(options.root)
  return planner.group
}

function planLazyChunks(
  ids: readonly string[],
  graph: ChunkGraph,
  options: PlanOptions,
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
  wide: 'lazy-0-e3f9d3f367791ffd',
  big: 'lazy-1-e3f9d3f367791ffd',
  c: 'lazy-2-e3f9d3f367791ffd',
  '/repo/a/x.ts': 'lazy-0-db67141625c0ea07',
  '/repo/b/x.ts': 'lazy-0-fc2eb4d3a2129ced',
  'under a': 'lazy-2-1569dcacad502ad0',
  'under b': 'lazy-0-1569dcacad502ad0',
  'under p': 'lazy-1-1569dcacad502ad0',
  '/m/000.ts': 'lazy-000-428f6d856aec2375',
  '/m/150.ts': 'lazy-150-428f6d856aec2375',
  '/m/299.ts': 'lazy-299-428f6d856aec2375',
  s: 'lazy-0-e48abc9d838d531b',
  n: 'lazy-0-9759aa4f5ee627d8',
  hollow: 'lazy-0-d8736c9d6387d3b7',
  only: 'lazy-1-d8736c9d6387d3b7',
  built: 'lazy-0-182da4243c2977d0',
  rebuilt: 'lazy-0-aabcb0ecbc9dad11',
  moved: 'lazy-0-139728d31e42b848',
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
  it('keys a module by its path from the root, ../ included, or after its last node_modules, keeping a NUL and a query', () => {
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
        ['/home/me/shared/x.ts', '/home/me/hollware/apps/site'],
        ['C:\\work\\shared\\x.ts', 'c:\\work\\hollware'],
        ['D:\\shared\\x.ts', 'C:\\work\\hollware'],
        ['/repo', '/repo'],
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
      '../opt/shared/x.ts',
      '../repository/x.ts',
      '../../../shared/x.ts',
      '../shared/x.ts',
      'D:/shared/x.ts',
      '../repo',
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

  it('orders modules by their key without its leading ../, then by the key, however deep the root sits', () => {
    const joined = (beside: string) => {
      const tie: Record<string, Spec> = {
        '/0/main.ts': { entry: true, lazy: ['/0/a.ts', beside, '/0/z.ts'] },
        '/0/a.ts': { bytes: 5_000 },
        [beside]: { bytes: 5_000 },
        '/0/z.ts': {},
      }
      const names = planLazyChunks(Object.keys(tie), graphOf(tie), {
        root: '/0',
        mergeBytes: 1_000,
        earlier: [],
      })
      return chunksOf(names)
    }
    expect(joined('/b.ts')).toEqual([['/0/a.ts', '/0/z.ts'], ['/b.ts']])
    expect(joined('/a.ts')).toEqual([['/0/a.ts'], ['/0/z.ts', '/a.ts']])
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

  it('names the chunks of a graph alike from any checkout, with what sits beside the root and in a store of packages', () => {
    const under = (root: string, store: string): Record<string, Spec> => ({
      [`${root}src/main.ts`]: {
        entry: true,
        lazy: [`${root}src/a.ts`, `\0${root}ops/b.ts?proxy`, `${store}node_modules/p/lazy.js`],
      },
      [`${root}src/a.ts`]: {
        imports: [`${store}node_modules/y/index.js`, `${root.slice(0, -4)}shared/z.ts`],
      },
      [`${store}node_modules/y/index.js`]: {},
      [`${root.slice(0, -4)}shared/z.ts`]: {},
      [`\0${root}ops/b.ts?proxy`]: {},
      [`${store}node_modules/p/lazy.js`]: {},
    })
    const plans = [
      ['/home/runner/work/hollware/app/', '/home/runner/work/hollware/node_modules/.pnpm/y@1.0.0/'],
      [
        '/Users/me/.t3/worktrees/hollware/t3-1/app/',
        '/Users/me/Library/pnpm/store/v10/links/y/1/h/',
      ],
      ['C:\\a\\app\\', 'D:\\pnpm\\store\\v10\\links\\y\\1\\h\\'],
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

  it('plans a build once, even when rolldown hands each call a context object of its own', () => {
    const asked: string[] = []
    const context = freshEachCall(graphOf(CHAIN), asked)
    const group = lazyChunks(options(0))
    const sample = [links[299] ?? '', links[0] ?? '', 'main', links[150] ?? '']
    const perCall = sample.map((id) => {
      const before = asked.length
      group.name(id, context())
      return asked.length - before
    })
    expect(perCall).toEqual([302, 0, 0, 0])
  })

  it('plans each build from its own graph, even through a context object rolldown reuses', () => {
    const first: Record<string, Spec> = {
      main: { entry: true, lazy: ['s'] },
      s: { bytes: 5_000 },
    }
    const second: Record<string, Spec> = {
      main: { entry: true, lazy: ['s', 'n'] },
      s: { imports: ['n'], bytes: 5_000 },
      n: { imports: ['s'], bytes: 5_000 },
    }
    let current = graphOf(first)
    const reused: ChunkGraph = { getModuleInfo: (id) => current.getModuleInfo(id) }
    const planner = chunkPlanner({ mergeBytes: 0, earlier: [] })
    planner.start('/repo')
    expect(['main', 's'].map((id) => planner.group.name(id, reused))).toEqual([null, NAME.s])
    current = graphOf(second)
    planner.start('/repo')
    const names = new Map<string, string>()
    for (const id of ['s', 'n', 'main']) {
      const name = planner.group.name(id, reused)
      if (name !== null) names.set(id, name)
    }
    expect([...names]).toEqual([
      ['s', NAME.n],
      ['n', NAME.n],
    ])
    expect(chunkCycle(second, names)).toBe(false)
  })

  it('refuses to name a module before a build starts', () => {
    const { group } = chunkPlanner({ mergeBytes: 0, earlier: [] })
    expect(() => group.name('s', graphOf({ s: {} }))).toThrow(
      'rolldown named s before the build started',
    )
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

type Environment = Parameters<HollwareChunksPlugin['configEnvironment']['handler']>[1]

const configure = (plugin: HollwareChunksPlugin, name: string, config: Environment) =>
  plugin.configEnvironment.handler(name, config)

interface Installed {
  readonly groups: readonly Record<string, unknown>[]
  readonly lazy: LazyChunksGroup
}

const isGroup = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function installed(
  plugin: HollwareChunksPlugin,
  environment: string,
  config: Environment = {},
): Installed {
  const output: unknown = configure(plugin, environment, config)?.build?.rolldownOptions?.output
  const splitting = isGroup(output) ? output.codeSplitting : undefined
  const groups = isGroup(splitting) && Array.isArray(splitting.groups) ? splitting.groups : []
  const records = groups.filter(isGroup)
  const [, , last] = records
  const named = last?.name
  const lazy: LazyChunksGroup = {
    name: (id, graph) => {
      if (typeof named !== 'function') return null
      const name: unknown = Reflect.apply(named, last, [id, graph])
      return typeof name === 'string' ? name : null
    },
    test: () => true,
  }
  return { groups: records, lazy }
}

const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'hollware-chunks-')))

afterAll(() => {
  rmSync(BASE, { recursive: true, force: true })
})

const at = (path: string): string => `${BASE}${path}`

const start = (plugin: HollwareChunksPlugin, name: string, root: string) => {
  mkdirSync(root, { recursive: true })
  plugin.buildStart.call({ environment: { name, config: { root } } })
}

const ENTRY = 'virtual:cloudflare/worker-entry'

const WORKER: Environment = { build: { rolldownOptions: { input: { index: ENTRY } } } }

describe('hollwareChunks of hollware/vite', () => {
  it('appends the read, preview and lazy groups to the Worker of the Cloudflare plugin, and to no other environment by default', () => {
    const plugin = hollwareChunks()
    expect([plugin.name, plugin.apply, plugin.configEnvironment.order]).toEqual([
      'hollware:chunks',
      'build',
      'post',
    ])
    const { groups } = installed(plugin, 'worker', {
      build: {
        rolldownOptions: {
          input: { index: ENTRY },
          output: { codeSplitting: { groups: [{ name: 'startup' }] } },
        },
      },
    })
    expect(groups.map((group) => group.name)).toEqual(['read', 'preview', expect.any(Function)])
    for (const [name, config] of [
      ['ssr', { consumer: 'server' as const }],
      ['client', { build: { rolldownOptions: { input: ENTRY } } }],
      ['browser', { consumer: 'client' as const, build: { rolldownOptions: { input: ENTRY } } }],
      ['user', { build: { rolldownOptions: { input: 'virtual:cloudflare/user-entry' } } }],
      ['split', { build: { rolldownOptions: { input: ENTRY, output: { codeSplitting: false } } } }],
    ] as const) {
      expect(configure(plugin, name, config)).toBe(undefined)
    }
    plugin.configResolved({
      environments: {
        client: { build: { rolldownOptions: { input: ENTRY } } },
        browser: { consumer: 'client', build: { rolldownOptions: { input: ENTRY } } },
        ssr: {},
        worker: WORKER,
      },
    })
  })

  it('finds the Worker entry in rolldownOptions or rollupOptions, as a string, an array or a record, under any prefix', () => {
    const inputs = [ENTRY, ['main.ts', `\0${ENTRY}`], { index: `/@id/__x00__${ENTRY}` }]
    for (const input of inputs) {
      for (const build of [
        { rolldownOptions: { input } },
        { rolldownOptions: {}, rollupOptions: { input } },
      ]) {
        const plugin = hollwareChunks()
        expect(installed(plugin, 'worker', { build }).groups).toHaveLength(3)
        plugin.configResolved({ environments: { client: {}, worker: { build } } })
      }
    }
  })

  it('refuses a build in which it finds no Worker, or one only once its configuration is resolved', () => {
    const plugin = hollwareChunks()
    expect(configure(plugin, 'ssr', {})).toBe(undefined)
    expect(() => plugin.configResolved({ environments: { client: {}, ssr: {} } })).toThrow(
      "hollwareChunks() groups the Worker of the Cloudflare plugin by default, and finds none among the environments client, ssr: add cloudflare() of @cloudflare/vite-plugin to plugins, or name the Hollware Worker's environment with hollwareChunks({ environments: ['<name>'] }).",
    )
    expect(() =>
      plugin.configResolved({ environments: { client: {}, ssr: {}, worker: WORKER } }),
    ).toThrow(
      "hollwareChunks() found the Worker entry of the environment worker only once its configuration was resolved, too late to group its chunks: name it with hollwareChunks({ environments: ['<name>'] }).",
    )
    hollwareChunks({ environments: ['ssr'] }).configResolved({
      environments: { client: {}, ssr: {} },
    })
  })

  it('looks for the Worker afresh in each resolution of the configuration of one instance', () => {
    const plugin = hollwareChunks()
    plugin.config()
    expect(installed(plugin, 'worker', WORKER).groups).toHaveLength(3)
    plugin.configResolved({ environments: { client: {}, worker: WORKER } })
    plugin.config()
    expect(configure(plugin, 'worker', {})).toBe(undefined)
    expect(() => plugin.configResolved({ environments: { client: {}, worker: WORKER } })).toThrow(
      "hollwareChunks() found the Worker entry of the environment worker only once its configuration was resolved, too late to group its chunks: name it with hollwareChunks({ environments: ['<name>'] }).",
    )
  })

  it('refuses to choose among several Workers, and groups exactly the environments it is given', () => {
    const several = hollwareChunks()
    expect(installed(several, 'worker', WORKER).groups).toHaveLength(3)
    expect(installed(several, 'auxiliary', WORKER).groups).toHaveLength(3)
    expect(() =>
      several.configResolved({ environments: { client: {}, worker: WORKER, auxiliary: WORKER } }),
    ).toThrow(
      "hollwareChunks() groups one Worker by default, and this build has worker, auxiliary: name the Hollware Worker's environment with hollwareChunks({ environments: ['<name>'] }).",
    )
    const plugin = hollwareChunks({ environments: ['auxiliary', 'ssr'] })
    expect(configure(plugin, 'worker', WORKER)).toBe(undefined)
    expect(installed(plugin, 'auxiliary', WORKER).groups).toHaveLength(3)
    expect(installed(plugin, 'ssr').groups).toHaveLength(3)
    plugin.configResolved({
      environments: { client: {}, ssr: {}, worker: WORKER, auxiliary: WORKER },
    })
    expect(() =>
      plugin.configResolved({ environments: { client: {}, ssr: {}, worker: {} } }),
    ).toThrow(
      'hollwareChunks() was given the environments auxiliary, which this build does not have: name environments of client, ssr, worker.',
    )
  })

  it('refuses an environment that already names a read, preview or lazy group, or has several outputs', () => {
    for (const name of ['read', 'preview', 'lazy']) {
      expect(() =>
        configure(hollwareChunks({ environments: ['worker'] }), 'worker', {
          build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name }] } } } },
        }),
      ).toThrow(
        `hollwareChunks() adds the group ${name} of the environment worker itself: remove it from build.rolldownOptions.output.codeSplitting.groups.`,
      )
    }
    expect(() =>
      configure(hollwareChunks({ environments: ['worker'] }), 'worker', {
        build: { rolldownOptions: { output: [{ format: 'es' }, { format: 'cjs' }] } },
      }),
    ).toThrow(
      'hollwareChunks() groups the chunks of a single output, and the environment worker has 2 in build.rolldownOptions.output: give it one output object.',
    )
  })

  it('reads and writes the output only in build.rolldownOptions, and refuses any build option only in build.rollupOptions unless both are one object', () => {
    const plugin = { name: 'user', transform: (code: string) => code }
    for (const rollupOptions of [
      { input: ENTRY },
      { external: ['ext-dep'] },
      { plugins: [plugin] },
      { input: ENTRY, output: { codeSplitting: false } },
      { [Symbol('option')]: true },
    ]) {
      expect(() =>
        configure(hollwareChunks({ environments: ['worker'] }), 'worker', {
          build: { rollupOptions },
        }),
      ).toThrow(
        'hollwareChunks() writes its groups to build.rolldownOptions, and the environment worker sets its build options only in build.rollupOptions: move its build options to build.rolldownOptions.',
      )
    }
    expect(() =>
      configure(hollwareChunks(), 'worker', { build: { rollupOptions: { input: ENTRY } } }),
    ).toThrow('the environment worker sets its build options only in build.rollupOptions')
    expect(
      installed(hollwareChunks({ environments: ['worker'] }), 'worker', {
        build: { rollupOptions: {} },
      }).groups,
    ).toHaveLength(3)
    const aliased = { input: ENTRY, external: ['ext-dep'], plugins: [plugin] }
    expect(
      installed(hollwareChunks(), 'worker', {
        build: { rolldownOptions: aliased, rollupOptions: aliased },
      }).groups.map((group) => group.name),
    ).toEqual(['read', 'preview', expect.any(Function)])
    const ignored = {
      input: 'main.ts',
      output: [
        { codeSplitting: { groups: [{ name: 'lazy', test: (id: string) => id.endsWith('.ts') }] } },
      ],
    }
    const config: Environment = {
      build: {
        rolldownOptions: {
          input: ENTRY,
          output: { codeSplitting: { groups: [{ name: 'startup', test: () => true }] } },
        },
        rollupOptions: ignored,
      },
    }
    const result = configure(hollwareChunks(), 'worker', config)
    expect(Object.keys(result?.build ?? {})).toEqual(['rolldownOptions'])
    expect(installed(hollwareChunks(), 'worker', config).groups.map((group) => group.name)).toEqual(
      ['read', 'preview', expect.any(Function)],
    )
    expect(config.build?.rollupOptions).toBe(ignored)
    expect(ignored).toEqual({
      input: 'main.ts',
      output: [{ codeSplitting: { groups: [{ name: 'lazy', test: expect.any(Function) }] } }],
    })
  })

  it('starts each build of an environment with no plan, keyed from the root Vite resolved', () => {
    const plugin = hollwareChunks({ mergeBytes: 0, environments: ['worker', 'one', 'two'] })
    const { lazy } = installed(plugin, 'worker')
    const first: Record<string, Spec> = {
      [at('/repo/main.ts')]: { entry: true, lazy: [at('/repo/s.ts')] },
    }
    first[at('/repo/s.ts')] = {}
    const second: Record<string, Spec> = {
      [at('/repo/main.ts')]: { entry: true, lazy: [at('/repo/s.ts'), at('/repo/n.ts')] },
      [at('/repo/s.ts')]: { imports: [at('/repo/n.ts')] },
      [at('/repo/n.ts')]: { imports: [at('/repo/s.ts')] },
    }
    let current = graphOf(first)
    const reused: ChunkGraph = { getModuleInfo: (id) => current.getModuleInfo(id) }
    expect(() => lazy.name(at('/repo/s.ts'), reused)).toThrow('before the build started')
    start(plugin, 'worker', at('/repo'))
    const once = lazy.name(at('/repo/s.ts'), reused)
    current = graphOf(second)
    start(plugin, 'worker', at('/repo'))
    expect([lazy.name(at('/repo/s.ts'), reused), lazy.name(at('/repo/n.ts'), reused)]).toEqual([
      NAME.rebuilt,
      NAME.rebuilt,
    ])
    expect(once).toBe(NAME.built)
    start(plugin, 'worker', at('/elsewhere/repo'))
    expect(lazy.name(at('/repo/s.ts'), reused)).toBe(NAME.moved)
    expect(installed(plugin, 'worker').lazy.name(at('/repo/n.ts'), reused)).toBe(NAME.moved)
  })

  it('builds the same files from a project reached through a symbolic link, run from another directory, whether or not Vite preserves the link', async () => {
    const project = at('/project')
    mkdirSync(project, { recursive: true })
    symlinkSync(project, at('/linked'))
    const plugin = fileURLToPath(new URL('../src/vite.ts', import.meta.url))
    writeFileSync(
      join(project, 'vite.config.ts'),
      `import { hollwareChunks } from ${JSON.stringify(plugin)}\nexport default {\n  logLevel: 'silent',\n  plugins: [hollwareChunks({ environments: ['ssr'], mergeBytes: 0 })],\n  build: { ssr: 'main.ts', outDir: 'dist', emptyOutDir: true, rolldownOptions: { output: { chunkFileNames: '[name].js' } } },\n}\n`,
    )
    writeFileSync(
      join(project, 'main.ts'),
      "export const load = () => [import('./a.ts'), import('./b.ts')]\n",
    )
    writeFileSync(join(project, 'a.ts'), "export const a = 'a'\n")
    writeFileSync(join(project, 'b.ts'), "export const b = 'b'\n")
    const files = async (directory: string, preserveSymlinks: boolean) => {
      await build({
        root: directory,
        configFile: join(directory, 'vite.config.ts'),
        resolve: { preserveSymlinks },
      })
      return readdirSync(join(project, 'dist')).sort()
    }
    expect(process.cwd()).not.toBe(project)
    const direct = await files(project, false)
    for (const preserveSymlinks of [false, true]) {
      expect(await files(at('/linked'), preserveSymlinks)).toEqual(direct)
    }
    expect(direct).toEqual(['lazy-0-90881fc49f3d6b90.js', 'lazy-1-90881fc49f3d6b90.js', 'main.mjs'])
  })

  it('keeps the input, externals and plugins a Worker sets only in build.rollupOptions, which Vite makes the same object as build.rolldownOptions', async () => {
    const project = at('/rollup-only')
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, 'a.ts'), 'export const a = 1\n')
    const worker = {
      name: 'worker-entry',
      config: () => ({
        builder: {},
        environments: {
          worker: {
            consumer: 'server' as const,
            build: {
              outDir: join(project, 'dist'),
              emptyOutDir: true,
              rollupOptions: {
                input: ENTRY,
                external: ['ext-dep'],
                output: { entryFileNames: '[name].js', chunkFileNames: '[name].js' },
                plugins: [
                  {
                    name: 'touch',
                    transform: (code: string, id: string) =>
                      id.endsWith('a.ts') ? `${code}export const touched = 'touched'\n` : null,
                  },
                ],
              },
            },
          },
        },
      }),
      resolveId: (id: string) => (id === ENTRY ? `\0${ENTRY}` : null),
      load: (id: string) =>
        id === `\0${ENTRY}`
          ? `import x from 'ext-dep'\nexport default { fetch: () => [x, import(${JSON.stringify(join(project, 'a.ts'))})] }\n`
          : null,
    }
    const builder = await createBuilder({
      root: project,
      configFile: false,
      logLevel: 'silent',
      plugins: [worker, hollwareChunks({ mergeBytes: 0 })],
    })
    const environment = builder.environments.worker
    if (environment === undefined) throw new Error('no worker environment')
    expect(environment.config.build.rolldownOptions).toBe(environment.config.build.rollupOptions)
    await builder.build(environment)
    const files = readdirSync(join(project, 'dist')).sort()
    expect(files).toEqual(['lazy-0-3354e4fcf2986e7c.js', 'worker-entry.js'])
    const [lazy = '', entry = ''] = files.map((file) =>
      readFileSync(join(project, 'dist', file), 'utf8'),
    )
    expect(entry).toContain('import x from "ext-dep";')
    expect(lazy).toContain('var touched = "touched";')
  })

  it('plans two environments apart, each from its own build', () => {
    const plugin = hollwareChunks({ mergeBytes: 0, environments: ['worker', 'one', 'two'] })
    const browser = installed(plugin, 'one').lazy
    const server = installed(plugin, 'two').lazy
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
    start(plugin, 'one', at('/repo'))
    start(plugin, 'two', at('/repo'))
    const graphs = { one: graphOf(client), two: graphOf(worker) }
    const named = { one: new Map<string, string>(), two: new Map<string, string>() }
    for (const [environment, id] of [
      ['one', 'x'],
      ['two', 'common'],
      ['one', 'common'],
      ['two', 'x'],
      ['one', 'y'],
    ] as const) {
      const group = environment === 'one' ? browser : server
      const name = group.name(id, graphs[environment])
      if (name !== null) named[environment].set(id, name)
    }
    expect(chunksOf(named.one)).toEqual([['common'], ['x'], ['y']])
    expect(chunksOf(named.two)).toEqual([['common', 'x']])
    start(plugin, 'one', at('/repo'))
    expect(server.name('x', graphs.two)).toBe(named.two.get('x'))
  })

  it('leaves to the read and preview groups exactly what they take', () => {
    const plugin = hollwareChunks({ mergeBytes: 0, environments: ['worker', 'one', 'two'] })
    const { groups, lazy } = installed(plugin, 'worker')
    const [read, preview] = groups
    const take = (test: unknown, id: string) =>
      typeof test === 'string' ? id.includes(test) : test instanceof RegExp && test.test(id)
    const ids = [
      '/src/ops/search.ts',
      '/dist/indexed-0a9f.mjs',
      '/src/ops/searching.ts',
      '/src/ops/candidate.ts',
      '/src/ops/other.ts',
    ]
    expect(ids.map((id) => take(read?.test, id))).toEqual([true, true, false, false, false])
    expect(ids.map((id) => take(preview?.test, id))).toEqual([false, false, false, true, false])
    const site: Record<string, Spec> = { main: { entry: true, lazy: ids } }
    for (const id of ids) site[id] = {}
    start(plugin, 'worker', at('/repo'))
    const graph = graphOf(site)
    expect(ids.map((id) => lazy.name(id, graph) === null)).toEqual(
      ids.map((id) => take(read?.test, id) || take(preview?.test, id)),
    )
  })

  it('merges a lazy chunk under 96 KiB by default, and under the size it is given', () => {
    const plan = (bytes: number, options?: { mergeBytes: number }) => {
      const site: Record<string, Spec> = {
        main: { entry: true, lazy: ['a', 'b', '/src/ops/search.ts', '/src/ops/candidate.ts'] },
        a: { imports: ['common'], bytes: 98_304 },
        b: { imports: ['common'], bytes },
        common: { bytes: 98_304 },
        '/src/ops/search.ts': {},
        '/src/ops/candidate.ts': {},
      }
      const plugin = hollwareChunks({ ...options, environments: ['worker'] })
      const { lazy } = installed(plugin, 'worker')
      start(plugin, 'worker', at('/repo'))
      const graph = graphOf(site)
      return Object.keys(site).map((id) => lazy.name(id, graph))
    }
    const [, a, b, common, search, candidate] = plan(98_303)
    expect([search, candidate]).toEqual([null, null])
    expect(b).toBe(common)
    expect(a).not.toBe(common)
    const [, , apart, other] = plan(98_304)
    expect(apart).not.toBe(other)
    const [, , small, rest] = plan(10, { mergeBytes: 0 })
    expect(small).not.toBe(rest)
  })
})

describe('hollware of hollware/vite', () => {
  const repo = join(fileURLToPath(new URL('.', import.meta.url)), '../../..')

  it('aliases the MCP SDK shims and the tables of Markdown to the files of @hollware/server the project resolves', () => {
    const [base] = hollware()
    expect(base.config({ root: join(repo, 'apps/playground') })).toStrictEqual({
      resolve: {
        alias: {
          '@modelcontextprotocol/server/_shims': join(repo, 'packages/server/src/mcp-shims.ts'),
          'character-entities': join(repo, 'packages/server/src/entity-shims.ts'),
          'uc.micro': join(repo, 'packages/server/src/unicode-shims.ts'),
        },
      },
    })
  })

  it('answers the OpenTelemetry API to the MCP SDK alone, before Vite resolves it', () => {
    const [, , telemetry] = hollware()
    telemetry.configResolved({ root: join(repo, 'apps/playground') })
    const sdk = '/repo/node_modules/@modelcontextprotocol/server/dist/index.mjs'
    const shim = join(repo, 'packages/server/src/otel-shims.ts')
    expect(telemetry.enforce).toBe('pre')
    expect([
      telemetry.resolveId('@opentelemetry/api', sdk),
      telemetry.resolveId('@opentelemetry/api', sdk.replaceAll('/', '\\')),
      telemetry.resolveId('@opentelemetry/api', '/repo/node_modules/@sentry/cloudflare/index.js'),
      telemetry.resolveId('@opentelemetry/api', '/repo/src/index.ts'),
      telemetry.resolveId('@opentelemetry/api'),
      telemetry.resolveId('zod', sdk),
    ]).toEqual([shim, shim, undefined, undefined, undefined, undefined])
  })

  it('minifies the Worker, names its chunks by their hash with one startup chunk first, and leaves the rest to hollwareChunks()', () => {
    const [base, chunks] = hollware()
    expect(base.name).toBe('hollware')
    expect(base.configEnvironment()).toStrictEqual({
      build: {
        minify: true,
        rolldownOptions: {
          output: {
            chunkFileNames: '[hash].js',
            codeSplitting: { groups: [{ name: 'startup', tags: ['$initial'] }] },
          },
        },
      },
    })
    expect(base.configEnvironment()).not.toBe(base.configEnvironment())
    expect([chunks.name, chunks.configEnvironment.order]).toEqual(['hollware:chunks', 'post'])
    expect(installed(chunks, 'worker', WORKER).groups.map((group) => group.name)).toEqual([
      'read',
      'preview',
      expect.any(Function),
    ])
    expect(hollware()[1]).not.toBe(chunks)
  })
})
