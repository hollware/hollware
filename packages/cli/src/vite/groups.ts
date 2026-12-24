export const READ_MODULES =
  /\/(alternates|block-reads|menu-targets|revision-reads|translation-states|cloudflare|fallbacks|indexed|layout-read|menu-read|parts|redirects|search|versions|where)(?:\.ts|-[0-9a-f]+\.mjs)$/

export const PREVIEW_MODULES = '/candidate'

export const LAZY_MERGE_BYTES = 98_304

export const SHIMS = {
  '@modelcontextprotocol/server/_shims': '@hollware/server/mcp-shims',
  '@opentelemetry/api': '@hollware/server/otel-shims',
  'character-entities': '@hollware/server/entity-shims',
  'uc.micro': '@hollware/server/unicode-shims',
} as const

export interface WorkerBuild {
  readonly build: {
    readonly minify: true
    readonly rolldownOptions: {
      readonly output: {
        readonly chunkFileNames: '[hash].js'
        readonly codeSplitting: {
          readonly groups: { readonly name: 'startup'; readonly tags: '$initial'[] }[]
        }
      }
    }
  }
}

export const workerBuild = (): WorkerBuild => ({
  build: {
    minify: true,
    rolldownOptions: {
      output: {
        chunkFileNames: '[hash].js',
        codeSplitting: { groups: [{ name: 'startup', tags: ['$initial'] }] },
      },
    },
  },
})
