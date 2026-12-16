import type { ResolvedSite } from '@hollware/core'

const compiledAt = new WeakMap<ResolvedSite, number>()

export function compiledAtVersion(site: ResolvedSite, version: number): void {
  compiledAt.set(site, version)
}

export function definitionVersionOf(site: ResolvedSite): number | undefined {
  return compiledAt.get(site)
}
