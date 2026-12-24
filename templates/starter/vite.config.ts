import { cloudflare } from '@cloudflare/vite-plugin'
import { adminAssets } from '@hollware/admin'
import { hollware } from 'hollware/vite'
import { defineConfig } from 'vite-plus'

const LOCAL_URL = 'http://localhost:5199'
const LOCAL_SECRET = 'hollware-local-development-only-not-a-secret'

export default defineConfig(({ command }) => ({
  root: import.meta.dirname,
  plugins: [
    cloudflare({
      config:
        command === 'serve'
          ? (config) => ({
              ...config,
              worker: {
                ...config.worker,
                env: {
                  HOLLWARE_SECRET: { type: 'text', value: LOCAL_SECRET },
                  ...config.worker.env,
                  HOLLWARE_PUBLIC_URL: { type: 'text', value: LOCAL_URL },
                },
              },
            })
          : undefined,
    }),
    hollware(),
  ],
  publicDir: adminAssets(),
  server: { port: 5199, strictPort: true },
  fmt: {
    semi: false,
    singleQuote: true,
    ignorePatterns: ['dist/**', '.wrangler/**', '.cloudflare/**'],
  },
  lint: {
    ignorePatterns: ['dist/**', '.wrangler/**', '.cloudflare/**'],
  },
}))
