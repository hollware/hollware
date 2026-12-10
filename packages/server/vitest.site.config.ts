import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          STORE_BACKEND: 'site',
          TEST_MIGRATIONS: await readD1Migrations({
            projectPath: import.meta.dirname,
            migrationsDir: 'migrations',
          }),
        },
      },
    })),
  ],
  test: {
    name: 'server:site',
    include: [
      'tests/ops/*.workerd.test.ts',
      'tests/db/*.workerd.test.ts',
      'tests/backup/*.workerd.test.ts',
      'tests/derived/*.workerd.test.ts',
      'tests/semantic/*.workerd.test.ts',
    ],
    exclude: ['tests/db/session.workerd.test.ts'],
    setupFiles: ['tests/apply-migrations.ts'],
    fsModuleCache: false,
  },
})
