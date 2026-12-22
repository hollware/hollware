import { realpathSync } from 'node:fs'
import { chunkPlanner, type ChunkPlanner, type ModuleTest } from './vite/chunks.ts'
import { LAZY_MERGE_BYTES, PREVIEW_MODULES, READ_MODULES } from './vite/groups.ts'

export interface HollwareChunksOptions {
  readonly mergeBytes?: number
  readonly environments?: readonly string[]
}

interface EnvironmentOptions {
  readonly consumer?: 'client' | 'server'
  readonly build?: {
    readonly rolldownOptions?: {
      readonly input?: unknown
      readonly output?: unknown
    }
  }
}

interface UserConfig {
  readonly environments?: Readonly<Record<string, EnvironmentOptions>>
}

interface ResolvedConfig {
  readonly environments: Readonly<Record<string, unknown>>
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
  readonly config: { readonly order: 'post'; handler(config: UserConfig): void }
  configEnvironment(name: string, config: EnvironmentOptions): EnvironmentOptions | undefined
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

const buildsWorker = (config: EnvironmentOptions | undefined): boolean => {
  const input = config?.build?.rolldownOptions?.input
  return isRecord(input) && Object.values(input).includes(WORKER_ENTRY)
}

/**
 * The Vite plugin that groups the chunks of a Hollware Worker. By default it groups the Worker the
 * Cloudflare plugin builds, and nothing else: a build with no Worker of the Cloudflare plugin is
 * left as it is, and one with auxiliary Workers must name the Hollware Worker's environment in
 * `environments`, which lists every environment to group instead, each one Vite builds for a
 * server. In each, it appends three groups to `build.rolldownOptions.output.codeSplitting.groups`,
 * after those the project names, such as its startup group: `read` takes the modules the published
 * reads over RPC load, `preview` those the preview reads load, and `lazy` merges each remaining lazy
 * chunk under `mergeBytes` (96 KiB by default) into the one loaded by the most of the same entries,
 * only where no two chunks would import each other, so no chunk of the Worker is evaluated before a
 * chunk it reads. A chunk under `mergeBytes` that shares no entry with any other still merges, into
 * the first chunk it can join, so an entry may load modules it does not run: leaving those apart
 * builds the playground's Worker in 16 lazy chunks instead of 11, 1.50 KiB more gzipped. Each build
 * and each rebuild of `vite build --watch` starts with no plan; the first module rolldown names
 * plans the whole graph it reaches, and the rest of that build is answered from the plan. A chunk is
 * named `lazy-<place>-<hash>`, by its place in the plan and a hash of the modules of its graph, each
 * keyed by what follows its last `node_modules/`, or else by its path from the real path of the
 * Vite root, `../` included, so one commit builds the same files from any checkout, through any
 * symbolic link. The Vite root must be the project's directory, as `root: import.meta.dirname` in
 * its `vite.config.ts` makes it from any working directory. It leaves an environment whose code
 * splitting is off as it is, and refuses one with several outputs or that already has a group named
 * `read`, `preview` or `lazy`.
 */
export function hollwareChunks(options: HollwareChunksOptions = {}): HollwareChunksPlugin {
  const planners = new Map<string, ChunkPlanner>()
  let chosen: ReadonlySet<string> = new Set(options.environments ?? [])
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
  return {
    name: 'hollware:chunks',
    apply: 'build',
    config: {
      order: 'post',
      handler(config) {
        if (options.environments !== undefined) return
        const workers = Object.entries(config.environments ?? {})
          .filter(([, environment]) => buildsWorker(environment))
          .map(([name]) => name)
        if (workers.length > 1) {
          throw new Error(
            `hollwareChunks() groups one Worker by default, and this build has ${workers.join(', ')}: name the Hollware Worker's environment with hollwareChunks({ environments: ['<name>'] }).`,
          )
        }
        chosen = new Set(workers)
      },
    },
    configEnvironment(name, config) {
      if (!chosen.has(name)) return
      if ((config.consumer ?? (name === 'client' ? 'client' : 'server')) !== 'server') return
      const output = config.build?.rolldownOptions?.output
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
    configResolved(config) {
      const missing = (options.environments ?? []).filter((name) => !(name in config.environments))
      if (missing.length > 0) {
        throw new Error(
          `hollwareChunks() was given the environments ${missing.join(', ')}, which this build does not have: name environments of ${Object.keys(config.environments).join(', ')}.`,
        )
      }
    },
    buildStart() {
      planners.get(this.environment.name)?.start(realpathSync(this.environment.config.root))
    },
  }
}
