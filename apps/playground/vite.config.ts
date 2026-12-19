import { cloudflare } from '@cloudflare/vite-plugin'
import { adminAssets } from '@hollware/admin'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  plugins: [cloudflare()],
  publicDir: adminAssets(),
  server: { port: 5199, strictPort: true },
  build: {
    minify: true,
    rolldownOptions: {
      output: {
        chunkFileNames: '[hash].js',
        codeSplitting: {
          groups: [
            { name: 'startup', tags: ['$initial'] },
            { name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 16_384 },
          ],
        },
      },
    },
  },
})
