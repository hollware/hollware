import type { TextFile, Violation } from './types.ts'

export const MAX_AGENTS_CHARACTERS = 12_000

export interface AgentsSizeInput {
  docs: readonly TextFile[]
  max: number
}

export function checkAgentsSize(input: AgentsSizeInput): Violation[] {
  const violations: Violation[] = []
  for (const doc of input.docs) {
    const chain = input.docs.filter(({ path }) =>
      doc.path.startsWith(path.slice(0, -'AGENTS.md'.length)),
    )
    const bytes = new TextEncoder().encode(chain.map(({ text }) => text).join('\n\n')).length
    if (bytes > 32_768)
      violations.push({
        rule: 'agents-size/chain',
        file: doc.path,
        message: `the instruction chain uses ${bytes} bytes, over 32 KiB: move version-specific detail to its own boundary`,
      })
    const length = Array.from(doc.text).length
    if (length > input.max) {
      violations.push({
        rule: 'agents-size/too-long',
        file: doc.path,
        message: `the file has ${length} characters, ${length - input.max} over the limit of ${input.max}: move detail into a test, a lint rule or a nested AGENTS.md`,
      })
    }
  }
  return violations
}
