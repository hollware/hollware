import { isDeepStrictEqual } from 'node:util'
import { defaultConfigEntry } from '../support/ast.ts'
import { arrayAt, recordAt } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

const STARTUP_GROUP = { name: 'startup', tags: ['$initial'] }
const LAZY_GROUP = { name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 16_384 }

const buildOf = (config: TextFile): unknown => {
  const build = defaultConfigEntry(config.path, config.text, 'build')
  return build.ok ? build.value : undefined
}

const groupsOf = (build: unknown): unknown[] | undefined =>
  arrayAt(
    recordAt(recordAt(recordAt(build, 'rolldownOptions'), 'output'), 'codeSplitting'),
    'groups',
  )

export function checkWorkerBuild(input: {
  readonly playground: TextFile
  readonly starter: TextFile
}): Violation[] {
  const { playground, starter } = input
  const violations: Violation[] = []
  const measured = buildOf(playground)
  const groups = groupsOf(measured)
  if (!isDeepStrictEqual(groups?.[0], STARTUP_GROUP)) {
    violations.push({
      rule: 'worker-build/one-startup-chunk',
      file: playground.path,
      message: `Build the Worker with \`{ name: 'startup', tags: ['$initial'] }\` first in \`build.rolldownOptions.output.codeSplitting.groups\`, written as a literal: what runs at startup is one chunk, smaller gzipped than the many it would be split into.`,
    })
  }
  if (!isDeepStrictEqual(groups, [STARTUP_GROUP, LAZY_GROUP])) {
    violations.push({
      rule: 'worker-build/merged-lazy-chunks',
      file: playground.path,
      message: `Build the Worker with \`{ name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 16_384 }\` after the startup group, and no other group: the lazy chunks of the same routes are merged up to 16 KiB, about 10 KiB less gzipped in all.`,
    })
  }
  if (!isDeepStrictEqual(buildOf(starter), measured)) {
    violations.push({
      rule: 'worker-build/as-measured',
      file: starter.path,
      message: `Give the starter the \`build\` of ${playground.path}: budgets.json measures the playground, and a project deploys what the starter builds.`,
    })
  }
  return violations
}
