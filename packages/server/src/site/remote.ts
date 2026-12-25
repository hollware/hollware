import { HollwareError } from '@hollware/core'

import { createSiteStore, type SiteContent } from '../db/store.ts'
import type { Clock, OperationStamp } from '../ports.ts'
import { Transient } from '../ports.ts'
import { atSite, type SiteBindings } from './near.ts'
import type { Answer } from './object.ts'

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

function valueOf(answer: Answer): unknown {
  if (!answer.ok) {
    const { code, message, fix, transient } = answer.refused
    throw new (transient === true ? Transient : HollwareError)(code, message, fix)
  }
  return answer.value
}

export function remoteSiteStore(
  bindings: SiteBindings,
  clock: Clock = { now: () => new Date() },
  operation?: OperationStamp,
): SiteContent {
  const call =
    (method: string) =>
    async (site: string, ...rest: unknown[]) =>
      valueOf(
        await atSite(bindings, site, (store) =>
          store.call(method, [site, ...rest], clock.now().toISOString(), operation),
        ),
      )
  const lookup = (site: string, changeset?: string | null) => ({
    lookupMany: (...rest: unknown[]) => call('lookup.lookupMany')(site, changeset ?? null, ...rest),
    translations: (...rest: unknown[]) =>
      call('lookup.translations')(site, changeset ?? null, ...rest),
  })
  return Object.fromEntries([
    ...METHODS.map((method) => [method, call(method)]),
    ['lookup', lookup],
  ]) as unknown as SiteContent
}
