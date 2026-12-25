import type { SiteStore } from './object.ts'

export interface SiteBindings {
  readonly DB: D1Database
  readonly SITES: DurableObjectNamespace<SiteStore>
}

type Near = DurableObjectNamespaceGetDurableObjectOptions

const HINTS: readonly DurableObjectLocationHint[] = ['wnam', 'enam', 'weur', 'eeur', 'apac', 'oc']

const WHERE = 'SELECT 1'

const known = new WeakMap<D1Database, Near>()

export function hintOf(region: string | undefined): Near {
  const locationHint = HINTS.find((hint) => hint === region?.toLowerCase())
  return locationHint === undefined ? {} : { locationHint }
}

async function nearDatabase(db: D1Database): Promise<Near> {
  const held = known.get(db)
  if (held !== undefined) return held
  const { meta } = await db.prepare(WHERE).run()
  const near = hintOf(meta.served_by_region)
  known.set(db, near)
  return near
}

export async function atSite<T>(
  { DB, SITES }: SiteBindings,
  site: string,
  call: (store: DurableObjectStub<SiteStore>) => Promise<T>,
): Promise<T> {
  const near = await nearDatabase(DB).catch((): Near => ({}))
  return call(SITES.get(SITES.idFromName(site), near))
}
