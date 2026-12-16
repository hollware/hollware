import type { Operation } from '@hollware/core'
import { withReceipt } from './receipts.ts'
import type { Handlers, OperationContext } from './types.ts'

export async function invoke(
  handlers: Handlers,
  spec: Operation,
  input: unknown,
  context: OperationContext,
  project: (output: unknown, context: OperationContext) => Promise<unknown> = async (output) =>
    output,
): Promise<unknown> {
  const handler = handlers[spec.name] as (
    input: unknown,
    context: OperationContext,
  ) => Promise<unknown>
  const run = async (given: unknown, operating: OperationContext) =>
    project(await handler(given, operating), operating)
  const call = (given: unknown) =>
    spec.effect === 'read' || context.receipts !== true
      ? run(given, context)
      : withReceipt(spec, Object(given), context, (operating) => run(given, operating))
  if (
    context.site.families.size === 0 &&
    Reflect.get(Object(input), 'contentVersion') === undefined
  )
    return call(input)
  const versions = await import('./versions.ts')
  return versions.toPublic(context.site, await call(versions.toInternal(context, spec, input)))
}
