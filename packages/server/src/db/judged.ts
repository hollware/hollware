import { and, eq, isNotNull, ne, or, sql } from 'drizzle-orm'
import type { Db } from './d1.ts'
import { GUARD_FAILED, isGuardFailure } from './errors.ts'
import { sites } from './site-schema.ts'

export function judgedGuard(db: Db, site: string, version: number | undefined) {
  const moved = version === undefined ? undefined : ne(sites.version, version)
  return db
    .select({ failed: sql`json(${GUARD_FAILED})` })
    .from(sites)
    .where(and(eq(sites.id, site), or(moved, isNotNull(sites.deletedAt))))
}

export async function nullOnceMoved<T>(written: Promise<T>): Promise<T | null> {
  try {
    return await written
  } catch (error) {
    if (isGuardFailure(error)) return null
    throw error
  }
}
