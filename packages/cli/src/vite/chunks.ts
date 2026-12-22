import { createHash } from 'node:crypto'

export interface ChunkModule {
  readonly id: string
  readonly isEntry: boolean
  readonly code: string | null
  readonly importedIds: readonly string[]
  readonly dynamicallyImportedIds: readonly string[]
  readonly importers: readonly string[]
  readonly dynamicImporters: readonly string[]
}

export interface ChunkGraph {
  getModuleInfo(id: string): ChunkModule | null
}

export type ModuleTest = (id: string) => boolean

export interface LazyChunksOptions {
  readonly root: string
  readonly mergeBytes: number
  readonly earlier: readonly ModuleTest[]
}

interface Group {
  readonly members: string[]
  readonly entries: Set<number>
  bytes: number
}

const EXTERNAL_ID = /^[a-z][\d+.a-z-]+:/i

function discover(
  start: string,
  graph: ChunkGraph,
  plan: Map<string, string | null>,
): Map<string, ChunkModule> {
  const modules = new Map<string, ChunkModule>()
  const pending = [start]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (modules.has(id) || plan.has(id)) continue
    const info = graph.getModuleInfo(id)
    if (info === null || (info.code === null && EXTERNAL_ID.test(id))) {
      plan.set(id, null)
      continue
    }
    modules.set(id, info)
    pending.push(
      ...info.importedIds,
      ...info.dynamicallyImportedIds,
      ...info.importers,
      ...info.dynamicImporters,
    )
  }
  return modules
}

function staticClosure(
  start: readonly string[],
  modules: ReadonlyMap<string, ChunkModule>,
): Set<string> {
  const reached = new Set<string>()
  const pending = [...start]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (reached.has(id) || !modules.has(id)) continue
    reached.add(id)
    pending.push(...(modules.get(id)?.importedIds ?? []))
  }
  return reached
}

function reaches(
  edges: ReadonlyMap<number, ReadonlySet<number>>,
  from: number,
  to: number,
): boolean {
  const pending = [...(edges.get(from) ?? [])].filter((next) => next !== to)
  const seen = new Set<number>()
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (at === to) return true
    if (seen.has(at)) continue
    seen.add(at)
    pending.push(...(edges.get(at) ?? []))
  }
  return false
}

