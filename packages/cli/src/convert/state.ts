import { createHash, createHmac } from 'node:crypto'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'

const D1_OBJECTS = 'miniflare-D1DatabaseObject'

const SQLITE_FILES = ['.sqlite', '.sqlite-wal', '.sqlite-shm']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function localObjectId(uniqueKey: string, name: string): string {
  const key = createHash('sha256').update(uniqueKey).digest()
  const base = createHmac('sha256', key).update(name).digest().subarray(0, 16)
  const mac = createHmac('sha256', key).update(base).digest().subarray(0, 16)
  return Buffer.concat([base, mac]).toString('hex')
}

export interface DatabaseMove {
  readonly binding: string
  readonly from: string
  readonly to: string
}

export function databaseMoves(wrangler: unknown): DatabaseMove[] {
  if (!isRecord(wrangler) || !Array.isArray(wrangler.d1_databases)) return []
  const worker = text(wrangler.name) ?? 'worker'
  return wrangler.d1_databases.flatMap((database: unknown): DatabaseMove[] => {
    if (!isRecord(database)) return []
    const binding = text(database.binding)
    if (binding === undefined) return []
    const id = text(database.database_id)
    const from = text(database.preview_database_id) ?? id ?? binding
    const to = id ?? `${binding}-${worker}`
    return from === to ? [] : [{ binding, from, to }]
  })
}

export function moveLocalState(cwd: string, wrangler: unknown): string[] {
  const old = join(cwd, '.wrangler', 'state', 'v3')
  const state = join(cwd, '.cloudflare', 'state')
  if (!existsSync(old) || existsSync(state)) return []
  const next = join(state, 'v3')
  mkdirSync(dirname(next), { recursive: true })
  renameSync(old, next)
  const lines = [
    'Moved the local state of .wrangler/state to .cloudflare/state, where vp dev keeps it now.',
  ]
  const objects = join(next, 'd1', D1_OBJECTS)
  for (const move of databaseMoves(wrangler)) {
    const from = localObjectId(D1_OBJECTS, move.from)
    const to = localObjectId(D1_OBJECTS, move.to)
    if (!existsSync(join(objects, `${from}.sqlite`)) || existsSync(join(objects, `${to}.sqlite`))) {
      continue
    }
    for (const suffix of SQLITE_FILES) {
      if (existsSync(join(objects, `${from}${suffix}`))) {
        renameSync(join(objects, `${from}${suffix}`), join(objects, `${to}${suffix}`))
      }
    }
    lines.push(
      `The local database ${move.binding} keeps its content: Miniflare names it ${move.to} now, not ${move.from}.`,
    )
  }
  return lines
}
