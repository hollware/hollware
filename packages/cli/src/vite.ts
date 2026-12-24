import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chunkPlanner, type ChunkPlanner, type ModuleTest } from './vite/chunks.ts'
import {
  LAZY_MERGE_BYTES,
  MCP_SDK,
  PREVIEW_MODULES,
  READ_MODULES,
  SHIMS,
  TELEMETRY_API,
  TELEMETRY_SHIM,
  workerBuild,
  type WorkerBuild,
} from './vite/groups.ts'

export type { WorkerBuild } from './vite/groups.ts'

export interface HollwareChunksOptions {
  readonly mergeBytes?: number
  readonly environments?: readonly string[]
}

interface BundlerOptions {
  readonly input?: unknown
  readonly output?: unknown
  readonly [option: string]: unknown
}

interface EnvironmentOptions {
  readonly consumer?: 'client' | 'server'
  readonly build?: {
    readonly rolldownOptions?: BundlerOptions
    readonly rollupOptions?: BundlerOptions
  }
}

interface ResolvedConfig {
  readonly environments: Readonly<Record<string, EnvironmentOptions>>
}

interface BuildContext {
  readonly environment: {
    readonly name: string
    readonly config: { readonly root: string }
  }
}

export interface HollwareChunksPlugin {
  readonly name: 'hollware:chunks'
  readonly apply: 'build'
  readonly configEnvironment: {
    readonly order: 'post'
    handler(name: string, config: EnvironmentOptions): EnvironmentOptions | undefined
  }
  config(): void
  configResolved(config: ResolvedConfig): void
  buildStart(this: BuildContext): void
}

const EARLIER: readonly ModuleTest[] = [
  (id) => READ_MODULES.test(id),
  (id) => id.includes(PREVIEW_MODULES),
]

const HOLLWARE_GROUPS = ['read', 'preview', 'lazy']

const WORKER_ENTRY = 'virtual:cloudflare/worker-entry'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function groupsOf(output: unknown): readonly unknown[] | false | undefined {
  if (!isRecord(output)) return undefined
  const splitting = output.codeSplitting
  if (splitting === false) return false
  return isRecord(splitting) && Array.isArray(splitting.groups) ? splitting.groups : undefined
}

const namesWorkerEntry = (input: unknown): boolean => {
  const ids =
    typeof input === 'string'
      ? [input]
      : Array.isArray(input)
        ? input
        : isRecord(input)
          ? Object.values(input)
          : []
  return ids.some((id) => typeof id === 'string' && id.endsWith(WORKER_ENTRY))
}

function outputOf(name: string, config: EnvironmentOptions): unknown {
  const rolldown = config.build?.rolldownOptions
  const rollup = config.build?.rollupOptions
  if (rolldown == null && rollup != null && Reflect.ownKeys(rollup).length > 0) {
    throw new Error(
      `hollwareChunks() writes its groups to build.rolldownOptions, and the environment ${name} sets its build options only in build.rollupOptions: move its build options to build.rolldownOptions.`,
    )
  }
  return rolldown?.output
}

const consumerOf = (name: string, config: EnvironmentOptions): 'client' | 'server' =>
  config.consumer ?? (name === 'client' ? 'client' : 'server')

const buildsWorker = (name: string, config: EnvironmentOptions): boolean =>
  consumerOf(name, config) === 'server' &&
  [config.build?.rolldownOptions, config.build?.rollupOptions].some((options) =>
    namesWorkerEntry(options?.input),
  )