function similarity(a: ReadonlySet<number>, b: ReadonlySet<number>): number {
  let shared = 0
  for (const entry of a) if (b.has(entry)) shared += 1
  return shared / (a.size + b.size - shared)
}

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function planComponent(
  modules: ReadonlyMap<string, ChunkModule>,
  keys: ReadonlyMap<string, string>,
  options: LazyChunksOptions,
): readonly (readonly string[])[] {
  const ids = [...modules.keys()].sort(
    (a, b) => byCodeUnits(keys.get(a) ?? a, keys.get(b) ?? b) || byCodeUnits(a, b),
  )
  const captured = staticClosure(
    ids.filter((id) => modules.get(id)?.isEntry === true),
    modules,
  )
  for (const test of options.earlier) {
    for (const id of staticClosure(ids.filter(test), modules)) captured.add(id)
  }
  const own = ids.filter((id) => !captured.has(id))
  const roots = ids.filter((id) => {
    const info = modules.get(id)
    return info !== undefined && (info.isEntry || info.dynamicImporters.length > 0)
  })
  const entriesOf = new Map<string, Set<number>>()
  for (const [index, root] of roots.entries()) {
    for (const id of staticClosure([root], modules)) {
      const entries = entriesOf.get(id) ?? new Set<number>()
      entries.add(index)
      entriesOf.set(id, entries)
    }
  }
  const groups: Group[] = []
  const groupOf = new Map<string, number>()
  const byKey = new Map<string, number>()
  for (const id of own) {
    const entries = entriesOf.get(id) ?? new Set<number>()
    const key = [...entries].sort((a, b) => a - b).join(',')
    let index = byKey.get(key)
    if (index === undefined) {
      index = groups.length
      byKey.set(key, index)
      groups.push({ members: [], entries: new Set(entries), bytes: 0 })
    }
    const group = groups[index]
    if (group === undefined) continue
    group.members.push(id)
    group.bytes += modules.get(id)?.code?.length ?? 0
    groupOf.set(id, index)
  }
  const live = new Set(groups.keys())
  const edgesNow = (): Map<number, Set<number>> => {
    const edges = new Map<number, Set<number>>()
    for (const id of own) {
      const from = groupOf.get(id)
      if (from === undefined) continue
      for (const target of modules.get(id)?.importedIds ?? []) {
        const to = groupOf.get(target)
        if (to === undefined || to === from) continue
        const out = edges.get(from) ?? new Set<number>()
        out.add(to)
        edges.set(from, out)
      }
    }
    return edges
  }
  const mergeOnce = (): boolean => {
    const edges = edgesNow()
    const small = [...live]
      .filter((index) => (groups[index]?.bytes ?? 0) < options.mergeBytes)
      .sort((a, b) => (groups[a]?.bytes ?? 0) - (groups[b]?.bytes ?? 0) || a - b)
    for (const index of small) {
      const group = groups[index]
      if (group === undefined) continue
      let best: number | undefined
      let bestScore = -1
      for (const other of live) {
        const candidate = groups[other]
        if (other === index || candidate === undefined) continue
        if (reaches(edges, index, other) || reaches(edges, other, index)) continue
        const score = similarity(group.entries, candidate.entries)
        if (score > bestScore) {
          best = other
          bestScore = score
        }
      }
      const into = best === undefined ? undefined : groups[best]
      if (best === undefined || into === undefined) continue
      for (const id of group.members) {
        into.members.push(id)
        groupOf.set(id, best)
      }
      for (const entry of group.entries) into.entries.add(entry)
      into.bytes += group.bytes
      live.delete(index)
      return true
    }
    return false
  }
  while (mergeOnce());
  return [...live].sort((a, b) => a - b).map((index) => groups[index]?.members ?? [])
}

const NODE_MODULES = '/node_modules/'

function normalised(path: string): string {
  const slashed = path.split('\\').join('/')
  return /^[a-z]:\//.test(slashed)
    ? `${slashed.charAt(0).toUpperCase()}${slashed.slice(1)}`
    : slashed
}

export function stableKey(id: string, root: string): string {
  const virtual = id.startsWith('\0') ? '\0' : ''
  const path = normalised(id.slice(virtual.length))
  const packaged = path.lastIndexOf(NODE_MODULES)
  if (packaged !== -1) return `${virtual}node_modules/${path.slice(packaged + NODE_MODULES.length)}`
  const base = `${normalised(root).replace(/\/+$/, '')}/`
  return `${virtual}${path.startsWith(base) ? path.slice(base.length) : path}`
}

function planInto(
  plan: Map<string, string | null>,
  start: string,
  graph: ChunkGraph,
  options: LazyChunksOptions,
): void {
  const modules = discover(start, graph, plan)
  const keys = new Map([...modules.keys()].map((id) => [id, stableKey(id, options.root)]))
  const chunks = planComponent(modules, keys, options)
  const digest = createHash('sha256')
    .update([...keys.values()].sort(byCodeUnits).join('\n'))
    .digest('hex')
    .slice(0, 16)
  const width = String(Math.max(0, chunks.length - 1)).length
  for (const id of modules.keys()) plan.set(id, null)
  for (const [index, members] of chunks.entries()) {
    const name = `lazy-${String(index).padStart(width, '0')}-${digest}`
    for (const id of members) plan.set(id, name)
  }
}

export interface LazyChunksGroup {
  readonly name: (id: string, graph: ChunkGraph) => string | null
  readonly test: (id: string) => boolean
}

export function lazyChunks(options: LazyChunksOptions): LazyChunksGroup {
  const plans = new WeakMap<ChunkGraph, Map<string, string | null>>()
  return {
    test: () => true,
    name: (id, graph) => {
      let plan = plans.get(graph)
      if (plan === undefined) {
        plan = new Map()
        plans.set(graph, plan)
      }
      planInto(plan, id, graph, options)
      return plan.get(id) ?? null
    },
  }
}
