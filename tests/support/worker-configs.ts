import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { convertToWranglerConfig, loadAndParseConfig, loadConfig } from '@cloudflare/config'
import type { TextFile } from '../guards/types.ts'
import { readText, REPO_ROOT, repoFiles } from './repo.ts'
import { isRecord } from './values.ts'

export const CLOUDFLARE_CONFIG = /(?:^|\/)cloudflare\.config\.ts$/

export const WRANGLER_JSONC = /(?:^|\/)wrangler\.jsonc$/

export function isWorkerConfig(path: string): boolean {
  return CLOUDFLARE_CONFIG.test(path) || WRANGLER_JSONC.test(path)
}

export function modesOf(source: string): string[] {
  return [
    ...new Set([...source.matchAll(/\bmode\s*===\s*(['"])([\w-]+)\1/g)].map((m) => m[2] ?? '')),
  ]
    .filter((mode) => mode !== '')
    .sort()
}

async function wranglerShape(file: string, mode: string | undefined): Promise<unknown> {
  const { config } = await loadAndParseConfig(file, { isPreview: false, mode })
  return convertToWranglerConfig(config)
}

async function toolingOf(file: string): Promise<Record<string, unknown>> {
  const path = join(dirname(file), 'wrangler.config.ts')
  if (!existsSync(path)) return {}
  let tooling: unknown = (await loadConfig(path)).config
  if (typeof tooling === 'function') {
    tooling = await Reflect.apply(tooling, undefined, [{ isPreview: false, mode: undefined }])
  }
  if (!isRecord(tooling)) return {}
  return {
    ...(tooling.sendMetrics === undefined ? {} : { send_metrics: tooling.sendMetrics }),
    ...(tooling.alias === undefined ? {} : { alias: tooling.alias }),
  }
}

export async function wranglerViewOf(path: string): Promise<string> {
  const file = join(REPO_ROOT, path)
  const top = await wranglerShape(file, undefined)
  const env: Record<string, unknown> = {}
  for (const mode of modesOf(readText(path))) env[mode] = await wranglerShape(file, mode)
  const view = {
    ...(isRecord(top) ? top : {}),
    ...(await toolingOf(file)),
    ...(Object.keys(env).length === 0 ? {} : { env }),
  }
  return `${JSON.stringify(view, null, 2)}\n`
}

export async function readWorkerConfigs(): Promise<TextFile[]> {
  const configs: TextFile[] = []
  for (const path of repoFiles().filter(isWorkerConfig)) {
    configs.push({
      path,
      text: CLOUDFLARE_CONFIG.test(path) ? await wranglerViewOf(path) : readText(path),
    })
  }
  return configs
}
