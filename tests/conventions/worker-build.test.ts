import { describe, expect, it } from 'vite-plus/test'
import { checkWorkerBuild } from '../guards/worker-build.ts'
import { describeViolations, type TextFile } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readText } from '../support/repo.ts'

const read = (path: string) => file(path, readText(path))

const RESOLVE = `  resolve: {
    alias: {
      '@modelcontextprotocol/server/_shims': fileURLToPath(
        import.meta.resolve('@hollware/server/mcp-shims'),
      ),
    },
  },
`

const ALIAS = `  "alias": {
    "@modelcontextprotocol/server/_shims": "@hollware/server/mcp-shims",
  },
`

const wrangler = (alias = ALIAS) =>
  file('w/wrangler.jsonc', `{\n  // the conformance Worker\n  "name": "w",\n${alias}}\n`)

const check = (input: { playground: TextFile; starter: TextFile; conformance?: TextFile }) =>
  checkWorkerBuild({ conformance: wrangler(), ...input })

const IMPORT = "import { lazyChunks, previewChunks, readChunks } from 'hollware/vite'\n"

const ROOTED: Readonly<Record<string, string>> = {
  p: "lazyChunks({ root: fileURLToPath(new URL('../..', import.meta.url)) })",
  s: 'lazyChunks({ root: import.meta.dirname })',
}

const config = (path: string, build: string, resolve = RESOLVE, imports = IMPORT) =>
  file(
    path,
    `${imports}export default defineConfig({\n${resolve}  build: {\n${build.replace('lazyChunks()', ROOTED[path.charAt(0)] ?? 'lazyChunks()')}\n  },\n})\n`,
  )

const STARTUP = String.raw`    minify: true,
    rolldownOptions: {
      output: {
        chunkFileNames: '[hash].js',
        codeSplitting: {
          groups: [
            { name: 'startup', tags: ['$initial'] },
            readChunks(),
            previewChunks(),
            lazyChunks(),
          ],
        },
      },
    },`

