import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { query, type Row } from '../../../../packages/cli/src/d1.ts'
import { STATE_DIRECTORY } from '../../../../packages/cli/src/cloudflare-config.ts'
import { createProjectWranglerRunner, findWrangler } from '../../../../packages/cli/src/wrangler.ts'
import { wranglerConfigOfBuild } from '../../../../scripts/build-output.ts'
import {
  freePort,
  runProcess,
  startProcess,
  waitForWorker,
  type ManagedProcess,
} from '../../../conformance/processes.ts'
import { cliCommand, readToken } from '../../../conformance/seed.ts'

const REPOSITORY = join(import.meta.dirname, '..', '..', '..', '..')
const PLAYGROUND = join(REPOSITORY, 'apps', 'playground')

export const SITE_KEY = 'playground'

const START_TIMEOUT_MS = 120_000

export interface CommandResult {
  readonly code: number | null
  readonly output: string
}

export interface Project {
  readonly directory: string
  readonly scratch: string
  hollware(...args: string[]): Promise<CommandResult>
  query(sql: string): Promise<Row[][]>
  siteQuery(sql: string): Row[][]
  writeSecret(name: string, content: string): string
  start(options?: {
    readonly hostname?: 'localhost'
    readonly port?: number
    readonly vars?: Readonly<Record<string, string>>
  }): Promise<string>
  close(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function siteStoreOf(directory: string): string {
  const objects = join(directory, STATE_DIRECTORY, 'v3', 'do')
  const files = readdirSync(objects, { recursive: true, encoding: 'utf8' }).filter(
    (path) => path.includes('SiteStore') && /[0-9a-f]{64}\.sqlite$/.test(path),
  )
  const [file] = files
  if (file === undefined || files.length !== 1) {
    throw new Error(`${objects} holds ${files.length} SiteStores, not one`)
  }
  return join(objects, file)
}

function writeBuiltConfig(directory: string, rateLimited: boolean): void {
  const config = wranglerConfigOfBuild(PLAYGROUND)
  const databases = config['d1_databases']
  const [database] = Array.isArray(databases) ? databases : []
  if (!isRecord(database) || typeof database['migrations_dir'] !== 'string') {
    throw new Error('the built playground has no D1 database with the migrations of the server')
  }
  if (!rateLimited) delete config['ratelimits']
  writeFileSync(join(directory, 'wrangler.json'), JSON.stringify(config))
}

export function createProject(options: { readonly rateLimited?: boolean } = {}): Project {
  const scratch = mkdtempSync(join(tmpdir(), 'hollware-acceptance-'))
  const directory = join(scratch, 'project')
  mkdirSync(directory)
  symlinkSync(join(PLAYGROUND, 'node_modules'), join(directory, 'node_modules'))
  writeBuiltConfig(directory, options.rateLimited ?? true)
  for (const file of ['cloudflare.config.ts', 'wrangler.config.ts', 'hollware.config.ts']) {
    cpSync(join(PLAYGROUND, file), join(directory, file))
  }

  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  const cli = cliCommand(REPOSITORY)
  const wrangler = findWrangler(directory)
  if (wrangler === undefined) throw new Error(`no wrangler is installed above ${directory}`)
  let dev: ManagedProcess | undefined

  return {
    directory,
    scratch,
    hollware: (...args) =>
      runProcess({ command: cli.command, args: [...cli.args, ...args], cwd: directory, env }),
    query: (sql) =>
      query(
        createProjectWranglerRunner(directory, () => undefined, env),
        'DB',
        'local',
        sql,
      ),
    siteQuery: (sql) => {
      const database = new DatabaseSync(siteStoreOf(directory), { readOnly: true })
      try {
        return sql
          .split(';')
          .map((statement) => statement.trim())
          .filter((statement) => statement !== '')
          .map((statement) =>
            database
              .prepare(statement)
              .all()
              .map((row) => ({ ...row })),
          )
      } finally {
        database.close()
      }
    },
    writeSecret: (name, content) => {
      const path = join(scratch, name)
      writeFileSync(path, content, { mode: 0o600 })
      chmodSync(path, 0o600)
      return path
    },
    start: async (options = {}) => {
      const port = options.port ?? (await freePort())
      const inspectorPort = await freePort()
      const url = `http://${options.hostname ?? '127.0.0.1'}:${port}`
      dev = startProcess({
        command: wrangler,
        args: [
          'dev',
          '--config',
          join(directory, 'wrangler.json'),
          '--local',
          '--persist-to',
          join(directory, STATE_DIRECTORY),
          '--ip',
          '127.0.0.1',
          '--port',
          String(port),
          '--inspector-port',
          String(inspectorPort),
          '--show-interactive-dev-session=false',
          '--var',
          `HOLLWARE_PUBLIC_URL:${url}`,
          ...Object.entries(options.vars ?? {}).flatMap(([name, value]) => [
            '--var',
            `${name}:${value}`,
          ]),
        ],
        cwd: directory,
        env,
        logFile: join(scratch, 'wrangler-dev.log'),
      })
      await waitForWorker({
        port,
        host: `${options.hostname ?? '127.0.0.1'}:${port}`,
        process: dev,
        timeoutMs: START_TIMEOUT_MS,
      })
      return url
    },
    close: async () => {
      await dev?.stop()
      rmSync(scratch, { recursive: true, force: true })
    },
  }
}

export async function setUpProject(project: Project): Promise<string> {
  const migrated = await project.hollware('migrate', '--local')
  if (migrated.code !== 0) throw new Error(`hollware migrate failed:\n${migrated.output}`)
  const initialized = await project.hollware(
    'init',
    '--local',
    '--site',
    SITE_KEY,
    '--owner-email',
    'olga@example.com',
  )
  if (initialized.code !== 0) throw new Error(`hollware init failed with ${initialized.code}`)
  return readToken(initialized.output)
}
