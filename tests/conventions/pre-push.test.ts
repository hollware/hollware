import { describe, expect, it } from 'vite-plus/test'
import { CHECK, HOOK as DELEGATE, localChecks } from '../../scripts/pre-push.ts'
import rootConfig from '../../vite.config.ts'
import {
  AUDIT,
  checkPrePush,
  GATES,
  type PrePushInput,
  requiredChecks,
  VERIFIER,
} from '../guards/pre-push.ts'
import { checkReviewGate, HOOK_SCRIPT } from '../guards/review-gate.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readBytesIfExists, readText } from '../support/repo.ts'
import { taskGraph } from '../support/vp.ts'

const GRAPH = { 'check:local': ['check:push'], 'check:push': [] }
const HOOK = 'vp run check:local\n'
const LOCAL = [
  'EVENT_NAME=local bash .github/scripts/changeset-check.sh',
  AUDIT,
  'vp run check:push',
]
const VERIFY = `required=(\n  "EVENT_NAME=local bash .github/scripts/changeset-check.sh"\n  "${AUDIT}"\n  "vp run check:push"\n)\n`

const step = (sha: string) =>
  `      - env:\n          CHECKED_SHA: ${sha}\n        run: bash .github/scripts/verify-local-checks.sh\n`
const CI_YML = `on:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  verify:\n    steps:\n${step('${{ github.event.pull_request.head.sha || github.sha }}')}`
const RELEASE_YML = `jobs:\n  promotion-check:\n    steps:\n${step('${{ github.sha }}')}`
const DEPLOY_YML = `jobs:\n  deploy:\n    steps:\n${step('${{ github.sha }}')}      - run: node scripts/deploy.ts --target "$target"\n`

function input(
  overrides: Partial<PrePushInput> & { ci?: string; release?: string; deploy?: string } = {},
): PrePushInput {
  return {
    hook: HOOK,
    graph: GRAPH,
    local: LOCAL,
    verifier: VERIFY,
    workflows: [
      file('.github/workflows/ci.yml', overrides.ci ?? CI_YML),
      file('.github/workflows/release.yml', overrides.release ?? RELEASE_YML),
      file('.github/workflows/deploy.yml', overrides.deploy ?? DEPLOY_YML),
    ],
    ...overrides,
  }
}

const rules = (violations: ReturnType<typeof checkPrePush>) =>
  violations.map((violation) => violation.rule)

