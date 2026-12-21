import { INDEXNOW_KEY, type ResolvedSite } from '@hollware/core'

const compiledAt = new WeakMap<ResolvedSite, number>()

export function compiledAtVersion(site: ResolvedSite, version: number): void {
  compiledAt.set(site, version)
}

export function definitionVersionOf(site: ResolvedSite): number | undefined {
  return compiledAt.get(site)
}

const createdAt = new WeakMap<ResolvedSite, string>()

export function compiledFromCreation(site: ResolvedSite, created: string): void {
  createdAt.set(site, created)
}

export function creationOf(site: ResolvedSite): string | undefined {
  return createdAt.get(site)
}

export function withoutStaleIndexNow(
  site: string,
  definition: unknown,
  log: (entry: object) => void,
): unknown {
  if (typeof definition !== 'object' || definition === null) return definition
  const events: unknown = Reflect.get(definition, 'events')
  if (typeof events !== 'object' || events === null) return definition
  const indexNow: unknown = Reflect.get(events, 'indexNow')
  if (typeof indexNow !== 'object' || indexNow === null) return definition
  const key: unknown = Reflect.get(indexNow, 'key')
  if (typeof key === 'string' && INDEXNOW_KEY.test(key)) return definition
  log({ kind: 'indexnow_off', site, reason: 'the definition names a secret, not the key itself' })
  return { ...definition, events: { ...events, indexNow: null } }
}
