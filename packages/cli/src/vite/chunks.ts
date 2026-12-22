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
  start: readonly string[],
  graph: ChunkGraph,
  missing: Set<string>,
  planned: ReadonlyMap<string, string | null>,
): Map<string, ChunkModule> | null {
  const modules = new Map<string, ChunkModule>()
  const pending = [...start]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (modules.has(id) || missing.has(id)) continue
    if (planned.has(id)) return null
    const info = graph.getModuleInfo(id)
    if (info === null || (info.code === null && EXTERNAL_ID.test(id))) {
      missing.add(id)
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

function planComponent(
  modules: ReadonlyMap<string, ChunkModule>,
  options: LazyChunksOptions,
): readonly (readonly string[])[] {
  const ids = [...modules.keys()].sort()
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

const ABSOLUTE = /^(?:\/|[a-z]:\/)/i

function normalised(id: string): string {
  return id.split('\\').join('/')
}

function commonDirectory(ids: readonly string[]): string {
  const absolute = ids
    .map((id) => normalised(id).replace(/^\0/, ''))
    .filter((id) => ABSOLUTE.test(id))
  const [first] = absolute
  if (first === undefined) return ''
  let length = first.length
  for (const id of absolute) {
    let at = 0
    while (at < length && id[at] === first[at]) at += 1
    length = at
  }
  return first.slice(0, first.lastIndexOf('/', length - 1) + 1)
}

function chunkNames(chunks: readonly (readonly string[])[], ids: readonly string[]): string[] {
  const directory = commonDirectory(ids)
  const width = String(Math.max(0, chunks.length - 1)).length
  const taken = new Set<string>()
  return chunks.map(([first = ''], index) => {
    const key = normalised(first)
    const relative = directory.length > 1 ? key.split(directory).join('') : key
    const place = String(index).padStart(width, '0')
    let name = ''
    for (let attempt = 0; name === '' || taken.has(name); attempt += 1) {
      const input = attempt === 0 ? relative : `${relative}\0${attempt}`
      name = `lazy-${place}-${createHash('sha256').update(input).digest('hex').slice(0, 16)}`
    }
    taken.add(name)
    return name
  })
}

function nameChunks(
  modules: ReadonlyMap<string, ChunkModule>,
  options: LazyChunksOptions,
): Map<string, string> {
  const chunks = planComponent(modules, options)
  const names = chunkNames(chunks, [...modules.keys()])
  const named = new Map<string, string>()
  for (const [index, members] of chunks.entries()) {
    for (const id of members) named.set(id, names[index] ?? '')
  }
  return named
}

export function planLazyChunks(
  start: readonly string[],
  graph: ChunkGraph,
  options: LazyChunksOptions,
): Map<string, string> {
  const modules = discover(start, graph, new Set(), new Map()) ?? new Map<string, ChunkModule>()
  return nameChunks(modules, options)
}

export interface LazyChunksGroup {
  readonly name: (id: string, graph: ChunkGraph) => string | null
  readonly test: (id: string) => boolean
}

interface Build {
  readonly planned: Map<string, string | null>
  readonly seen: Map<string, ChunkModule | null>
  readonly missing: Set<string>
  readonly named: Set<string>
}

const newBuild = (): Build => ({
  planned: new Map(),
  seen: new Map(),
  missing: new Set(),
  named: new Set(),
})

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => b[index] === id)

function unchanged(recorded: ChunkModule | null | undefined, current: ChunkModule | null): boolean {
  if (recorded === undefined) return false
  if (recorded === null || current === null) return recorded === current
  return (
    recorded.isEntry === current.isEntry &&
    recorded.code?.length === current.code?.length &&
    sameIds(recorded.importedIds, current.importedIds) &&
    sameIds(recorded.dynamicallyImportedIds, current.dynamicallyImportedIds) &&
    sameIds(recorded.importers, current.importers) &&
    sameIds(recorded.dynamicImporters, current.dynamicImporters)
  )
}

function lookup(id: string, graph: ChunkGraph): ChunkModule | null {
  const info = graph.getModuleInfo(id)
  return info === null || (info.code === null && EXTERNAL_ID.test(id)) ? null : info
}

export function lazyChunks(options: LazyChunksOptions): LazyChunksGroup {
  const builds = new WeakMap<ChunkGraph, Build>()
  return {
    test: () => true,
    name: (id, graph) => {
      let build = builds.get(graph)
      if (build !== undefined && !build.named.has(id) && build.seen.has(id)) {
        const current = lookup(id, graph)
        if (unchanged(build.seen.get(id), current)) {
          build.named.add(id)
          return build.planned.get(id) ?? null
        }
        build = undefined
      }
      if (build === undefined || build.named.has(id)) {
        build = newBuild()
        builds.set(graph, build)
      }
      build.named.add(id)
      let modules = discover([id], graph, build.missing, build.planned)
      if (modules === null) {
        build = newBuild()
        build.named.add(id)
        builds.set(graph, build)
        modules = discover([id], graph, build.missing, build.planned) ?? new Map()
      }
      for (const [module, info] of modules) {
        build.planned.set(module, null)
        build.seen.set(module, info)
      }
      for (const missing of build.missing)
        if (!build.seen.has(missing)) build.seen.set(missing, null)
      for (const [member, name] of nameChunks(modules, options)) build.planned.set(member, name)
      return build.planned.get(id) ?? null
    },
  }
}
