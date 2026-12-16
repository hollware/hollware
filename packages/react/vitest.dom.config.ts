import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    name: '@hollware/react (dom)',
    include: ['tests/**/*.dom.test.tsx'],
    environment: 'happy-dom',
  },
})
