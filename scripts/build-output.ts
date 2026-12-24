import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { convertToWranglerConfig, type ParsedCloudflareConfig } from '@cloudflare/config'

export const BUILD_OUTPUT = join('.cloudflare', 'output', 'v1', 'workers', 'default')

export const HARNESS_CONFIG = join('.wrangler', 'harness', 'wrangler.json')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isParsedConfig(value: unknown): value is ParsedCloudflareConfig {
  return isRecord(value) && isRecord(value.worker)
}

export function bundleOf(project: string): string {
  return join(project, BUILD_OUTPUT, 'bundle')
}

export function wranglerConfigOfBuild(project: string): Record<string, unknown> {
  const output = join(project, BUILD_OUTPUT)
  const file = join(output, 'worker.config.json')
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(parsed) || !isRecord(parsed.manifest)) {
    throw new Error(`${file} holds no Worker with a manifest: build the project first`)
  }
  const { manifest, ...worker } = parsed
  const main = manifest.mainModule
  if (typeof main !== 'string') throw new Error(`${file} names no main module`)
  const input: unknown = { worker }
  if (!isParsedConfig(input)) throw new Error(`${file} holds no Worker`)
  const config: Record<string, unknown> = { ...convertToWranglerConfig(input) }
  const bundle = join(output, 'bundle')
  const assets = join(output, 'assets')
  const migrations = join(project, 'node_modules', '@hollware', 'server', 'migrations')
  const databases = Array.isArray(config.d1_databases) ? config.d1_databases : []
  const objects = isRecord(config.durable_objects) ? config.durable_objects : undefined
  const own = (binding: unknown): unknown => {
    if (!isRecord(binding) || binding.script_name !== config.name) return binding
    const { script_name: _self, ...local } = binding
    return local
  }
  return {
    ...config,
    ...(objects !== undefined && Array.isArray(objects.bindings)
      ? { durable_objects: { ...objects, bindings: objects.bindings.map(own) } }
      : {}),
    ...(databases.length === 0
      ? {}
      : {
          d1_databases: databases.map((database: unknown) =>
            isRecord(database) && existsSync(migrations)
              ? { ...database, migrations_dir: migrations }
              : database,
          ),
        }),
    main: join(bundle, main),
    no_bundle: true,
    base_dir: bundle,
    find_additional_modules: true,
    rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'] }],
    ...(existsSync(assets)
      ? { assets: { ...(isRecord(config.assets) ? config.assets : {}), directory: assets } }
      : {}),
    send_metrics: false,
  }
}

export function writeHarnessConfig(project: string): string {
  const file = join(project, HARNESS_CONFIG)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(wranglerConfigOfBuild(project), null, 2)}\n`)
  return file
}
