import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { CliError } from './errors.ts'

export const CONFIG_FILE = 'cloudflare.config.ts'

export const TOOLING_FILE = 'wrangler.config.ts'

export const STATE_DIRECTORY = join('.cloudflare', 'state')

export const DERIVED_DIRECTORY = join('.wrangler', 'hollware')

const LEGACY_FILES = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml']

export type Json = Record<string, unknown>

export interface ProjectConfig {
  readonly file: string
  readonly mode: string | undefined
  readonly wrangler: Json
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim()
}

async function toolingOf(cwd: string, mode: string | undefined): Promise<Json> {
  const file = join(cwd, TOOLING_FILE)
  if (!existsSync(file)) return {}
  const { loadConfig } = await import('@cloudflare/config')
  let raw: unknown
  try {
    raw = (await loadConfig(file)).config
    if (typeof raw === 'function')
      raw = await Reflect.apply(raw, undefined, [{ isPreview: false, mode }])
    raw = await raw
  } catch (error) {
    throw new CliError(`${TOOLING_FILE} could not be loaded: ${reasonOf(error)}`)
  }
  if (!isRecord(raw)) throw new CliError(`${TOOLING_FILE} exports no object.`)
  return typeof raw['sendMetrics'] === 'boolean' ? { send_metrics: raw['sendMetrics'] } : {}
}

export async function readProjectConfig(
  cwd: string,
  mode: string | undefined,
): Promise<ProjectConfig | undefined> {
  const file = join(cwd, CONFIG_FILE)
  if (!existsSync(file)) return undefined
  const { convertToWranglerConfig, loadAndParseConfig } = await import('@cloudflare/config')
  let wrangler: Json
  try {
    const { config } = await loadAndParseConfig(file, { isPreview: false, mode })
    if (config.worker === undefined) throw new Error('it defines no worker')
    wrangler = { ...convertToWranglerConfig(config) }
  } catch (error) {
    throw new CliError(`${CONFIG_FILE} could not be loaded: ${reasonOf(error)}`)
  }
  return { file, mode, wrangler: { ...wrangler, ...(await toolingOf(cwd, mode)) } }
}

export async function requireProjectConfig(
  cwd: string,
  mode: string | undefined,
): Promise<ProjectConfig> {
  const project = await readProjectConfig(cwd, mode)
  if (project !== undefined) return project
  const legacy = LEGACY_FILES.find((name) => existsSync(join(cwd, name)))
  throw new CliError(
    legacy === undefined
      ? `there is no ${CONFIG_FILE} in ${cwd}. Run hollware from the directory of the project.`
      : `${cwd} has ${legacy} but no ${CONFIG_FILE}: Hollware 3 reads cloudflare.config.ts, as @cloudflare/vite-plugin 2 does. Run "hollware convert-config" to convert it.`,
  )
}

export function installedPackage(cwd: string, name: string): string | undefined {
  let directory = cwd
  for (;;) {
    const candidate = join(directory, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

export function hollwareMigrations(cwd: string): string | undefined {
  const server = installedPackage(cwd, '@hollware/server')
  const directory = server === undefined ? undefined : join(server, 'migrations')
  return directory !== undefined && existsSync(directory) ? directory : undefined
}

export function localIdentifier(binding: string, worker: unknown): string {
  return `${binding}-${typeof worker === 'string' && worker !== '' ? worker : 'worker'}`
}

export function derivedWranglerConfig(cwd: string, project: ProjectConfig, local: boolean): Json {
  const config: Json = { ...project.wrangler }
  const main = config['main']
  if (typeof main === 'string' && !isAbsolute(main)) config['main'] = resolve(cwd, main)
  const migrations = hollwareMigrations(cwd)
  config['d1_databases'] = records(config['d1_databases']).map((database) => {
    const binding = String(database['binding'])
    const id = database['database_id']
    return {
      ...database,
      ...(migrations === undefined ? {} : { migrations_dir: migrations }),
      ...(local
        ? {
            preview_database_id:
              typeof id === 'string' && id !== '' ? id : localIdentifier(binding, config['name']),
          }
        : {}),
    }
  })
  return config
}

export function writeDerivedConfig(cwd: string, project: ProjectConfig, local: boolean): string {
  const file = join(cwd, DERIVED_DIRECTORY, local ? 'wrangler.local.json' : 'wrangler.json')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(derivedWranglerConfig(cwd, project, local), null, 2)}\n`)
  return file
}
