import { parseSync, Visitor } from 'vite-plus'
import { lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

const WRITERS = new Set(['renderMarkdown', 'renderFrontmatter', 'frontmatterOptions'])

export function checkComarkYaml(sources: readonly TextFile[]): Violation[] {
  const violations: Violation[] = []
  for (const source of sources) {
    const seen = new Set<number>()
    const report = (offset: number, name: string | null | undefined): void => {
      if (typeof name !== 'string' || !WRITERS.has(name) || seen.has(offset)) return
      seen.add(offset)
      violations.push({
        rule: 'comark-yaml/writer',
        file: source.path,
        message: `line ${lineAt(source.text, offset)} uses ${name}, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml`,
      })
    }
    new Visitor({
      Identifier(node) {
        report(node.start, node.name)
      },
      Literal(node) {
        if (typeof node.value === 'string') report(node.start, node.value)
      },
      TemplateLiteral(node) {
        if (node.expressions.length === 0) report(node.start, node.quasis[0]?.value.cooked)
      },
    }).visit(parseSync(source.path, source.text).program)
  }
  return violations
}
