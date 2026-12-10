import { createSiteStore, type SiteContent } from '../db/store.ts'
import type { Clock } from '../ports.ts'
import type { SiteStore } from './object.ts'

const METHODS = Object.keys(
  createSiteStore({
    prepare: () => {
      throw new Error('The methods of a site are read, not run')
    },
    batch: () => {
      throw new Error('The methods of a site are read, not run')
    },
  }),
)

export function remoteSiteStore(
  namespace: DurableObjectNamespace<SiteStore>,
  clock: Clock = { now: () => new Date() },
): SiteContent {
  const call =
    (method: string) =>
    (site: string, ...rest: unknown[]) =>
      namespace
        .get(namespace.idFromName(site))
        .call(method, [site, ...rest], clock.now().toISOString())
  return Object.fromEntries(
    METHODS.map((method) => [method, call(method)]),
  ) as unknown as SiteContent
}
