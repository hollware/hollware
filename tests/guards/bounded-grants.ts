import type { Violation } from './types.ts'

export type BoundedPolicy = 'deny' | 'confined'

export interface BoundedTool {
  readonly name: string
  readonly bounded: string
  readonly operations: readonly string[]
}

export interface BoundedGrantsInput {
  readonly boundsPath: string
  readonly toolsPath: string
  readonly operations: readonly string[]
  readonly policies: Readonly<Record<string, BoundedPolicy>>
  readonly confined: readonly string[]
  readonly unknown: readonly (readonly [string, BoundedPolicy])[]
  readonly tools: readonly BoundedTool[]
  readonly storePath: string
  readonly storeRules: Readonly<Record<string, 'refused' | 'confined'>>
  readonly storeConfined: readonly string[]
}

export function checkBoundedGrants(input: BoundedGrantsInput): Violation[] {
  const violations: Violation[] = []
  const report = (rule: string, file: string, message: string): void => {
    violations.push({ rule: `bounded-grants/${rule}`, file, message })
  }
  const policyOf = (name: string): BoundedPolicy | undefined =>
    Object.hasOwn(input.policies, name) ? input.policies[name] : undefined
  for (const name of input.operations) {
    if (policyOf(name) === undefined) {
      report(
        'missing',
        input.boundsPath,
        `${name} has no policy for a bounded grant: deny it, or confine its input and output.`,
      )
    }
  }
  for (const [name, policy] of Object.entries(input.policies)) {
    if (!input.operations.includes(name)) {
      report('gone', input.boundsPath, `${name} has a policy, but no operation has that name.`)
    }
    if (policy === 'confined' && !input.confined.includes(name)) {
      report(
        'unpinned',
        input.boundsPath,
        `${name} is confined, but the guard does not pin it: review its check and projection, then pin it.`,
      )
    }
  }
  for (const name of input.confined) {
    if (policyOf(name) !== 'confined') {
      report('pinned', input.boundsPath, `${name} is pinned as confined, but its policy denies it.`)
    }
  }
  for (const [name, policy] of input.unknown) {
    if (policy !== 'deny') {
      report(
        'default',
        input.boundsPath,
        `${name}, which is no operation, is ${policy}: a name with no own policy is denied.`,
      )
    }
  }
  for (const tool of input.tools) {
    if (tool.bounded !== 'operations' && tool.bounded !== 'deny') {
      report(
        'tool',
        input.toolsPath,
        `${tool.name} is ${tool.bounded} for a bounded grant: say operations or deny.`,
      )
    }
    for (const name of tool.operations.filter((one) => policyOf(one) === undefined)) {
      report('tool-operation', input.toolsPath, `${tool.name} runs ${name}, which has no policy.`)
    }
    if (
      tool.bounded === 'operations' &&
      !tool.operations.some((name) => policyOf(name) === 'confined')
    ) {
      report(
        'tool-denied',
        input.toolsPath,
        `${tool.name} runs operations for a bounded grant, but every one it runs denies it: say deny.`,
      )
    }
  }
  for (const [method, rule] of Object.entries(input.storeRules)) {
    if (rule === 'confined' && !input.storeConfined.includes(method)) {
      report(
        'store-unpinned',
        input.storePath,
        `${method} answers a bounded grant, but the guard does not pin it: review what it hides, then pin it.`,
      )
    }
  }
  for (const method of input.storeConfined) {
    if (input.storeRules[method] !== 'confined') {
      report('store-pinned', input.storePath, `${method} is pinned, but the store refuses it.`)
    }
  }
  return violations
}
