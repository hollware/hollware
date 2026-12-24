import { cloudflare } from '@cloudflare/vite-plugin'
import { adminAssets } from '@hollware/admin'
import { hollware } from 'hollware/vite'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [cloudflare(), hollware()],
  publicDir: adminAssets(),
  server: { port: 5199, strictPort: true },
})
