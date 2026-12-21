import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { hollware } from '../../packages/cli/src/vite.ts'
import { LAZY_MERGE_BYTES } from '../../packages/cli/src/vite/groups.ts'
import { checkWorkerBuild, type WorkerPlugin } from '../guards/worker-build.ts'
import { describeViolations, type TextFile } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readText, REPO_ROOT } from '../support/repo.ts'
import { wranglerViewOf } from '../support/worker-configs.ts'

const read = (path: string) => file(path, readText(path))

const ALIAS = `  "alias": {
    "@modelcontextprotocol/server/_shims": "@hollware/server/mcp-shims",
    "@opentelemetry/api": "@hollware/server/otel-shims",
  },
`

const wrangler = (alias = ALIAS) =>
  file('w/wrangler.jsonc', `{\n  // the conformance Worker\n  "name": "w",\n${alias}}\n`)

const IMPORT = "import { hollware } from 'hollware/vite'\n"

const config = (path: string, body = '  plugins: [cloudflare(), hollware()],\n', head = IMPORT) =>
  file(path, `${head}export default defineConfig({\n${body}})\n`)

const environment = () => hollware().configEnvironment()

const alias = () => hollware().config({ root: join(REPO_ROOT, 'apps/playground') }).resolve.alias

const real = (): WorkerPlugin => ({
  environment: environment(),
  alias: alias(),
  mergeBytes: LAZY_MERGE_BYTES,
})

const check = (input: {
  playground?: TextFile
  starter?: TextFile
  conformance?: TextFile
  plugin?: WorkerPlugin
}) =>
  checkWorkerBuild({
    playground: config('p/vite.config.ts'),
    starter: config('s/vite.config.ts'),
    conformance: wrangler(),
    plugin: real(),
    ...input,
  }).map(({ rule, file }) => [rule, file])

const groups = (): unknown[] => environment().build.rolldownOptions.output.codeSplitting.groups

const withGroups = (replaced: unknown[]): WorkerPlugin => {
  const { build } = environment()
  return {
    ...real(),
    environment: {
      build: {
        ...build,
        rolldownOptions: {
          output: { ...build.rolldownOptions.output, codeSplitting: { groups: replaced } },
        },
      },
    },
  }
}

