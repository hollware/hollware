import type { Violation } from './types.ts'

export interface ScopedSpec {
  readonly name: string
  readonly effect: string
  readonly scopes: readonly string[]
}

export interface ScopesInput {
  readonly specsPath: string
  readonly scopesPath: string
  readonly specs: readonly ScopedSpec[]
  readonly implied: Readonly<Record<string, readonly string[] | undefined>>
  readonly primitiveOf: Readonly<Record<string, string | null>>
  readonly implications: readonly (readonly [string, string])[]
}

export function checkScopes(input: ScopesInput): Violation[] {
  const violations: Violation[] = []
  const report = (rule: string, file: string, message: string): void => {
    violations.push({ rule: `scopes/${rule}`, file, message })
  }
  const primitives = new Set(
    Object.values(input.primitiveOf).filter((scope): scope is string => scope !== null),
  )
  const implying = (scope: string): string[] =>
    Object.entries(input.implied)
      .filter(([, implied]) => implied?.includes(scope) === true)
      .map(([broad]) => broad)
  for (const spec of input.specs) {
    const asked = spec.scopes.filter((scope) => primitives.has(scope))
    if (spec.effect === 'read' && asked.length === 0) continue
    if (!(spec.name in input.primitiveOf)) {
      report(
        'unclassified',
        input.specsPath,
        `${spec.name} writes and names no primitive: give it the fine scope of its primitive, or null.`,
      )
      continue
    }
    const expected = input.primitiveOf[spec.name] ?? null
    if (asked.length > 1) {
      report(
        'one-primitive',
        input.specsPath,
        `${spec.name} asks for ${asked.join(', ')}: an operation asks for one fine scope.`,
      )
    }
    if (expected === null) {
      if (asked.length > 0) {
        report(
          'primitive',
          input.specsPath,
          `${spec.name} asks for ${asked.join(', ')}, but it belongs to no primitive.`,
        )
      }
      continue
    }
    if (!spec.scopes.includes(expected)) {
      report(
        'primitive',
        input.specsPath,
        `${spec.name} asks for ${spec.scopes.join(', ')}, not ${expected}, the fine scope of its primitive.`,
      )
      continue
    }
    for (const broad of implying(expected).filter((scope) => spec.scopes.includes(scope))) {
      report(
        'broad',
        input.specsPath,
        `${spec.name} asks for ${broad} beside ${expected}: ask only for ${expected}, which ${broad} implies.`,
      )
    }
  }
  for (const primitive of primitives) {
    if (implying(primitive).length === 0) {
      report(
        'orphan',
        input.scopesPath,
        `${primitive} is implied by no broad scope: a token made before it could not do what it did.`,
      )
    }
  }
  const recorded = new Set(input.implications.map(([broad, fine]) => `${broad} ${fine}`))
  for (const [broad, fine] of input.implications) {
    if (input.implied[broad]?.includes(fine) !== true) {
      report(
        'implication-removed',
        input.scopesPath,
        `${broad} no longer implies ${fine}: a token holding ${broad} would lose it. Put it back.`,
      )
    }
  }
  for (const [broad, implied] of Object.entries(input.implied)) {
    for (const fine of implied ?? []) {
      if (!recorded.has(`${broad} ${fine}`)) {
        report(
          'implication-unrecorded',
          input.scopesPath,
          `${broad} implies ${fine}, which the recorded implications lack: record it.`,
        )
      }
    }
  }
  return violations
}
