import * as z from 'zod'
import { CONFIG_FILE, requireProjectConfig } from './cloudflare-config.ts'
import { CliError, UsageError } from './errors.ts'
import type { Io } from './io.ts'
import { parseDatabase } from './sql.ts'
import { failureReason, type RunWrangler, type WranglerResult } from './wrangler.ts'

export type Target = 'local' | 'remote'

export function chooseTarget(flags: {
  local?: boolean | undefined
  remote?: boolean | undefined
}): Target {
  if (flags.local === true && flags.remote === true) {
    throw new UsageError('--local and --remote cannot be used together: choose one.')
  }
  return flags.remote === true ? 'remote' : 'local'
}

export function describeDatabase(target: Target, database: string): string {
  return `the ${target} database "${database}"`
}

export const DEFAULT_BINDING = 'DB'

export const migrateCommand = (target: Target, database: string): string =>
  `hollware migrate --${target}${database === DEFAULT_BINDING ? '' : ` --database ${database}`}`

export async function resolveDatabase(
  io: Pick<Io, 'cwd' | 'mode'>,
  database: string | undefined,
): Promise<string> {
  if (database !== undefined) return parseDatabase(database)
  const project = await requireProjectConfig(io.cwd, io.mode)
  const bindings = d1BindingsOf(project.wrangler)
  if (bindings.includes(DEFAULT_BINDING)) return DEFAULT_BINDING
  throw new CliError(
    bindings.length === 0
      ? `${CONFIG_FILE} has no D1 database. Add the binding ${DEFAULT_BINDING}: bindings.d1({ name: '<name>' }) to the env of its worker (the starter has it), or name the database with --database <name>.`
      : `${CONFIG_FILE} has no D1 binding named "${DEFAULT_BINDING}" (it has ${bindings.join(', ')}). Rename the binding, or choose one with --database <name or binding>.`,
  )
}

function d1BindingsOf(config: Record<string, unknown>): string[] {
  const databases = config['d1_databases']
  if (!Array.isArray(databases)) return []
  const items: readonly unknown[] = databases
  return items.flatMap((entry) => {
    const binding: unknown =
      typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'binding') : undefined
    return typeof binding === 'string' ? [binding] : []
  })
}

export type Row = Record<string, unknown>

const Answer = z.array(
  z.object({
    results: z.array(z.record(z.string(), z.unknown())),
    success: z.boolean(),
  }),
)

export async function query(
  wrangler: RunWrangler,
  database: string,
  target: Target,
  sql: string,
): Promise<Row[][]> {
  const result = await wrangler([
    'd1',
    'execute',
    database,
    `--${target}`,
    '--json',
    '--command',
    sql,
  ])
  return readAnswer(result, database, target)
}

export async function runFile(
  wrangler: RunWrangler,
  database: string,
  target: Target,
  file: string,
): Promise<void> {
  const result = await wrangler([
    'd1',
    'execute',
    database,
    `--${target}`,
    '--json',
    '--file',
    file,
  ])
  readAnswer(result, database, target)
}

function readAnswer(result: WranglerResult, database: string, target: Target): Row[][] {
  if (result.code !== 0) {
    const reason = failureReason(result)
    if (reason.includes('no such table')) {
      throw new CliError(
        `the database has no Hollware tables yet. Run "${migrateCommand(target, database)}" first.`,
      )
    }
    throw new CliError(`wrangler could not run the SQL: ${reason}`)
  }
  const json = jsonOf(result.stdout)
  if (json === undefined) {
    throw new CliError(`wrangler did not answer with JSON: ${failureReason(result)}`)
  }
  const answer = Answer.safeParse(json)
  if (!answer.success) {
    throw new CliError('wrangler answered with JSON that has an unexpected shape.')
  }
  if (answer.data.some((statement) => !statement.success)) {
    throw new CliError('wrangler reported that a statement did not succeed.')
  }
  return answer.data.map((statement) => statement.results)
}

function jsonOf(stdout: string): unknown {
  const attempts = [
    stdout,
    ...stdout
      .split('\n')
      .flatMap((line, index, lines) =>
        line.trimStart().startsWith('[') ? [lines.slice(index).join('\n')] : [],
      ),
  ]
  for (const text of attempts) {
    try {
      return JSON.parse(text)
    } catch {}
  }
  return undefined
}
