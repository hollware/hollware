import { posix } from 'node:path'
import type { ESTree } from 'vite-plus'
import { parseSync, Visitor } from 'vite-plus'
import { analyzeSource, lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

export const INVOKE = 'packages/server/src/ops/invoke.ts'

export const BOUNDARY = 'packages/server/src/boundary.ts'

function namesHandlers(node: ESTree.Node): boolean {
  if (node.type === 'Identifier') return node.name === 'handlers'
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.property.name === 'handlers'
  )
}

function keyName(node: ESTree.Node): string | null {
  if (node.type === 'Identifier') return node.name
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  return null
}

export function checkDispatch(
  sources: readonly TextFile[],
  writes: ReadonlySet<string>,
): Violation[] {
  const violations: Violation[] = []
  for (const source of sources) {
    const report = (rule: string, offset: number, message: string): void => {
      violations.push({
        rule,
        file: source.path,
        message: `line ${lineAt(source.text, offset)} ${message}`,
      })
    }
    if (source.path !== BOUNDARY) {
      for (const reference of analyzeSource(source.path, source.text).references) {
        if (!reference.specifier.startsWith('.')) continue
        const target = posix.join(posix.dirname(source.path), reference.specifier)
        if (target === INVOKE) {
          violations.push({
            rule: 'dispatch/invoke',
            file: source.path,
            message: `line ${reference.line} imports ${INVOKE}: only ${BOUNDARY} invokes an operation, after it authorizes and parses it`,
          })
        }
      }
    }
    if (source.path === INVOKE) continue
    new Visitor({
      MemberExpression(node) {
        if (!namesHandlers(node.object)) return
        if (node.computed) {
          report(
            'dispatch/handler',
            node.start,
            `picks a handler by a computed name: only ${INVOKE} does, behind ${BOUNDARY}`,
          )
          return
        }
        const name = keyName(node.property)
        if (name !== null && writes.has(name)) {
          report(
            'dispatch/handler',
            node.start,
            `reads the handler of ${name}, which changes a site: call it through ${BOUNDARY}`,
          )
        }
      },
      VariableDeclarator(node) {
        if (node.init === null || node.id.type !== 'ObjectPattern' || !namesHandlers(node.init)) {
          return
        }
        for (const property of node.id.properties) {
          if (property.type !== 'Property') continue
          const name = property.computed ? null : keyName(property.key)
          if (name === null || writes.has(name)) {
            report(
              'dispatch/handler',
              property.start,
              `takes the handler of ${name ?? 'a computed name'} out of the table: call it through ${BOUNDARY}`,
            )
          }
        }
      },
    }).visit(parseSync(source.path, source.text).program)
  }
  return violations
}
