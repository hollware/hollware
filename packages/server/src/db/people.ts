import {} from 'drizzle-orm'

import type { HistoryRevision, StoredReview, StoredReviewComment } from '../ports.ts'
import type { Db } from './d1.ts'
import { users } from './schema.ts'
import { oneOf } from './lists.ts'

export interface Person {
  readonly name: string | null
  readonly kind: 'person' | 'agent'
}

export class People {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async of(ids: Iterable<string>): Promise<ReadonlyMap<string, Person>> {
    const wanted = [...ids]
    if (wanted.length === 0) return new Map()
    const rows = await this.#db
      .select({ id: users.id, name: users.name, kind: users.kind })
      .from(users)
      .where(oneOf(users.id, wanted))
    return new Map(
      rows.map((row) => [
        row.id,
        { name: row.name, kind: row.kind === 'agent' ? ('agent' as const) : ('person' as const) },
      ]),
    )
  }

  async nameOf(id: string): Promise<string | null> {
    return (await this.of([id])).get(id)?.name ?? null
  }

  async reviews(rows: readonly StoredReview[]): Promise<StoredReview[]> {
    const people = await this.of(rows.map((row) => row.requestedBy))
    return rows.map((row) => ({
      ...row,
      requestedByName: people.get(row.requestedBy)?.name ?? null,
    }))
  }

  async review(row: StoredReview): Promise<StoredReview> {
    const [named] = await this.reviews([row])
    if (named === undefined) throw new Error(`The review ${row.id} lost its name`)
    return named
  }

  async comments(rows: readonly StoredReviewComment[]): Promise<StoredReviewComment[]> {
    const people = await this.of(rows.map((row) => row.authorId))
    return rows.map((row) => {
      const author = people.get(row.authorId)
      return { ...row, authorName: author?.name ?? null, authorKind: author?.kind ?? 'person' }
    })
  }

  async revisions<Row extends HistoryRevision>(rows: readonly Row[]): Promise<Row[]> {
    const people = await this.of(rows.map((row) => row.actorUserId))
    return rows.map((row) => ({ ...row, authorName: people.get(row.actorUserId)?.name ?? null }))
  }
}
