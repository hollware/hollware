import { fileURLToPath } from 'node:url'
import { cloudflare } from '@cloudflare/vite-plugin'
import { adminAssets } from '@hollware/admin'
import { defineConfig } from 'vite-plus'

const LOCAL_URL = 'http://localhost:5199'
const LOCAL_SECRET = 'hollware-local-development-only-not-a-secret'

export default defineConfig(({ command }) => ({
  plugins: [
    cloudflare({
      config:
        command === 'serve'
          ? (config) => ({
              vars: {
                HOLLWARE_SECRET: LOCAL_SECRET,
                ...config.vars,
                HOLLWARE_PUBLIC_URL: LOCAL_URL,
              },
            })
          : undefined,
    }),
  ],
  publicDir: adminAssets(),
  resolve: {
    alias: {
      '@modelcontextprotocol/server/_shims': fileURLToPath(
        import.meta.resolve('@hollware/server/mcp-shims'),
      ),
      '@opentelemetry/api': fileURLToPath(import.meta.resolve('@hollware/server/otel-shims')),
    },
  },
  server: { port: 5199, strictPort: true },
  build: {
    minify: true,
    rolldownOptions: {
      output: {
        chunkFileNames: '[hash].js',
        codeSplitting: {
          groups: [
            { name: 'startup', tags: ['$initial'] },
            {
              name: 'read',
              test: /\/(alternates|block-reads|menu-targets|revision-reads|translation-states|cloudflare|fallbacks|indexed|layout-read|menu-read|parts|redirects|search|versions|where)(?:\.ts|-[0-9a-f]+\.mjs)$/,
            },
            { name: 'preview', test: '/candidate' },
            {
              name: 'markdown',
              test: /\/node_modules\/(?:comark|@comark\/html|markdown-exit|linkify-it|mdurl|uc\.micro|punycode\.js|character-entities(?:-legacy)?)\//,
            },
            { name: 'yaml', test: /\/node_modules\/js-yaml\// },
            { name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 98_304 },
          ],
        },
      },
    },
  },
  fmt: {
    semi: false,
    singleQuote: true,
    ignorePatterns: ['dist/**', '.wrangler/**', 'worker-configuration.d.ts'],
  },
  lint: {
    ignorePatterns: ['dist/**', '.wrangler/**', 'worker-configuration.d.ts'],
  },
}))
