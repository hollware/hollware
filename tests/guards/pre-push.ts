import { isDeepStrictEqual } from 'node:util'
import { isRecord, isStringArray } from '../support/values.ts'
import { vpRunTasks } from '../support/vp.ts'
import type { TextFile, Violation } from './types.ts'
import { describeStep, parseWorkflow } from './workflow-model.ts'

export const VERIFIER = '.github/scripts/verify-local-checks.sh'

const LOCAL = 'check:local'
export const AUDIT = 'pnpm audit --audit-level=moderate'
const CI = '.github/workflows/ci.yml'

export interface Gate {
  readonly path: string
  readonly sha: string
  readonly job?: string
  readonly before?: string
}

export const GATES: readonly Gate[] = [
  {
    path: CI,
    sha: '${{ github.event.pull_request.head.sha || github.sha }}',
  },
  { path: '.github/workflows/release.yml', sha: '${{ github.sha }}', job: 'promotion-check' },
  {
    path: '.github/workflows/deploy.yml',
    sha: '${{ github.sha }}',
    before: 'node scripts/deploy.ts',
  },
]

export interface PrePushInput {
  readonly hook: string | undefined
  readonly delegate?: { readonly hook: string; readonly command: readonly string[] }
  readonly graph: Readonly<Record<string, readonly string[]>>
  readonly local: readonly string[]
  readonly verifier: string
  readonly workflows: readonly TextFile[]
}

export function requiredChecks(script: string): string[] | undefined {
  const block = /^required=\(\n([\s\S]*?)\n\)$/m.exec(script)?.[1]
  if (block === undefined) return undefined
  return block.split('\n').map((line) => line.trim().replace(/^"(.*)"$/, '$1'))
}

function checkGate(
  gate: Gate,
  file: TextFile | undefined,
  report: (rule: string, file: string, message: string) => void,
): void {
  if (file === undefined) {
    report('gate', gate.path, `${gate.path} is missing: it must verify the attestation`)
    return
  }
  const workflow = parseWorkflow(file)
  const jobs = workflow.jobs.filter((job) => gate.job === undefined || job.id === gate.job)
  const verifying = jobs.flatMap((job) =>
    job.steps
      .filter((step) => step.run?.includes(VERIFIER) === true)
      .map((step) => ({ job, step })),
  )
  if (verifying.length === 0) {
    report(
      'gate',
      gate.path,
      `${gate.job === undefined ? 'no job' : `job "${gate.job}" has no step that`} runs ${VERIFIER}: what it runs after was never checked`,
    )
  }
  for (const { job, step } of verifying) {
    if (step.env['CHECKED_SHA'] !== gate.sha) {
      report(
        'gate',
        gate.path,
        `${describeStep(job.id, step)}: env "CHECKED_SHA" must be ${JSON.stringify(gate.sha)}, the commit it runs on, found ${JSON.stringify(step.env['CHECKED_SHA'])}`,
      )
    }
    const before = gate.before
    if (before === undefined) continue
    const gated = job.steps.find((other) => other.run?.includes(before) === true)
    if (gated === undefined || gated.index < step.index) {
      report(
        'gate',
        gate.path,
        `${describeStep(job.id, step)}: it must run before the step that runs ${before}, in the same job`,
      )
    }
  }
}

export function checkPrePush(input: PrePushInput): Violation[] {
  const violations: Violation[] = []
  const report = (rule: string, file: string, message: string) =>
    violations.push({ rule: `pre-push/${rule}`, file, message })

  const delegated =
    input.delegate !== undefined &&
    input.hook?.includes(input.delegate.hook) === true &&
    vpRunTasks(input.delegate.command.join(' ')).includes(LOCAL)
  if (input.hook === undefined || !(vpRunTasks(input.hook).includes(LOCAL) || delegated)) {
    report('hook', '.vite-hooks/pre-push', `the hook must run "vp run ${LOCAL}"`)
  }
  if (input.graph[LOCAL] === undefined) {
    report('task', 'vite.config.ts', `the root vite.config.ts has no task ${LOCAL}`)
    return violations
  }
  if (!input.local.some((command) => command.includes('.github/scripts/changeset-check.sh'))) {
    report(
      'changeset',
      'vite.config.ts',
      `${LOCAL} must run .github/scripts/changeset-check.sh: no other check asks a change of a published package for its changeset`,
    )
  }
  if (!input.local.includes(AUDIT)) {
    report(
      'audit',
      'vite.config.ts',
      `${LOCAL} must run "${AUDIT}": the whole lockfile, private apps and examples too, stays free of moderate and high advisories`,
    )
  }
  const required = requiredChecks(input.verifier)
  if (!isDeepStrictEqual(required, input.local)) {
    report(
      'attested',
      VERIFIER,
      `its "required" must list the commands of ${LOCAL} in their order, ${JSON.stringify(input.local)}, found ${JSON.stringify(required)}: CI would accept a tree some check never ran on, or refuse every tree`,
    )
  }

  const byPath = new Map(input.workflows.map((file) => [file.path, file]))
  for (const gate of GATES) checkGate(gate, byPath.get(gate.path), report)

  const ci = byPath.get(CI)
  const triggers = ci === undefined ? {} : parseWorkflow(ci).triggers
  const on = isRecord(triggers) ? triggers : {}
  const push = isRecord(on['push']) ? on['push']['branches'] : undefined
  if (!('pull_request' in on) || !isStringArray(push) || !push.includes('main')) {
    report(
      'ci-triggers',
      CI,
      `ci.yml must verify every pull request and every push to main, found the events ${JSON.stringify(Object.keys(on))} and the branches ${JSON.stringify(push)}`,
    )
  }
  return violations
}
