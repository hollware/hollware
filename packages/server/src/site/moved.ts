import type { D1Like } from '../db/d1.ts'

export const UNMOVED_MESSAGE = 'A site still keeps its content in D1, not in its SiteStore.'

export const UNMOVED_FIX =
  'Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.'

export class UnmovedSiteError extends Error {
  constructor() {
    super(`${UNMOVED_MESSAGE} ${UNMOVED_FIX}`)
    this.name = 'UnmovedSiteError'
  }
}

export async function checkMoved(db: D1Like): Promise<void> {
  const kept = await db
    .prepare("SELECT 1 AS kept FROM sqlite_master WHERE type = 'table' AND name = 'entries'")
    .first<number>('kept')
  if (kept === null) return
  const unmoved = await db
    .prepare("SELECT id FROM sites WHERE store <> 'site' LIMIT 1")
    .first<string>('id')
  if (unmoved !== null) throw new UnmovedSiteError()
}
