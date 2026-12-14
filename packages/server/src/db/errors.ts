import { HollwareError } from '@hollware/core'

export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current.message.includes('UNIQUE constraint failed')) return true
    current = current.cause
  }
  return false
}

export const GUARD_FAILED = 'hollware: a guard of the batch failed'

export function isGuardFailure(error: unknown): boolean {
  return error instanceof Error && /malformed JSON/i.test(`${error.message} ${String(error.cause)}`)
}

export const ARCHIVED = 'hollware: archived'

export function archivedRefusal(error: unknown): HollwareError | null {
  if (!(error instanceof Error) || !`${error.message} ${String(error.cause)}`.includes(ARCHIVED)) {
    return null
  }
  return new HollwareError(
    'archived',
    'This version of the collection is archived: its entries are read, never written.',
    'Write to a version that is not archived.',
  )
}