describe('worker build', () => {
  it('the playground and the starter build their Worker with the plugin whose chunks budgets.json measures', async () => {
    const conformance = 'tests/conformance/worker/cloudflare.config.ts'
    const violations = checkWorkerBuild({
      playground: read('apps/playground/vite.config.ts'),
      starter: read('templates/starter/vite.config.ts'),
      conformance: file(conformance, await wranglerViewOf(conformance)),
      plugin: real(),
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('reports a config without the plugin, or with a build or a resolve of its own', () => {
      for (const bad of [
        config('p/vite.config.ts', '  plugins: [cloudflare()],\n'),
        config('p/vite.config.ts', '  plugins: [cloudflare(), hollware({})],\n'),
        config('p/vite.config.ts', undefined, ''),
        config('p/vite.config.ts', undefined, "import { hollware } from './vite'\n"),
        config('p/vite.config.ts', '  plugins: [cloudflare(), hollware()],\n  build: {},\n'),
        config(
          'p/vite.config.ts',
          '  plugins: [cloudflare(), hollware()],\n  resolve: { alias: {} },\n',
        ),
        config('p/vite.config.ts', '  plugins: [cloudflare(), hollware()],\n  ...more,\n'),
      ]) {
        expect(check({ playground: bad })).toEqual([['worker-build/plugin', 'p/vite.config.ts']])
      }
      expect(
        check({ starter: config('s/vite.config.ts', '  plugins: [cloudflare()],\n') }),
      ).toEqual([['worker-build/plugin', 's/vite.config.ts']])
    })

    it('reads a plugin list over several lines, and a config written as a function of the command', () => {
      expect(
        check({
          starter: file(
            's/vite.config.ts',
            `${IMPORT}export default defineConfig(({ command }) => ({\n  plugins: [\n    cloudflare({ config: command === 'serve' ? () => ({}) : undefined }),\n    hollware(),\n  ],\n}))\n`,
          ),
        }),
      ).toEqual([])
    })

    it('reports a plugin whose first group is not the startup', () => {
      const [startup, read, preview, lazy] = groups()
      for (const groups of [
        [read, startup, preview, lazy],
        [{ name: 'startup', tags: ['$dynamic'] }, read, preview, lazy],
      ]) {
        expect(check({ plugin: withGroups(groups) })).toEqual([
          ['worker-build/one-startup-chunk', 'packages/cli/src/vite/groups.ts'],
          ['worker-build/merged-lazy-chunks', 'packages/cli/src/vite/groups.ts'],
        ])
      }
    })

    it('reports reads, previews or lazy chunks grouped otherwise, or merged up to another size', () => {
      const [startup, read, preview, lazy] = groups()
      const merged = ['worker-build/merged-lazy-chunks', 'packages/cli/src/vite/groups.ts']
      for (const groups of [
        [startup, read, preview],
        [startup, preview, read, lazy],
        [startup, { name: 'read', test: /\/(search|where)\.ts$/ }, preview, lazy],
        [startup, read, { name: 'preview', test: '/other' }, lazy],
        [startup, read, preview, { name: 'lazy', entriesAware: true }],
        [startup, read, preview, lazy, { name: 'more' }],
      ]) {
        expect(check({ plugin: withGroups(groups) })).toEqual([merged])
      }
      expect(check({ plugin: { ...real(), mergeBytes: 16_384 } })).toEqual([merged])
    })

    it('reports a Worker that is not minified, or whose chunks are named otherwise', () => {
      const { build: built } = environment()
      for (const build of [
        { ...built, minify: false },
        {
          ...built,
          rolldownOptions: {
            output: { ...built.rolldownOptions.output, chunkFileNames: '[name].js' },
          },
        },
      ]) {
        expect(check({ plugin: { ...real(), environment: { build } } })).toEqual([
          ['worker-build/short-chunk-names', 'packages/cli/src/vite/groups.ts'],
        ])
      }
    })

    it('reports a Worker that bundles the copy of JSON Schema the MCP SDK inlines, or its OpenTelemetry API', () => {
      const shims = alias()
      for (const bad of [
        {},
        { ...shims, zod: '/repo/zod-mini.ts' },
        { '@modelcontextprotocol/server/_shims': shims['@modelcontextprotocol/server/_shims'] },
        { ...shims, '@opentelemetry/api': '/repo/node_modules/@opentelemetry/api/index.js' },
        {
          ...shims,
          '@modelcontextprotocol/server/_shims': '/repo/packages/server/src/otel-shims.ts',
        },
      ]) {
        expect(check({ plugin: { ...real(), alias: bad } })).toEqual([
          ['worker-build/mcp-shims', 'packages/cli/src/vite/groups.ts'],
        ])
      }
    })

    it('reports a conformance Worker that runs the MCP SDK with its own JSON Schema', () => {
      for (const alias of [
        '',
        ALIAS.replace('@hollware/server/mcp-shims', '@modelcontextprotocol/server/_shims'),
        ALIAS.replace('mcp-shims",', 'mcp-shims",\n    "zod": "zod/mini",'),
        ALIAS.replace('    "@opentelemetry/api": "@hollware/server/otel-shims",\n', ''),
      ]) {
        expect(check({ conformance: wrangler(alias) })).toEqual([
          ['worker-build/conformance-as-deployed', 'w/wrangler.jsonc'],
        ])
      }
    })

    it('reads a checkout with CRLF line endings as one with LF', () => {
      const crlf = (path: string) => file(path, config(path).text.replaceAll('\n', '\r\n'))
      expect(
        check({ playground: crlf('p/vite.config.ts'), starter: crlf('s/vite.config.ts') }),
      ).toEqual([])
    })
  })
})
