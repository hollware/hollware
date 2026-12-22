import { parseSync, Visitor } from 'vite-plus'
import { lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

const WRITERS = new Set(['renderMarkdown', 'renderFrontmatter', 'frontmatterOptions'])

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
    new Visitor({
      Identifier(node) {
        if (WRITERS.has(node.name)) report(node.start, node.name)
      },
    }).visit(parseSync(source.path, source.text).program)
  }
  return violations
}
