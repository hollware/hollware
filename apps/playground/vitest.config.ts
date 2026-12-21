import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations({
            projectPath: import.meta.dirname,
            migrationsDir: 'node_modules/@hollware/server/migrations',
          }),
        },
      },
    })),
  ],
  test: {
    name: 'playground:workerd',
    include: ['test/workerd/**/*.workerd.test.ts'],
    setupFiles: ['test/workerd/apply-migrations.ts'],
    fsModuleCache: false,
  },
})
