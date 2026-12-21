import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'
import {
  lazyChunks,
  planLazyChunks,
  type ChunkGraph,
  type ChunkModule,
} from '../src/vite/chunks.ts'
import { hollware } from '../src/vite.ts'

interface Spec {
  readonly entry?: boolean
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
      code: 'x'.repeat(spec.bytes ?? 10),
      importedIds: spec.imports ?? [],
      dynamicallyImportedIds: spec.lazy ?? [],
      importers: Object.keys(specs).filter((other) => specs[other]?.imports?.includes(id)),
      dynamicImporters: Object.keys(specs).filter((other) => specs[other]?.lazy?.includes(id)),
    })
  }
  return { getModuleInfo: (id) => modules.get(id) ?? null }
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
    expect(merged).toBeGreaterThan(250)
  })
})

describe('lazyChunks', () => {
  it('names each module the test saw once the test has seen them all, and starts over for another build', () => {
    const group = lazyChunks(options(0))
    for (const id of Object.keys(SITE)) expect(group.test(id)).toBe(true)
    const graph = graphOf(SITE)
    expect(group.name('main', graph)).toBe(null)
    expect(group.name('a', graph)).not.toBe(group.name('b', graph))
    const other: Record<string, Spec> = { main: { entry: true, lazy: ['c'] }, c: {} }
    for (const id of Object.keys(other)) group.test(id)
    expect(group.name('a', graphOf(other))).toBe(null)
    expect(group.name('c', graphOf(other))).toBe('lazy-0')
  })
})

describe('hollware()', () => {
  const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..')

  it('aliases the MCP SDK shims to the files of @hollware/server the project resolves', () => {
    expect(hollware().config({ root: join(repo, 'apps/playground') })).toStrictEqual({
      resolve: {
        alias: {
          '@modelcontextprotocol/server/_shims': join(repo, 'packages/server/src/mcp-shims.ts'),
          '@opentelemetry/api': join(repo, 'packages/server/src/otel-shims.ts'),
        },
      },
    })
  })

  it('gives each environment a lazy group of its own, so two builds never share their modules', () => {
    const plugin = hollware()
    const lazyOf = () =>
      plugin.configEnvironment().build.rolldownOptions.output.codeSplitting.groups[3]
    expect(lazyOf()).not.toBe(lazyOf())
  })

  it('merges a lazy chunk under 96 KiB, and leaves the reads and the previews to their groups', () => {
    const plan = (bytes: number) => {
      const site: Record<string, Spec> = {
        main: { entry: true, lazy: ['a', 'b', '/src/ops/search.ts', '/src/ops/candidate.ts'] },
        a: { bytes: 98_304 },
        b: { bytes },
        '/src/ops/search.ts': {},
        '/src/ops/candidate.ts': {},
      }
      const lazy =
        hollware().configEnvironment().build.rolldownOptions.output.codeSplitting.groups[3]
      if (
        lazy === undefined ||
        typeof lazy.name !== 'function' ||
        typeof lazy.test !== 'function'
      ) {
        throw new Error('the fourth group is not the lazy one')
      }
      const { name, test } = lazy
      for (const id of Object.keys(site)) test(id)
      const graph = graphOf(site)
      return Object.keys(site).map((id) => name(id, graph))
    }
    const [, a, b, search, candidate] = plan(98_303)
    expect([search, candidate]).toEqual([null, null])
    expect(a).toBe(b)
    const [, apart, other] = plan(98_304)
    expect(apart).not.toBe(other)
  })
})
