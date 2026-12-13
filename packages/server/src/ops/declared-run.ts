import { HollwareError, schemas } from '@hollware/core'
import * as z from 'zod'
import type { RunDeclaration } from '../ports.ts'

export const RUN_META = {
  run: 'com.hollware/run',
  parent: 'com.hollware/parent',
  onBehalfOf: 'com.hollware/onBehalfOf',
} as const

export const RUN_HEADERS = {
  run: 'hollware-run',
  parent: 'hollware-parent-operation',
  onBehalfOf: 'hollware-on-behalf-of',
} as const

const declaration = z.object({
  run: schemas.runId.optional(),
  parent: schemas.operationId.optional(),
  onBehalfOf: z
    .string()
    .regex(/^usr_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
})

export function declaredRun(
  from: string,
  read: (field: keyof typeof RUN_META) => unknown,
): RunDeclaration | undefined {
  const parsed = declaration.safeParse({
    run: read('run'),
    parent: read('parent'),
    onBehalfOf: read('onBehalfOf'),
  })
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    throw new HollwareError(
      'invalid_input',
      `The run declared in ${from} is not valid: ${issues.join('; ')}`,
      'Declare run as up to 128 letters, digits and . _ : -, parent as the id of an operation (opn_…) and onBehalfOf as the id of a person (usr_…), or leave them out.',
    )
  }
  const { run = null, parent = null, onBehalfOf = null } = parsed.data
  return run === null && parent === null && onBehalfOf === null
    ? undefined
    : { run, parent, onBehalfOf }
}
