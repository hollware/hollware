import { within } from '../mcp/timeout.ts'
import type { SiteStore } from './object.ts'

export interface SiteBindings {
  readonly DB: D1Database
  readonly SITES: DurableObjectNamespace<SiteStore>
}

type Near = DurableObjectNamespaceGetDurableObjectOptions

const HINTS: readonly DurableObjectLocationHint[] = ['wnam', 'enam', 'weur', 'eeur', 'apac', 'oc']

const WHERE = 'SELECT 1'

const ASK_TIMEOUT_MS = 2_000

const REST_MS = 30_000

interface Learned {
  readonly near: Near
  readonly until: number
  readonly message?: string
  readonly told?: Set<string>
}

const learned = new WeakMap<D1Database, Learned>()

function inForce(db: D1Database): Learned | undefined {
  const last = learned.get(db)
  return last !== undefined && Date.now() < last.until ? last : undefined
}

export function hintOf(region: string | undefined): Near {
  const locationHint = HINTS.find((hint) => hint === region?.toLowerCase())
  return locationHint === undefined ? {} : { locationHint }
}

async function learn(db: D1Database): Promise<void> {
  const { meta } = await db.prepare(WHERE).run()
  learned.set(db, { near: hintOf(meta.served_by_region), until: Infinity })
}

async function nearOf(db: D1Database, again: boolean): Promise<Learned> {
  const last = inForce(db)
  if (last === undefined || (again && last.told !== undefined)) {
    await within(
      learn(db),
      ASK_TIMEOUT_MS,
      () => new Error(`D1 did not answer in ${ASK_TIMEOUT_MS} ms`),
    ).catch((error: unknown) => {
      if (inForce(db) === undefined)
        learned.set(db, {
          near: {},
          until: Date.now() + REST_MS,
          message: String(error),
          told: learned.get(db)?.told ?? new Set(),
        })
    })
  }
  return learned.get(db) ?? { near: {}, until: 0 }
}

export async function atSite<T>(
  { DB, SITES }: SiteBindings,
  site: string,
  call: (store: DurableObjectStub<SiteStore>) => Promise<T>,
  onlyNear = false,
): Promise<T> {
  const { near, message, told } = await nearOf(DB, onlyNear)
  if (onlyNear && told !== undefined) throw new Error(message)
  if (told?.has(site) === false) {
    told.add(site)
    console.log(JSON.stringify({ kind: 'store_unplaced', site, message }))
  }
  return call(SITES.get(SITES.idFromName(site), near))
}
