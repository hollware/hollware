import type { TextFile, Violation } from './types.ts'

const STARTUP_GROUP = "{ name: 'startup', tags: ['$initial'] },"
const LAZY_GROUP = "{ name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 16_384 },"
const GROUPS = `groups: [\n            ${STARTUP_GROUP}\n            ${LAZY_GROUP}\n          ],`
const FIRST = `groups: [\n            ${STARTUP_GROUP}\n`

const buildOf = (config: TextFile) =>
  /\n {2}build: \{\n[\s\S]*?\n {2}\},\n/.exec(config.text.replaceAll('\r\n', '\n'))?.[0]

export function checkWorkerBuild(input: {
  readonly playground: TextFile
  readonly starter: TextFile
}): Violation[] {
  const { playground, starter } = input
  const violations: Violation[] = []
  const measured = buildOf(playground)
  if (measured === undefined || !measured.includes(FIRST)) {
    violations.push({
      rule: 'worker-build/one-startup-chunk',
      file: playground.path,
      message: `Build the Worker with \`${STARTUP_GROUP}\` first in \`build.rolldownOptions.output.codeSplitting.groups\`: what runs at startup is one chunk, smaller gzipped than the many it would be split into.`,
    })
  }
  if (measured === undefined || !measured.includes(GROUPS)) {
    violations.push({
      rule: 'worker-build/merged-lazy-chunks',
      file: playground.path,
      message: `Build the Worker with \`${LAZY_GROUP}\` after the startup group, and no other group: the lazy chunks of the same routes are merged up to 16 KiB, about 10 KiB less gzipped in all.`,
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
