import { isRecord } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'
import { dependencySpecs, parseManifests, type Manifest } from './workspace.ts'

export interface WorkerProjectsInput {
  configs: readonly string[]
  manifests: readonly TextFile[]
}

export function isWorkerConfig(path: string): boolean {
  return /(?:^|\/)(?:wrangler\.(?:json|jsonc|toml)|cloudflare\.config\.ts)$/.test(path)
}

const isCloudflareConfig = (path: string): boolean => /(?:^|\/)cloudflare\.config\.ts$/.test(path)

export const CLOUDFLARE_CONFIG_READERS = ['@cloudflare/vite-plugin', '@astrojs/cloudflare'] as const

function ownerOf(config: string, manifests: readonly Manifest[]): Manifest | undefined {
  let best: Manifest | undefined
  for (const candidate of manifests) {
    const inside = candidate.dir === '' || config.startsWith(`${candidate.dir}/`)
    if (inside && (best === undefined || candidate.dir.length > best.dir.length)) best = candidate
  }
  return best
}

function scriptsOf(manifest: Manifest): Record<string, string> {
  const found: Record<string, string> = {}
  const scripts: unknown = manifest.json.scripts
  if (!isRecord(scripts)) return found
  for (const [name, script] of Object.entries(scripts)) {
    if (typeof script === 'string' && script.trim() !== '') found[name] = script
  }
  return found
}

function namesPath(script: string, path: string): boolean {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[\\s"'=])(?:\\./)?${escaped}(?=$|[\\s"';&|)])`).test(script)
}

export function checkWorkerProjects(input: WorkerProjectsInput): Violation[] {
  const { manifests, violations } = parseManifests(input.manifests)
  const owned = new Map<string, { manifest: Manifest; configs: string[] }>()
  for (const config of input.configs) {
    const manifest = ownerOf(config, manifests)
    if (manifest === undefined) {
      violations.push({
        rule: 'worker-projects/no-project',
        file: config,
        message:
          'no workspace package contains this Worker config: move it into one, whose build and types:check scripts then cover it',
      })
      continue
    }
    const project = owned.get(manifest.path) ?? { manifest, configs: [] }
    project.configs.push(config)
    owned.set(manifest.path, project)
  }

  for (const { manifest, configs } of owned.values()) {
    const scripts = scriptsOf(manifest)
    const name = typeof manifest.json.name === 'string' ? manifest.json.name : manifest.path
    const owns = `${name} owns the Worker config ${configs.join(', ')}`
    if (scripts.build === undefined) {
      violations.push({
        rule: 'worker-projects/no-build',
        file: manifest.path,
        message: `${owns} but defines no "build" script: vp run -r build never builds this Worker`,
      })
    }
    const relative = (config: string) =>
      manifest.dir === '' ? config : config.slice(manifest.dir.length + 1)
    const cloudflare = configs.filter(isCloudflareConfig)
    const wrangler = configs.filter((config) => !isCloudflareConfig(config))
    const reader = dependencySpecs(manifest).find((spec) =>
      CLOUDFLARE_CONFIG_READERS.some((plugin) => plugin === spec.name),
    )
    if (reader !== undefined && wrangler.length > 0) {
      violations.push({
        rule: 'worker-projects/wrangler-config',
        file: manifest.path,
        message: `${name} builds with ${reader.name}, which reads cloudflare.config.ts and no Wrangler config: convert ${wrangler.join(', ')} with hollware convert-config`,
      })
    }
    if (cloudflare.length > 0) {
      const types = scripts.types
      if (types === undefined || !types.includes('cf workers types')) {
        violations.push({
          rule: 'worker-projects/no-types',
          file: manifest.path,
          message: `${owns} but defines no "types" script that runs cf workers types: vp run -r types never writes the types vp check reads`,
        })
      } else {
        for (const config of cloudflare) {
          if (relative(config).includes('/') && !namesPath(types, relative(config))) {
            violations.push({
              rule: 'worker-projects/types-config',
              file: manifest.path,
              message: `the types script of ${name} does not name ${relative(config)}, a Worker config below the package directory: add -c ${relative(config)} to its cf workers types`,
            })
          }
        }
      }
    }
    if (wrangler.length === 0) continue
    const typesCheck = scripts['types:check']
    if (typesCheck === undefined) {
      violations.push({
        rule: 'worker-projects/no-types-check',
        file: manifest.path,
        message: `${owns} but defines no "types:check" script: vp run -r types:check never checks its generated types`,
      })
      continue
    }
    for (const config of wrangler) {
      if (relative(config).includes('/') && !namesPath(typesCheck, relative(config))) {
        violations.push({
          rule: 'worker-projects/types-check-config',
          file: manifest.path,
          message: `the types:check script of ${name} does not name ${relative(config)}, a Worker config below the package directory: add -c ${relative(config)} to its wrangler types --check, or the generated types of that Worker are never checked`,
        })
      }
    }
  }
  return violations
}
