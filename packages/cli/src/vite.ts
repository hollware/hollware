import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { SHIMS, workerGroups, type WorkerBuild } from './vite/groups.ts'

export type { ChunkGraph, ChunkModule } from './vite/chunks.ts'
export type { WorkerBuild, WorkerChunkGroup } from './vite/groups.ts'

export interface HollwarePlugin {
  readonly name: 'hollware'
  config(config: { readonly root?: string | undefined }): {
    readonly resolve: { readonly alias: Record<keyof typeof SHIMS, string> }
  }
  configEnvironment(): WorkerBuild
}

/**
 * The Vite plugin that builds a Hollware Worker as Hollware measures it, for the project's
 * `vite.config.ts`, after `cloudflare()`: the MCP SDK's JSON Schema validator and OpenTelemetry
 * API answered by `@hollware/server`, one startup chunk, the RPC reads and the previews in chunks
 * of their own, and the other lazy chunks merged up to 96 KiB only where no two chunks import
 * each other.
 */
export function hollware(): HollwarePlugin {
  return {
    name: 'hollware',
    config(config) {
      const fromProject = createRequire(join(resolve(config.root ?? '.'), 'package.json'))
      return {
        resolve: {
          alias: {
            '@modelcontextprotocol/server/_shims': fromProject.resolve(
              SHIMS['@modelcontextprotocol/server/_shims'],
            ),
            '@opentelemetry/api': fromProject.resolve(SHIMS['@opentelemetry/api']),
          },
        },
      }
    },
    configEnvironment: () => ({
      build: {
        minify: true,
        rolldownOptions: {
          output: { chunkFileNames: '[hash].js', codeSplitting: { groups: workerGroups() } },
        },
      },
    }),
  }
}
