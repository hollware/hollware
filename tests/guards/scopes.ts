import type { Violation } from './types.ts'

export interface ScopedSpec {
  readonly name: string
  readonly scopes: readonly string[]
}

export type ScopeCategory =
  | { readonly kind: 'broad' | 'standalone' }
  | { readonly kind: 'fine'; readonly of: string }

export interface ScopesInput {
  readonly specsPath: string
  readonly scopesPath: string
  readonly scopes: readonly string[]
  readonly categories: Readonly<Record<string, ScopeCategory>>
  readonly specs: readonly ScopedSpec[]
  readonly pinned: Readonly<Record<string, readonly string[]>>
  readonly implied: Readonly<Record<string, readonly string[] | undefined>>
  readonly released: readonly (readonly [string, string])[]
}

function cycleFrom(edges: ReadonlyMap<string, readonly string[]>, start: string): string[] | null {
  const walk = (at: string, path: readonly string[]): string[] | null => {
    for (const next of edges.get(at) ?? []) {
      if (next === start) return [...path, next]
      if (path.includes(next)) continue
      const found = walk(next, [...path, next])
      if (found !== null) return found
    }
    return null
  }
  return walk(start, [start])
}

export function checkScopes(input: ScopesInput): Violation[] {
  const violations: Violation[] = []
  const report = (rule: string, file: string, message: string): void => {
    violations.push({ rule: `scopes/${rule}`, file, message })
  }
  const known = (scope: string) => Object.hasOwn(input.categories, scope)
  const categoryOf = (scope: string): ScopeCategory | undefined =>
    known(scope) ? input.categories[scope] : undefined
  for (const scope of input.scopes) {
    if (!known(scope)) {
      report(
        'uncategorized',
        input.scopesPath,
        `${scope} has no category: name it broad, standalone, or fine with the broad scope it belongs to.`,
      )
    }
  }
  for (const [scope, category] of Object.entries(input.categories)) {
    if (!input.scopes.includes(scope)) {
      report('gone', input.scopesPath, `${scope} has a category, but SCOPES lacks it.`)
    }
    if (category.kind === 'fine' && categoryOf(category.of)?.kind !== 'broad') {
      report(
        'parent',
        input.scopesPath,
        `${scope} belongs to ${category.of}, which is no broad scope.`,
      )
    }
  }
  const names = new Set(input.specs.map((spec) => spec.name))
  for (const spec of input.specs) {
    for (const scope of spec.scopes.filter((one) => !known(one))) {
      report('unknown-scope', input.specsPath, `${spec.name} asks for ${scope}, which is no scope.`)
    }
    for (const broad of spec.scopes) {
      for (const fine of (input.implied[broad] ?? []).filter((one) => spec.scopes.includes(one))) {
        report(
          'broad',
          input.specsPath,
          `${spec.name} asks for ${broad} beside ${fine}: ask only for ${fine}, which ${broad} implies.`,
        )
      }
    }
    const pinned = Object.hasOwn(input.pinned, spec.name) ? input.pinned[spec.name] : undefined
    if (pinned === undefined) {
      report(
        'unpinned',
        input.specsPath,
        `${spec.name} has no pinned scopes: pin the exact scopes it asks for.`,
      )
      continue
    }
    const asked = [...spec.scopes].sort()
    const expected = [...pinned].sort()
    if (asked.join(' ') !== expected.join(' ')) {
      report(
        'scopes',
        input.specsPath,
        `${spec.name} asks for ${asked.join(', ') || 'nothing'}, but its pinned scopes are ${expected.join(', ')}.`,
      )
    }
  }
  for (const name of Object.keys(input.pinned)) {
    if (!names.has(name)) {
      report('pinned-gone', input.specsPath, `${name} is pinned, but no operation has that name.`)
    }
  }
  const edges = new Map<string, readonly string[]>()
  for (const [from, implied] of Object.entries(input.implied)) {
    edges.set(from, implied ?? [])
    for (const to of implied ?? []) {
      const source = categoryOf(from)
      const target = categoryOf(to)
      if (source === undefined || target === undefined) {
        report(
          'unknown-endpoint',
          input.scopesPath,
          `${from} implies ${to}: ${source === undefined ? from : to} has no category.`,
        )
        continue
      }
      if (source.kind !== 'broad' || target.kind !== 'fine') {
        report(
          'direction',
          input.scopesPath,
          `${from} implies ${to}: only a broad scope implies, and only a fine scope is implied.`,
        )
        continue
      }
      if (target.of !== from) {
        report(
          'cross-primitive',
          input.scopesPath,
          `${from} implies ${to}, which belongs to ${target.of}.`,
        )
      }
    }
  }
  const cycles = new Set<string>()
  for (const from of edges.keys()) {
    const cycle = cycleFrom(edges, from)
    if (cycle === null) continue
    const key = cycle.slice(1).sort().join(' ')
    if (cycles.has(key)) continue
    cycles.add(key)
    report('cycle', input.scopesPath, `${cycle.join(' → ')}: an implication goes round.`)
  }
  for (const [scope, category] of Object.entries(input.categories)) {
    if (category.kind === 'fine' && input.implied[category.of]?.includes(scope) !== true) {
      report(
        'orphan',
        input.scopesPath,
        `${scope} is not implied by ${category.of}: a token made before it could not do what it did.`,
      )
    }
  }
  for (const [from, to] of input.released) {
    if (input.implied[from]?.includes(to) !== true) {
      report(
        'implication-removed',
        input.scopesPath,
        `${from} no longer implies ${to}, which a released version did: a token holding ${from} would lose it. Put it back.`,
      )
    }
  }
  return violations
}