/**
 * The Vite plugin that groups the chunks of a Hollware Worker. By default it groups the Worker the
 * Cloudflare plugin builds, the server environment whose `build.rolldownOptions.input` or
 * `build.rollupOptions.input`, a string, an array or a record, names
 * `virtual:cloudflare/worker-entry` under any prefix once every plugin has configured it, and
 * nothing else. It refuses a build in which it finds no such Worker, or several, or one only once
 * its configuration is resolved: those must name the Hollware Worker's environment in
 * `environments`, which lists every environment to group instead, each one Vite builds for a
 * server. In each, it appends three groups to `build.rolldownOptions.output.codeSplitting.groups`,
 * after those the project names, such as its startup group: `read` takes the modules the published
 * reads over RPC load, `preview` those the preview reads load, and `lazy` merges each remaining
 * lazy chunk under `mergeBytes` (96 KiB by default) into the one loaded by the most of the same
 * entries, only where no two chunks would import each other, so no chunk of the Worker is evaluated
 * before a chunk it reads. A chunk under `mergeBytes` that shares no entry with any other still
 * merges, into the first chunk it can join, so an entry may load modules it does not run: leaving
 * those apart builds the playground's Worker in 16 lazy chunks instead of 11, 1.50 KiB more
 * gzipped. Each build and each rebuild of `vite build --watch` starts with no plan; the first
 * module rolldown names plans the whole graph it reaches, and the rest of that build is answered
 * from the plan. A chunk is named `lazy-<place>-<hash>`, by its place in the plan and a hash of the
 * modules of its graph, each keyed by what follows its last `node_modules/`, or else by its path
 * from the Vite root, `../` included, so one commit builds the same files from any checkout and
 * through any symbolic link: Vite resolves the root to its real path, as it does the modules,
 * unless `resolve.preserveSymlinks` keeps the link in both. The Vite root must be the project's
 * directory, as `root: import.meta.dirname` in its `vite.config.ts` makes it from any working
 * directory. It reads and writes an environment's output only in `build.rolldownOptions`, where
 * Vite reads it, ignoring `build.rollupOptions` beside it as Vite does, and refuses an environment
 * that sets any build option in `build.rollupOptions` without `build.rolldownOptions`, unless both
 * are the same object, as Vite makes them. It leaves an environment whose code splitting is
 * off as it is, and refuses one with several outputs or that already has a group named `read`,
 * `preview` or `lazy`. Each resolution of the configuration looks for the Worker afresh, so one
 * instance serves several builders.
 */
export function hollwareChunks(options: HollwareChunksOptions = {}): HollwareChunksPlugin {
  const planners = new Map<string, ChunkPlanner>()
  const plannerOf = (name: string): ChunkPlanner => {
    const known = planners.get(name)
    if (known !== undefined) return known
    const planner = chunkPlanner({
      mergeBytes: options.mergeBytes ?? LAZY_MERGE_BYTES,
      earlier: EARLIER,
    })
    planners.set(name, planner)
    return planner
  }
  const chosen = new Set(options.environments ?? [])
  const detected = new Set<string>()
  return {
    name: 'hollware:chunks',
    apply: 'build',
    configEnvironment: {
      order: 'post',
      handler(name, config) {
        if (options.environments === undefined && buildsWorker(name, config)) detected.add(name)
        if (!chosen.has(name) && !detected.has(name)) return
        if (consumerOf(name, config) !== 'server') return
        const output = outputOf(name, config)
        if (Array.isArray(output)) {
          throw new Error(
            `hollwareChunks() groups the chunks of a single output, and the environment ${name} has ${output.length} in build.rolldownOptions.output: give it one output object.`,
          )
        }
        const groups = groupsOf(output)
        if (groups === false) return
        for (const group of groups ?? []) {
          if (isRecord(group) && HOLLWARE_GROUPS.includes(String(group.name))) {
            throw new Error(
              `hollwareChunks() adds the group ${String(group.name)} of the environment ${name} itself: remove it from build.rolldownOptions.output.codeSplitting.groups.`,
            )
          }
        }
        return {
          build: {
            rolldownOptions: {
              output: {
                codeSplitting: {
                  groups: [
                    { name: 'read', test: READ_MODULES },
                    { name: 'preview', test: PREVIEW_MODULES },
                    plannerOf(name).group,
                  ],
                },
              },
            },
          },
        }
      },
    },
    config() {
      detected.clear()
    },
    configResolved(config) {
      const names = Object.keys(config.environments)
      if (options.environments !== undefined) {
        const missing = options.environments.filter((name) => !names.includes(name))
        if (missing.length > 0) {
          throw new Error(
            `hollwareChunks() was given the environments ${missing.join(', ')}, which this build does not have: name environments of ${names.join(', ')}.`,
          )
        }
        return
      }
      const workers = names.filter((name) => {
        const environment = config.environments[name]
        return environment !== undefined && buildsWorker(name, environment)
      })
      if (workers.length > 1) {
        throw new Error(
          `hollwareChunks() groups one Worker by default, and this build has ${workers.join(', ')}: name the Hollware Worker's environment with hollwareChunks({ environments: ['<name>'] }).`,
        )
      }
      if (workers.length === 0) {
        throw new Error(
          `hollwareChunks() groups the Worker of the Cloudflare plugin by default, and finds none among the environments ${names.join(', ')}: add cloudflare() of @cloudflare/vite-plugin to plugins, or name the Hollware Worker's environment with hollwareChunks({ environments: ['<name>'] }).`,
        )
      }
      const ungrouped = workers.filter((name) => !detected.has(name))
      if (ungrouped.length > 0) {
        throw new Error(
          `hollwareChunks() found the Worker entry of the environment ${ungrouped.join(', ')} only once its configuration was resolved, too late to group its chunks: name it with hollwareChunks({ environments: ['<name>'] }).`,
        )
      }
    },
    buildStart() {
      planners.get(this.environment.name)?.start(this.environment.config.root)
    },
  }
}

