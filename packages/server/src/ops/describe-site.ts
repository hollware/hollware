import { describeBuiltInContracts, describeResolvedSite } from '@hollware/core'
import { requireCollection } from './collections.ts'
import type { OperationHandler } from './types.ts'

const builtInContracts = describeBuiltInContracts()

export const describeSite: OperationHandler<'describe_site'> = async (input, context) => {
  const described = describeResolvedSite(context.site, { builtInContracts })
  const site =
    context.site.families.size === 0
      ? described
      : (await import('./versions.ts')).describeVersions(context, described, input.collection)
  if (input.collection === undefined) return { outcome: 'ok', site }
  const name = requireCollection(context.site, input.collection).edition?.family ?? input.collection
  return {
    outcome: 'ok',
    site: { ...site, collections: site.collections.filter((one) => one.name === name) },
  }
}
