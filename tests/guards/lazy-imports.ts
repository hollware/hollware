import { parseSync, Visitor } from 'vite-plus'
import { lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

const BARE = /^[^./]/

export function checkLazyImports(sources: readonly TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const source of sources) {
    const destructured = new Set<number>()
    const lazy: { start: number; specifier: string }[] = []
    new Visitor({
      VariableDeclarator(node) {
        if (
          node.id.type === 'ObjectPattern' &&
          node.init?.type === 'AwaitExpression' &&
          node.init.argument.type === 'ImportExpression'
        ) {
          destructured.add(node.init.argument.start)
        }
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal' && typeof node.source.value === 'string') {
          if (BARE.test(node.source.value))
            lazy.push({ start: node.start, specifier: node.source.value })
        }
      },
    }).visit(parseSync(source.path, source.text).program)
    for (const { start, specifier } of lazy) {
      if (destructured.has(start)) continue
      violations.push({
        rule: 'lazy-imports/whole',
        file: source.path,
        message: `line ${lineAt(source.text, start)} loads all of ${specifier}: name what it uses, as in const { a } = await import('${specifier}'), so the build of the Worker leaves out the rest`,
      })
    }
  }
  return violations
}
