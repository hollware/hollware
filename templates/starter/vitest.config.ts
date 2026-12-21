import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          HOLLWARE_PUBLIC_URL: 'http://localhost:5199',
          TEST_MIGRATIONS: await readD1Migrations({
            projectPath: import.meta.dirname,
            migrationsDir: 'node_modules/@hollware/server/migrations',
          }),
        },
      },
    })),
  ],
  test: {
    name: 'starter:workerd',
    include: ['test/**/*.workerd.test.ts'],
    setupFiles: ['test/apply-migrations.ts'],
    fsModuleCache: false,
  },
})
