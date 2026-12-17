import type { D1Like } from '../db/d1.ts'

export interface Statement {
  readonly query: string
  readonly params: readonly unknown[]
}

export interface Executed {
  readonly columns: readonly string[]
  readonly rows: readonly SqlStorageValue[][]
  readonly changes: number
  readonly lastRowId: number
}

export type Execute = (statements: readonly Statement[]) => Promise<readonly Executed[]>

function executeOne(sql: SqlStorage, statement: Statement): Executed {
  const cursor = sql.exec(statement.query, ...statement.params)
  const rows = [...cursor.raw()]
  const after = sql
    .exec<{ changes: number; id: number }>('SELECT changes() AS changes, last_insert_rowid() AS id')
    .one()
  return { columns: cursor.columnNames, rows, changes: after.changes, lastRowId: after.id }
}

export function runIn(
  storage: DurableObjectStorage,
  statements: readonly Statement[],
): readonly Executed[] {
  return statements.map((statement) => executeOne(storage.sql, statement))
}

export function executeIn(
  storage: DurableObjectStorage,
  statements: readonly Statement[],
): readonly Executed[] {
  return storage.transactionSync(() => runIn(storage, statements))
}

function objectsOf(executed: Executed): Record<string, unknown>[] {
  return executed.rows.map((row) =>
    Object.fromEntries(executed.columns.map((column, index) => [column, row[index] ?? null])),
  )
}

function resultOf<T>(executed: Executed): D1Result<T> {
  return {
    success: true,
    results: objectsOf(executed) as T[],
    meta: {
      duration: 0,
      size_after: 0,
      rows_read: executed.rows.length,
      rows_written: executed.changes,
      last_row_id: executed.lastRowId,
      changed_db: executed.changes > 0,
      changes: executed.changes,
    },
  }
}

class SqlStatement implements Statement {
  readonly #execute: Execute
  readonly query: string
  readonly params: readonly unknown[]

  constructor(execute: Execute, query: string, params: readonly unknown[]) {
    this.#execute = execute
    this.query = query
    this.params = params
  }

  async #once(): Promise<Executed> {
    const [executed] = await this.#execute([this])
    if (executed === undefined) throw new Error(`The statement ran to nothing: ${this.query}`)
    return executed
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlStatement(this.#execute, this.query, values)
  }

  first<T = unknown>(colName: string): Promise<T | null>
  first<T = Record<string, unknown>>(): Promise<T | null>
  async first<T>(colName?: string): Promise<T | null> {
    const [row] = objectsOf(await this.#once())
    if (row === undefined) return null
    return (colName === undefined ? row : row[colName]) as T
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return resultOf<T>(await this.#once())
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return resultOf<T>(await this.#once())
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>
  async raw<T>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    const executed = await this.#once()
    const rows = executed.rows as T[]
    return options?.columnNames === true ? [[...executed.columns], ...rows] : rows
  }
}

export function d1Over(execute: Execute): D1Like {
  return {
    prepare: (query) => new SqlStatement(execute, query, []),
    batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
      const plain = statements.map((statement) => {
        if (!(statement instanceof SqlStatement)) {
          throw new Error('A batch of the site runs only the statements of the site')
        }
        return { query: statement.query, params: statement.params }
      })
      return (await execute(plain)).map((executed) => resultOf<T>(executed))
    },
  }
}

export function sqlStorageD1(storage: DurableObjectStorage): D1Like {
  return d1Over(async (statements) => executeIn(storage, statements))
}
