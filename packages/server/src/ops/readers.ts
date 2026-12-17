import type { ResolvedCollection, ResolvedSite } from '@hollware/core'
import type { OperationContext } from './types.ts'

const trimmed = new WeakMap<ResolvedSite, ResolvedSite>()

const whole = new WeakMap<ResolvedSite, ResolvedSite>()

const told = ({ edition }: ResolvedCollection): boolean =>
  edition === null || (edition.visibility !== 'private' && edition.state !== 'preparing')

function siteForReaders(site: ResolvedSite): ResolvedSite {
  if (site.families.size === 0) return site
  const known = trimmed.get(site)
  if (known !== undefined) return known
  const collections = new Map([...site.collections].filter(([, collection]) => told(collection)))
  const families = new Map(
    [...site.families].filter(([, { versions }]) => versions.some((one) => collections.has(one))),
  )
  const layouts = Object.fromEntries(
    Object.entries(site.layouts).filter(([name]) => collections.has(name) || families.has(name)),
  )
  const made = { ...site, collections, families, layouts }
  trimmed.set(site, made)
  whole.set(made, site)
  return made
}

export const isForReaders = (site: ResolvedSite): boolean => whole.has(site)

export const wholeSite = (site: ResolvedSite): ResolvedSite => whole.get(site) ?? site

export function asReader(context: OperationContext): OperationContext {
  return {
    ...context,
    reader: true,
    site: context.view === 'published' ? siteForReaders(context.site) : context.site,
  }
}
