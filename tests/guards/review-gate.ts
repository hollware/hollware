import type { Violation } from './types.ts'

export const HOOK_SCRIPT = 'scripts/pre-push.ts'
export const REVIEW_SCRIPT = 'scripts/review.ts'

export interface ReviewGateInput {
  readonly hook: string
  readonly reviewTask: unknown
}

export function checkReviewGate(input: ReviewGateInput): Violation[] {
  const violations: Violation[] = []
  const lines = input.hook.split('\n')
  if (
    !lines.some((line) => /^import \{ .*\breviewPushed\b.* \} from '\.\/review\.ts'$/.test(line)) ||
    !lines.some((line) => line.trim() === 'review: reviewPushed,')
  ) {
    violations.push({
      rule: 'review-gate/hook',
      file: HOOK_SCRIPT,
      message:
        'the hook must import reviewPushed from ./review.ts and give it as the review of its context: a push would be signed and sent with no adversarial review',
    })
  }
  if (input.reviewTask !== `node ${REVIEW_SCRIPT}`) {
    violations.push({
      rule: 'review-gate/task',
      file: 'vite.config.ts',
      message: `the task review must run "node ${REVIEW_SCRIPT}", found ${JSON.stringify(input.reviewTask)}`,
    })
  }
  return violations
}
