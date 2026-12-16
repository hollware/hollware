import type { Operation } from '@hollware/core'
import { withReceipt } from './receipts.ts'
import { asReviewed } from './review-target.ts'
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
  const call = (given: unknown) =>
    spec.effect === 'read' || context.receipts !== true
      ? handler(given, context)
      : withReceipt(spec, Object(given), context, (operating) => handler(given, operating))
  return asReviewed(context, async () => {
    if (
      context.site.families.size === 0 &&
      Reflect.get(Object(input), 'contentVersion') === undefined
    )
      return call(input)
    const versions = await import('./versions.ts')
    return versions.toPublic(context.site, await call(versions.toInternal(context, spec, input)))
  })
}
