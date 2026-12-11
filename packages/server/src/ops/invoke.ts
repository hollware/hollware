import type { Operation } from '@hollware/core'
import { isFenced, movingError } from './errors.ts'
import type { Handlers, OperationContext } from './types.ts'

export async function invoke(
  handlers: Handlers,
  spec: Operation,
  input: unknown,
  context: OperationContext,
): Promise<unknown> {
  const handler = handlers[spec.name] as (
    input: unknown,
    context: OperationContext,
  ) => Promise<unknown>
  try {
    return await handler(input, context)
  } catch (error) {
    throw isFenced(error) ? movingError(error) : error
  }
}
