import { describeBuiltInContracts, describeResolvedSite } from '@hollware/core'
import { requireCollection } from './collections.ts'
import type { OperationHandler } from './types.ts'

const builtInContracts = describeBuiltInContracts()

export const describeSite: OperationHandler<'describe_site'> = async (input, context) => {
  const site = describeResolvedSite(context.site, { builtInContracts })
  if (input.collection === undefined) return { outcome: 'ok', site }
  requireCollection(context.site, input.collection)
  return {
    outcome: 'ok',
    site: {
      ...site,
      collections: site.collections.filter((one) => one.name === input.collection),
    },
  }
}
