import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: ['src/index.ts', 'src/vite.ts'],
    dts: { generator: 'tsgo' },
    exports: {
      devExports: true,
      customExports: (exports, { isPublish }) =>
        isPublish
          ? {
              ...exports,
              '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
              './vite': { types: './dist/vite.d.mts', default: './dist/vite.mjs' },
            }
          : exports,
    },
  },
})