export interface HollwareBuildPlugin {
  readonly name: 'hollware'
  config(config: { readonly root?: string | undefined }): {
    readonly resolve: { readonly alias: Record<keyof typeof SHIMS, string> }
  }
  configEnvironment(): WorkerBuild
}

export interface HollwareTelemetryPlugin {
  readonly name: 'hollware:telemetry'
  readonly enforce: 'pre'
  configResolved(config: { readonly root: string }): void
  resolveId(id: string, importer?: string): string | undefined
}

export type HollwarePlugin = [HollwareBuildPlugin, HollwareChunksPlugin, HollwareTelemetryPlugin]

/**
 * The Vite plugin that builds a Hollware Worker as Hollware measures it, for the project's
 * `vite.config.ts`, after `cloudflare()`: the MCP SDK's JSON Schema validator and OpenTelemetry
 * API, for the SDK alone, and the tables of HTML character references and Unicode categories Markdown reads, answered by `@hollware/server`,
 * minified, one startup chunk named by its hash, and the chunks
 * of `hollwareChunks()` after it. The project keeps `root: import.meta.dirname`, from which
 * `hollwareChunks()` names the lazy chunks, and gives the config no `build` and no `resolve` of its
 * own.
 */
export function hollware(): HollwarePlugin {
  return [
    {
      name: 'hollware',
      config(config) {
        const fromProject = createRequire(join(resolve(config.root ?? '.'), 'package.json'))
        return {
          resolve: {
            alias: {
              '@modelcontextprotocol/server/_shims': fromProject.resolve(
                SHIMS['@modelcontextprotocol/server/_shims'],
              ),
              'character-entities': fromProject.resolve(SHIMS['character-entities']),
              'uc.micro': fromProject.resolve(SHIMS['uc.micro']),
            },
          },
        }
      },
      configEnvironment: workerBuild,
    },
    hollwareChunks(),
    telemetryOfSdk(),
  ]
}

function telemetryOfSdk(): HollwareTelemetryPlugin {
  let shim: string | undefined
  return {
    name: 'hollware:telemetry',
    enforce: 'pre',
    configResolved(config) {
      shim = createRequire(join(config.root, 'package.json')).resolve(TELEMETRY_SHIM)
    },
    resolveId(id, importer) {
      return id === TELEMETRY_API && MCP_SDK.test((importer ?? '').replaceAll('\\', '/'))
        ? shim
        : undefined
    },
  }
}