describe('worker build', () => {
  it('the starter builds its Worker as the playground that budgets.json measures, in one startup chunk and merged lazy ones, named by their hash', () => {
    const violations = checkWorkerBuild({
      playground: read('apps/playground/vite.config.ts'),
      starter: read('templates/starter/vite.config.ts'),
      conformance: read('tests/conformance/worker/wrangler.jsonc'),
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('reports a build with no startup group, in either project', () => {
      expect(
        check({
          playground: config('p/vite.config.ts', '    minify: true,'),
          starter: config('s/vite.config.ts', STARTUP),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([
        ['worker-build/one-startup-chunk', 'p/vite.config.ts'],
        ['worker-build/merged-lazy-chunks', 'p/vite.config.ts'],
        ['worker-build/short-chunk-names', 'p/vite.config.ts'],
        ['worker-build/as-measured', 's/vite.config.ts'],
      ])
      expect(
        check({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', '    minify: true,'),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([['worker-build/as-measured', 's/vite.config.ts']])
    })

    it('reports a build whose lazy chunks are not merged, or merged up to another size', () => {
      for (const unmerged of [
        STARTUP.replace('            lazyChunks(),\n', ''),
        STARTUP.replace('lazyChunks()', 'otherChunks()'),
        STARTUP.replace(
          'lazyChunks()',
          "{ name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 98_304 }",
        ),
        STARTUP.replace(
          'readChunks()',
          "{ name: 'read', test: /\\/(alternates|block-reads|menu-targets|revision-reads|translation-states|cloudflare|fallbacks|indexed|layout-read|menu-read|parts|redirects|search|versions|where)(?:\\.ts|-[0-9a-f]+\\.mjs)$/ }",
        ),
        STARTUP.replace('previewChunks()', "{ name: 'preview', test: '/candidate' }"),
        STARTUP.replace('            readChunks(),\n', ''),
        STARTUP.replace('            previewChunks(),\n', ''),
        STARTUP.replace('readChunks()', 'previewChunks()'),
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', unmerged),
            starter: config('s/vite.config.ts', unmerged),
          }),
        ).toEqual([
          expect.objectContaining({
            rule: 'worker-build/merged-lazy-chunks',
            file: 'p/vite.config.ts',
          }),
        ])
      }
    })

    it('reports a group that is not the one of hollware/vite, and a starter that imports another', () => {
      for (const imports of [
        '',
        "import { lazyChunks, previewChunks, readChunks } from './chunks.ts'\n",
        "import { other as lazyChunks, previewChunks, readChunks } from 'hollware/vite'\n",
        "import type { lazyChunks, previewChunks, readChunks } from 'hollware/vite'\n",
        "import { lazyChunks, previewChunks } from 'hollware/vite'\nimport { readChunks } from './chunks.ts'\n",
        "import { lazyChunks, readChunks } from 'hollware/vite'\nimport { previewChunks } from './chunks.ts'\n",
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', STARTUP, RESOLVE, imports),
            starter: config('s/vite.config.ts', STARTUP),
          }).map(({ rule, file }) => [rule, file]),
        ).toEqual([
          ['worker-build/merged-lazy-chunks', 'p/vite.config.ts'],
          ['worker-build/as-measured', 's/vite.config.ts'],
        ])
      }
      expect(
        check({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', STARTUP, RESOLVE, ''),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([['worker-build/as-measured', 's/vite.config.ts']])
    })

    it('reports groups in another order, or another group before them', () => {
      const startup = "            { name: 'startup', tags: ['$initial'] },\n"
      const lazy = '            lazyChunks(),\n'
      for (const moved of [
        STARTUP.replace(startup, '').replace(lazy, lazy + startup),
        STARTUP.replace(startup, "            { name: 'all', priority: 1 },\n" + startup),
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', moved),
            starter: config('s/vite.config.ts', moved),
          }).map(({ rule }) => rule),
        ).toEqual(['worker-build/one-startup-chunk', 'worker-build/merged-lazy-chunks'])
      }
      const extra = STARTUP.replace(lazy, lazy + "            { name: 'more', priority: 1 },\n")
      expect(
        check({
          playground: config('p/vite.config.ts', extra),
          starter: config('s/vite.config.ts', extra),
        }).map(({ rule }) => rule),
      ).toEqual(['worker-build/merged-lazy-chunks'])
    })

    it('reports groups that are disabled, or not written as a literal', () => {
      const groups = STARTUP.slice(STARTUP.indexOf('groups: ['), STARTUP.indexOf('],') + 2)
      for (const hidden of [
        STARTUP.replace('codeSplitting: {', 'codeSplitting: false && {'),
        STARTUP.replace(groups, 'groups,'),
        STARTUP.replace("tags: ['$initial']", "tags: ['$initial', ...more]"),
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', hidden),
            starter: config('s/vite.config.ts', hidden),
          }).map(({ rule, file }) => [rule, file]),
        ).toEqual([
          ['worker-build/one-startup-chunk', 'p/vite.config.ts'],
          ['worker-build/merged-lazy-chunks', 'p/vite.config.ts'],
          ['worker-build/short-chunk-names', 'p/vite.config.ts'],
        ])
      }
    })

    it('reports a lazy group given no root, another root or other options, in either project', () => {
      const rooted = (path: string, call: string) =>
        file(path, config(path, STARTUP).text.replace(ROOTED[path.charAt(0)] ?? '', call))
      for (const call of [
        'lazyChunks()',
        'lazyChunks({ root: import.meta.dirname })',
        "lazyChunks({ root: fileURLToPath(new URL('../..', import.meta.url)), mergeBytes: 0 })",
      ]) {
        expect(
          check({
            playground: rooted('p/vite.config.ts', call),
            starter: config('s/vite.config.ts', STARTUP),
          })
            .map(({ rule, file }) => [rule, file])
            .filter(([rule]) => rule === 'worker-build/lazy-chunks-root'),
        ).toEqual([['worker-build/lazy-chunks-root', 'p/vite.config.ts']])
      }
      for (const call of [
        'lazyChunks()',
        "lazyChunks({ root: fileURLToPath(new URL('../..', import.meta.url)) })",
        'lazyChunks({ root: import.meta.dirname, mergeBytes: 0 })',
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', STARTUP),
            starter: rooted('s/vite.config.ts', call),
          }).map(({ rule, file }) => [rule, file]),
        ).toEqual([
          ['worker-build/lazy-chunks-root', 's/vite.config.ts'],
          ...(call === 'lazyChunks()' ? [] : [['worker-build/as-measured', 's/vite.config.ts']]),
        ])
      }
    })

    it('reads the build of a config written as a function of the command', () => {
      const build = config('p/vite.config.ts', STARTUP).text
      expect(
        check({
          playground: file('p/vite.config.ts', build),
          starter: file(
            's/vite.config.ts',
            config('s/vite.config.ts', STARTUP)
              .text.replace('defineConfig({', 'defineConfig(({ command }) => ({')
              .replace('})\n', '}))\n'),
          ),
        }),
      ).toEqual([])
    })

    it('reports a startup group that is not the one of the startup', () => {
      const other = STARTUP.replace("'$initial'", "'$dynamic'")
      expect(
        check({
          playground: config('p/vite.config.ts', other),
          starter: config('s/vite.config.ts', other),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([
        ['worker-build/one-startup-chunk', 'p/vite.config.ts'],
        ['worker-build/merged-lazy-chunks', 'p/vite.config.ts'],
      ])
    })

    it('reports chunks named otherwise, or by default', () => {
      for (const named of [
        STARTUP.replace("'[hash].js'", "'assets/[name]-[hash].js'"),
        STARTUP.replace("        chunkFileNames: '[hash].js',\n", ''),
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', named),
            starter: config('s/vite.config.ts', named),
          }).map(({ rule, file }) => [rule, file]),
        ).toEqual([['worker-build/short-chunk-names', 'p/vite.config.ts']])
      }
    })

    it('reports a starter that builds otherwise', () => {
      expect(
        check({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', STARTUP.replace('minify: true', 'minify: false')),
        }),
      ).toEqual([
        expect.objectContaining({ rule: 'worker-build/as-measured', file: 's/vite.config.ts' }),
      ])
    })

    it('reports a Worker that bundles the copy of JSON Schema the MCP SDK inlines', () => {
      for (const resolve of [
        '',
        RESOLVE.replace('@hollware/server/mcp-shims', '@modelcontextprotocol/server/_shims'),
        RESOLVE.replace("'@modelcontextprotocol/server/_shims'", "'@modelcontextprotocol/server'"),
        RESOLVE.replace("_shims'", "_shims '"),
        RESOLVE.replace("mcp-shims'", "mcp-shims '"),
        RESOLVE.replace('    },\n  },', "    },\n    conditions: ['node'],\n  },"),
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', STARTUP, resolve),
            starter: config('s/vite.config.ts', STARTUP, resolve),
          }).map(({ rule, file }) => [rule, file]),
        ).toEqual([['worker-build/one-json-schema', 'p/vite.config.ts']])
      }
    })

    it('reports a starter that resolves the MCP SDK otherwise', () => {
      expect(
        check({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', STARTUP, ''),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([['worker-build/as-measured', 's/vite.config.ts']])
    })

    it('reports a conformance Worker that runs the MCP SDK with its own JSON Schema', () => {
      for (const alias of [
        '',
        ALIAS.replace('@hollware/server/mcp-shims', '@modelcontextprotocol/server/_shims'),
        ALIAS.replace('mcp-shims",', 'mcp-shims",\n    "zod": "zod/mini",'),
      ]) {
        expect(
          check({
            playground: config('p/vite.config.ts', STARTUP),
            starter: config('s/vite.config.ts', STARTUP),
            conformance: wrangler(alias),
          }).map(({ rule, file }) => [rule, file]),
        ).toEqual([['worker-build/conformance-as-deployed', 'w/wrangler.jsonc']])
      }
    })

    it('reads a checkout with CRLF line endings as one with LF', () => {
      const crlf = (path: string) => {
        const lf = config(path, STARTUP)
        return file(path, lf.text.replaceAll('\n', '\r\n'))
      }
      expect(
        check({
          playground: crlf('p/vite.config.ts'),
          starter: crlf('s/vite.config.ts'),
        }),
      ).toEqual([])
    })
  })
})
