import type { Operation } from '@hollware/core'
import { withReceipt } from './receipts.ts'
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
  if (spec.effect === 'read' || context.receipts !== true) return handler(input, context)
  return withReceipt(spec, Object(input), context, (operating) => handler(input, operating))
}
