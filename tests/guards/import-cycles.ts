import { posix } from 'node:path'
import { parseSync, Visitor } from 'vite-plus'
import type { TextFile, Violation } from './types.ts'

export const CYCLE_FREE_ROOTS = [
  'packages/core/src/',
  'packages/server/src/',
  'packages/client/src/',
] as const

function staticImports(source: TextFile, known: ReadonlySet<string>): string[] {
  const targets: string[] = []
  const add = (specifier: string): void => {
    if (!specifier.startsWith('.')) return
    const target = posix.normalize(posix.join(posix.dirname(source.path), specifier))
    if (known.has(target)) targets.push(target)
  }
  new Visitor({
    ImportDeclaration(node) {
      if (node.importKind === 'type') return
      const typeOnly =
        node.specifiers.length > 0 &&
        node.specifiers.every(
          (specifier) => specifier.type === 'ImportSpecifier' && specifier.importKind === 'type',
        )
      if (!typeOnly) add(node.source.value)
    },
    ExportAllDeclaration(node) {
      if (node.exportKind !== 'type') add(node.source.value)
    },
    ExportNamedDeclaration(node) {
      if (node.source === null || node.exportKind === 'type') return
      const typeOnly =
        node.specifiers.length > 0 &&
        node.specifiers.every((specifier) => specifier.exportKind === 'type')
      if (!typeOnly) add(node.source.value)
    },
  }).visit(parseSync(source.path, source.text).program)
  return targets
}

export function checkImportCycles(sources: readonly TextFile[]): Violation[] {
  const known = new Set(sources.map((source) => source.path))
  const edges = new Map(sources.map((source) => [source.path, staticImports(source, known)]))
  const order = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const cycles: string[][] = []
  const visit = (path: string): void => {
    order.set(path, order.size)
    low.set(path, order.get(path) ?? 0)
    stack.push(path)
    for (const next of edges.get(path) ?? []) {
      if (!order.has(next)) {
        visit(next)
        low.set(path, Math.min(low.get(path) ?? 0, low.get(next) ?? 0))
      } else if (stack.includes(next)) {
        low.set(path, Math.min(low.get(path) ?? 0, order.get(next) ?? 0))
      }
    }
    if (low.get(path) !== order.get(path)) return
    const component: string[] = []
    for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
      component.push(top)
      if (top === path) break
    }
    if (component.length > 1 || (edges.get(path) ?? []).includes(path)) {
      cycles.push(component.sort())
    }
  }
  for (const path of [...known].sort()) if (!order.has(path)) visit(path)
  return cycles
    .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''))
    .map((cycle) => ({
      rule: 'import-cycles',
      file: cycle[0] ?? '',
      message: `imports itself through ${cycle.join(', ')}: a static import cycle runs one module before another it reads has set its exports, and the Worker's chunks can import each other. Move what both need into a module of its own, or import it with import().`,
    }))
}