describe('pre-push', () => {
  it('the hook runs check:local, and CI, a release and a deploy each need its signed attestation', () => {
    const hook = readBytesIfExists('.vite-hooks/pre-push')?.toString('utf8')
    expect(
      describeViolations(
        checkPrePush({
          hook,
          delegate: { hook: DELEGATE, command: CHECK },
          graph: taskGraph(rootConfig),
          local: localChecks(),
          verifier: readText(VERIFIER),
          workflows: GATES.map((gate) => file(gate.path, readText(gate.path))),
        }),
      ),
    ).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('accepts a hook, a task, a verifier and gates that agree', () => {
      expect(checkPrePush(input())).toEqual([])
    })

    it('reports a hook that does not run check:local', () => {
      expect(checkPrePush(input({ hook: 'vp run check:push\n' }))).toEqual([
        {
          rule: 'pre-push/hook',
          file: '.vite-hooks/pre-push',
          message: 'the hook must run "vp run check:local"',
        },
      ])
    })

    it('accepts a hook that runs a script which runs check:local, and no script that runs less', () => {
      const hook = 'exec node scripts/pre-push.ts "$@"\n'
      const delegate = (command: readonly string[]) => ({
        hook: 'node scripts/pre-push.ts "$@"',
        command,
      })
      expect(
        checkPrePush(input({ hook, delegate: delegate(['vp', 'run', 'check:local']) })),
      ).toEqual([])
      expect(
        rules(checkPrePush(input({ hook, delegate: delegate(['vp', 'run', 'check:push']) }))),
      ).toEqual(['pre-push/hook'])
      expect(
        rules(
          checkPrePush(
            input({
              hook: 'exec node scripts/other.ts\n',
              delegate: delegate(['vp', 'run', 'check:local']),
            }),
          ),
        ),
      ).toEqual(['pre-push/hook'])
    })

    it('reports a config with no check:local', () => {
      expect(rules(checkPrePush(input({ graph: { 'check:push': [] } })))).toEqual(['pre-push/task'])
    })

    it('reports a check:local that no longer runs the changeset check', () => {
      expect(
        rules(
          checkPrePush(
            input({
              local: [AUDIT, 'vp run check:push'],
              verifier: `required=(\n  "${AUDIT}"\n  "vp run check:push"\n)\n`,
            }),
          ),
        ),
      ).toEqual(['pre-push/changeset'])
    })

    it('reports a check:local that no longer audits the whole lockfile', () => {
      for (const audit of [
        "pnpm --filter './packages/*' audit --prod --audit-level=high",
        'pnpm audit --audit-level=high',
      ]) {
        const local = LOCAL.map((command) => (command === AUDIT ? audit : command))
        const verifier = VERIFY.replace(AUDIT, audit)
        expect(checkPrePush(input({ local, verifier }))).toEqual([
          {
            rule: 'pre-push/audit',
            file: 'vite.config.ts',
            message:
              'check:local must run "pnpm audit --audit-level=moderate": the whole lockfile, private apps and examples too, stays free of moderate and high advisories',
          },
        ])
      }
    })

    it('reports a verifier whose checks are not the commands of check:local, in their order', () => {
      expect(requiredChecks(VERIFY)).toEqual(LOCAL)
      expect(checkPrePush(input({ local: [...LOCAL].reverse() }))).toEqual([
        {
          rule: 'pre-push/attested',
          file: VERIFIER,
          message: `its "required" must list the commands of check:local in their order, ${JSON.stringify([...LOCAL].reverse())}, found ${JSON.stringify(LOCAL)}: CI would accept a tree some check never ran on, or refuse every tree`,
        },
      ])
      expect(rules(checkPrePush(input({ verifier: 'required=()\n' })))).toEqual([
        'pre-push/attested',
      ])
    })

    it('reports a workflow that does not verify, verifies another commit, or verifies too late', () => {
      expect(
        checkPrePush(
          input({
            ci: 'on:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  a:\n    steps:\n      - run: echo\n',
          }),
        ),
      ).toEqual([
        {
          rule: 'pre-push/gate',
          file: '.github/workflows/ci.yml',
          message: `no job runs ${VERIFIER}: what it runs after was never checked`,
        },
      ])
      expect(
        checkPrePush(input({ release: RELEASE_YML.replace('promotion-check', 'pack') })).map(
          (violation) => violation.message,
        ),
      ).toEqual([
        `job "promotion-check" has no step that runs ${VERIFIER}: what it runs after was never checked`,
      ])
      expect(
        checkPrePush(
          input({ release: RELEASE_YML.replace('github.sha', 'github.event.before') }),
        ).map((violation) => violation.message),
      ).toEqual([
        'job "promotion-check", step 1: env "CHECKED_SHA" must be "${{ github.sha }}", the commit it runs on, found "${{ github.event.before }}"',
      ])
      const late = `jobs:\n  deploy:\n    steps:\n      - run: node scripts/deploy.ts --target "$target"\n${step('${{ github.sha }}')}`
      expect(checkPrePush(input({ deploy: late })).map((violation) => violation.message)).toEqual([
        'job "deploy", step 2: it must run before the step that runs node scripts/deploy.ts, in the same job',
      ])
      expect(rules(checkPrePush({ ...input(), workflows: input().workflows.slice(0, 2) }))).toEqual(
        ['pre-push/gate'],
      )
    })

    it('reports a ci.yml that no longer runs on pull requests or on pushes to main', () => {
      for (const ci of [
        CI_YML.replace('  pull_request:\n', ''),
        CI_YML.replace('branches: [main]', 'branches: [release]'),
      ]) {
        expect(rules(checkPrePush(input({ ci })))).toEqual(['pre-push/ci-triggers'])
      }
    })
  })
})

const HOOK_TEXT =
  "import { headRef, reviewPushed } from './review.ts'\n        review: reviewPushed,\n"
const TASK = 'node scripts/review.ts'
const ruled = (hook: string, reviewTask: unknown) =>
  checkReviewGate({ hook, reviewTask }).map((violation) => violation.rule)

describe('review gate', () => {
  it('the hook reviews what it pushes with scripts/review.ts, and vp run review runs it', () => {
    const task: unknown = rootConfig.run?.tasks?.['review']
    const reviewTask = Object(task).command
    expect(
      describeViolations(checkReviewGate({ hook: readText(HOOK_SCRIPT), reviewTask })),
    ).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('reports a hook that gives the review no commit, and a task that runs something else', () => {
      expect(ruled(HOOK_TEXT, TASK)).toEqual([])
      expect(
        ruled(HOOK_TEXT.replace('review: reviewPushed,', 'review: () => true,'), TASK),
      ).toEqual(['review-gate/hook'])
      expect(ruled(HOOK_TEXT.replace("'./review.ts'", "'./other.ts'"), TASK)).toEqual([
        'review-gate/hook',
      ])
      expect(ruled(HOOK_TEXT, 'node scripts/other.ts')).toEqual(['review-gate/task'])
      expect(checkReviewGate({ hook: '', reviewTask: undefined })).toEqual([
        {
          rule: 'review-gate/hook',
          file: 'scripts/pre-push.ts',
          message:
            'the hook must import reviewPushed from ./review.ts and give it as the review of its context: a push would be signed and sent with no adversarial review',
        },
        {
          rule: 'review-gate/task',
          file: 'vite.config.ts',
          message: 'the task review must run "node scripts/review.ts", found undefined',
        },
      ])
    })
  })
})
