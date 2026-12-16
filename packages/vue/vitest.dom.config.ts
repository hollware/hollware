import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    name: '@hollware/vue (dom)',
    include: ['tests/**/*.dom.test.ts'],
    environment: 'happy-dom',
  },
})
