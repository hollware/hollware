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

/**
 * The last group of `build.rolldownOptions.output.codeSplitting.groups` of a Hollware Worker,
 * after the startup, read and preview groups: it merges each lazy chunk under `mergeBytes`
 * (96 KiB by default) into the one loaded by the most of the same entries, only where no two
 * chunks would import each other, so no chunk of the Worker is evaluated before a chunk it reads.
 * `earlier` names the modules the read and preview groups take.
 */
export function lazyChunks(options: Partial<LazyChunksOptions> = {}): LazyChunksGroup {
  return planned({
    mergeBytes: options.mergeBytes ?? LAZY_MERGE_BYTES,
    earlier: options.earlier ?? DEFAULT_EARLIER,
  })
}
