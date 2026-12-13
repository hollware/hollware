import type { ESTree } from 'vite-plus'
import { parseSync, Visitor } from 'vite-plus'
import { lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

export interface ErrorStatusesInput {
  codes: readonly string[]
  table: { path: string; name: string; statuses: Readonly<Record<string, number>> }
  sources: readonly TextFile[]
}

function readsCode(node: ESTree.MemberExpression['property']): boolean {
  return node.type === 'MemberExpression' && !node.computed && node.property.name === 'code'
}

function namesTable(node: ESTree.Expression | ESTree.Super, name: string): boolean {
  return node.type === 'Identifier' && node.name === name
}

export function checkErrorStatuses(input: ErrorStatusesInput): Violation[] {
  const { table } = input
  const violations: Violation[] = []
  const report = (rule: string, file: string, message: string): void => {
    violations.push({ rule: `error-statuses/${rule}`, file, message })
  }
  for (const code of input.codes) {
    const status = table.statuses[code]
    if (status === undefined) {
      report('missing', table.path, `${table.name} gives the code ${code} no status: give it one.`)
    } else if (code === 'internal' && status !== 500) {
      report('internal', table.path, `${table.name} answers internal with ${status}, not 500.`)
    } else if (code !== 'internal' && (status === 500 || status < 400 || status > 599)) {
      report(
        'status',
        table.path,
        `${table.name} answers ${code} with ${status}: an error of the caller or of a dependency takes a 4xx or a 5xx other than 500.`,
      )
    }
  }
  for (const code of Object.keys(table.statuses)) {
    if (!input.codes.includes(code)) {
      report(
        'unknown',
        table.path,
        `${table.name} holds ${code}, which is no error code: remove it.`,
      )
    }
  }
  for (const source of input.sources) {
    new Visitor({
      MemberExpression(node) {
        if (!readsCode(node.property) || namesTable(node.object, table.name)) return
        report(
          'own-table',
          source.path,
          `line ${lineAt(source.text, node.start)} looks up an error code outside ${table.name}: answer it with ${table.name} of ${table.path}.`,
        )
      },
    }).visit(parseSync(source.path, source.text).program)
  }
  return violations
}
