import { HollwareError } from '@hollware/core'
import type { OperationContext } from './types.ts'

export async function requireOpen(context: OperationContext, id: string): Promise<void> {
  const changeset = await context.store.findChangeset(context.site.key, id)
  if (changeset?.status === 'open') return
  throw notOpen(id)
}

export function notOpen(id: string): HollwareError {
  return new HollwareError(
    'invalid_input',
    `The ChangeSet ${id} is not open in this site.`,
    'Write in an open ChangeSet: list_changesets lists them, and create_changeset opens one.',
  )
}
