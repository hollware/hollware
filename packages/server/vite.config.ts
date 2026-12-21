import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: ['src/index.ts', 'src/mcp-shims.ts', 'src/otel-shims.ts'],
    dts: { generator: 'tsgo' },
    deps: { neverBundle: [/^cloudflare:/] },
    exports: {
      devExports: true,
      customExports: (exports, { isPublish }) =>
        isPublish
          ? {
              ...exports,
              '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
              './mcp-shims': { types: './dist/mcp-shims.d.mts', default: './dist/mcp-shims.mjs' },
              './otel-shims': {
                types: './dist/otel-shims.d.mts',
                default: './dist/otel-shims.mjs',
              },
            }
          : exports,
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/**/*.workerd.test.ts'],
  },
})
