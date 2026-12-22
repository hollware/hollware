import type { ESTree } from 'vite-plus'
import { parseSync, Visitor } from 'vite-plus'
import { lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

const WRITERS = new Set(['renderMarkdown', 'renderFrontmatter', 'frontmatterOptions'])

function quotedName(node: ESTree.Node): string | undefined {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined
  }
  return undefined
}

export function checkComarkYaml(sources: readonly TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const source of sources) {
    const seen = new Set<number>()
    const report = (offset: number, name: string): void => {
      if (seen.has(offset)) return
      seen.add(offset)
      violations.push({
        rule: 'comark-yaml/writer',
        file: source.path,
        message: `line ${lineAt(source.text, offset)} uses ${name}, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml`,
      })
    }
    const reportQuoted = (node: ESTree.Node): void => {
      const name = quotedName(node)
      if (name !== undefined && WRITERS.has(name)) report(node.start, name)
    }
    new Visitor({
      Identifier(node) {
        if (WRITERS.has(node.name)) report(node.start, node.name)
      },
      Property(node) {
        reportQuoted(node.key)
      },
      PropertyDefinition(node) {
        reportQuoted(node.key)
      },
      MethodDefinition(node) {
        reportQuoted(node.key)
      },
      MemberExpression(node) {
        reportQuoted(node.property)
      },
      ImportSpecifier(node) {
        reportQuoted(node.imported)
      },
      ExportSpecifier(node) {
        reportQuoted(node.local)
        reportQuoted(node.exported)
      },
    }).visit(parseSync(source.path, source.text).program)
  }
  return violations
}
