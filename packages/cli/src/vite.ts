import {
  lazyChunks as planned,
  type LazyChunksGroup,
  type LazyChunksOptions,
  type ModuleTest,
} from './vite/chunks.ts'
import { LAZY_MERGE_BYTES, PREVIEW_MODULES, READ_MODULES } from './vite/groups.ts'

export type {
  ChunkGraph,
  ChunkModule,
  LazyChunksGroup,
  LazyChunksOptions,
  ModuleTest,
} from './vite/chunks.ts'

const DEFAULT_EARLIER: readonly ModuleTest[] = [
  (id) => READ_MODULES.test(id),
  (id) => id.includes(PREVIEW_MODULES),
]

export interface NamedChunkGroup {
  readonly name: string
  readonly test: RegExp | string
}

/**
 * The group of `build.rolldownOptions.output.codeSplitting.groups` of a Hollware Worker, after
 * the startup group, that holds the modules the published reads over RPC load.
 */
export function readChunks(): NamedChunkGroup {
  return { name: 'read', test: READ_MODULES }
}

/**
 * The group of `build.rolldownOptions.output.codeSplitting.groups` of a Hollware Worker, after
 * `readChunks()`, that holds the modules the preview reads over RPC load.
 */
export function previewChunks(): NamedChunkGroup {
  return { name: 'preview', test: PREVIEW_MODULES }
}

/**
 * The last group of `build.rolldownOptions.output.codeSplitting.groups` of a Hollware Worker,
 * after the startup, read and preview groups: it merges each lazy chunk under `mergeBytes`
 * (96 KiB by default) into the one loaded by the most of the same entries, only where no two
 * chunks would import each other, so no chunk of the Worker is evaluated before a chunk it reads.
 * A chunk under `mergeBytes` that shares no entry with any other still merges, into the first chunk
 * it can join, so an entry may load modules it does not run: leaving those apart builds the
 * playground's Worker in 16 lazy chunks instead of 11, 1.50 KiB more gzipped. The first time
 * rolldown names a module with a context object, it plans the whole graph that module reaches at
 * once, and answers every later module of that graph from the plan: rolldown hands each build,
 * and each rebuild of `vite build --watch`, a context object of its own. It names a chunk
 * `lazy-<place>-<hash>`, its place in the plan and a hash of the modules of its graph, each keyed
 * by what follows its last `node_modules/`, or else by its path under `root`, so one commit builds the same files
 * from any checkout. `earlier` names the modules the groups before it take, by default those of
 * `readChunks()` and `previewChunks()`.
 */
export function lazyChunks(
  options: Pick<LazyChunksOptions, 'root'> & Partial<LazyChunksOptions>,
): LazyChunksGroup {
  return planned({
    root: options.root,
    mergeBytes: options.mergeBytes ?? LAZY_MERGE_BYTES,
    earlier: options.earlier ?? DEFAULT_EARLIER,
  })
}
