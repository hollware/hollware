import type { Members } from '../ports.ts'

export function membersOf(db: D1Database): Members {
  return {
    async isPerson(site, userId) {
      const found = await db
        .prepare(
          `SELECT 1 AS found FROM members AS m JOIN users AS u ON u.id = m.user_id
            WHERE m.site_id = ?1 AND m.user_id = ?2 AND u.kind = 'person'`,
        )
        .bind(site, userId)
        .first<number>('found')
      return found === 1
    },
  }
}
