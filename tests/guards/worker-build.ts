import type { TextFile, Violation } from './types.ts'

const STARTUP_GROUP = "groups: [{ name: 'startup', tags: ['$initial'] }]"

const buildOf = (config: TextFile) =>
  /\n {2}build: \{\n[\s\S]*?\n {2}\},\n/.exec(config.text.replaceAll('\r\n', '\n'))?.[0]

export function checkWorkerBuild(input: {
  readonly playground: TextFile
  readonly starter: TextFile
}): Violation[] {
  const { playground, starter } = input
  const violations: Violation[] = []
  const measured = buildOf(playground)
  if (measured === undefined || !measured.includes(STARTUP_GROUP)) {
    violations.push({
      rule: 'worker-build/one-startup-chunk',
      file: playground.path,
      message: `Build the Worker with \`${STARTUP_GROUP}\` in \`build.rolldownOptions.output.codeSplitting\`: what runs at startup is one chunk, smaller gzipped than the many it would be split into.`,
    })
  }
  if (buildOf(starter) !== measured) {
    violations.push({
      rule: 'worker-build/as-measured',
      file: starter.path,
      message: `Give the starter the \`build\` of ${playground.path}: budgets.json measures the playground, and a project deploys what the starter builds.`,
    })
  }
  return violations
}
