import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: [
      'src/index.ts',
      'src/entity-shims.ts',
      'src/mcp-shims.ts',
      'src/otel-shims.ts',
      'src/unicode-shims.ts',
    ],
    dts: { generator: 'tsgo' },
    deps: { neverBundle: [/^cloudflare:/] },
    exports: {
      devExports: true,
      customExports: (exports, { isPublish }) =>
        isPublish
          ? {
              ...exports,
              '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
              './entity-shims': {
                types: './dist/entity-shims.d.mts',
                default: './dist/entity-shims.mjs',
              },
              './mcp-shims': { types: './dist/mcp-shims.d.mts', default: './dist/mcp-shims.mjs' },
              './otel-shims': {
                types: './dist/otel-shims.d.mts',
                default: './dist/otel-shims.mjs',
              },
              './unicode-shims': {
                types: './dist/unicode-shims.d.mts',
                default: './dist/unicode-shims.mjs',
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
