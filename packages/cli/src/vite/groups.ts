import { lazyChunks, type ChunkGraph } from './chunks.ts'

export const READ_MODULES =
  /\/(alternates|block-reads|menu-targets|revision-reads|translation-states|cloudflare|fallbacks|indexed|layout-read|menu-read|parts|redirects|search|versions|where)(?:\.ts|-[0-9a-f]+\.mjs)$/

export const PREVIEW_MODULES = '/candidate'

export const LAZY_MERGE_BYTES = 98_304

export const SHIMS = {
  '@modelcontextprotocol/server/_shims': '@hollware/server/mcp-shims',
  '@opentelemetry/api': '@hollware/server/otel-shims',
} as const

export type WorkerChunkGroup =
  | { readonly name: 'startup'; readonly tags: '$initial'[] }
  | { readonly name: 'read'; readonly test: RegExp }
  | { readonly name: 'preview'; readonly test: string }
  | {
      readonly name: (id: string, graph: ChunkGraph) => string | null
      readonly test: (id: string) => boolean
    }

export interface WorkerBuild {
  readonly build: {
    readonly minify: true
    readonly rolldownOptions: {
      readonly output: {
        readonly chunkFileNames: '[hash].js'
        readonly codeSplitting: { readonly groups: WorkerChunkGroup[] }
      }
    }
  }
}

export function workerGroups(): WorkerChunkGroup[] {
  return [
    { name: 'startup', tags: ['$initial'] },
    { name: 'read', test: READ_MODULES },
    { name: 'preview', test: PREVIEW_MODULES },
    lazyChunks({
      mergeBytes: LAZY_MERGE_BYTES,
      earlier: [(id) => READ_MODULES.test(id), (id) => id.includes(PREVIEW_MODULES)],
    }),
  ]
}
