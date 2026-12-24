import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { hollware } from '../../packages/cli/src/vite.ts'
import { LAZY_MERGE_BYTES } from '../../packages/cli/src/vite/groups.ts'
import { checkWorkerBuild, type WorkerPlugin } from '../guards/worker-build.ts'
import { describeViolations, type TextFile } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { isRecord } from '../support/values.ts'
import { readText, REPO_ROOT } from '../support/repo.ts'
import { wranglerViewOf } from '../support/worker-configs.ts'

const read = (path: string) => file(path, readText(path))

const ALIAS = `  "alias": {
    "@modelcontextprotocol/server/_shims": "@hollware/server/mcp-shims",
    "@opentelemetry/api": "@hollware/server/otel-shims",
    "character-entities": "@hollware/server/entity-shims",
    "uc.micro": "@hollware/server/unicode-shims",
  },
`

const wrangler = (alias = ALIAS) =>
  file('w/wrangler.jsonc', `{\n  // the conformance Worker\n  "name": "w",\n${alias}}\n`)

const IMPORT = "import { hollware } from 'hollware/vite'\n"

const ROOT = '  root: import.meta.dirname,\n'

const config = (path: string, body = '  plugins: [cloudflare(), hollware()],\n', head = IMPORT) =>
  file(path, `${head}export default defineConfig({\n${ROOT}${body}})\n`)

const WORKER_ENTRY = {
  build: { rolldownOptions: { input: { index: 'virtual:cloudflare/worker-entry' } } },
}

const environment = () => {
  const [base, chunks] = hollware()
  const own = base.configEnvironment()
  chunks.config()
  const appended: unknown = chunks.configEnvironment.handler('worker', WORKER_ENTRY)?.build
    ?.rolldownOptions?.output
  const splitting = isRecord(appended) ? appended.codeSplitting : undefined
  const added: unknown = isRecord(splitting) ? splitting.groups : undefined
  const { output } = own.build.rolldownOptions
  return {
    build: {
      ...own.build,
      rolldownOptions: {
        output: {
          ...output,
          codeSplitting: {
            groups: [...output.codeSplitting.groups, ...(Array.isArray(added) ? added : [])],
          },
        },
      },
    },
  }
}

const alias = () => hollware()[0].config({ root: join(REPO_ROOT, 'apps/playground') }).resolve.alias

const telemetry = (): WorkerPlugin['telemetry'] => {
  const [, , plugin] = hollware()
  plugin.configResolved({ root: join(REPO_ROOT, 'apps/playground') })
  const from = (importer: string) => plugin.resolveId('@opentelemetry/api', importer)
  return {
    ofSdk: from('/repo/node_modules/@modelcontextprotocol/server/dist/index.mjs'),
    ofOthers: [from('/repo/node_modules/@sentry/cloudflare/index.js'), from('/repo/src/index.ts')],
  }
}

const real = (): WorkerPlugin => ({
  environment: environment(),
  alias: alias(),
  telemetry: telemetry(),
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
        config('p/vite.config.ts', '  plugins: [cloudflare(), hollware(), hollware()],\n'),
        config('p/vite.config.ts', '  plugins: [cloudflare(), false && hollware()],\n'),
        config('p/vite.config.ts', '  plugins: [cloudflare(), vite.hollware()],\n'),
        config('p/vite.config.ts', '  plugins: [cloudflare(), hollware?.()],\n'),
        config('p/vite.config.ts', '  plugins: [cloudflare(), ...[hollware()]],\n'),
        config('p/vite.config.ts', '  plugins: plugins,\n'),
        config(
          'p/vite.config.ts',
          undefined,
          "import { other as hollware } from 'hollware/vite'\n",
        ),
        config('p/vite.config.ts', undefined, "import type { hollware } from 'hollware/vite'\n"),
      ]) {
        expect(check({ playground: bad })).toEqual([['worker-build/plugin', 'p/vite.config.ts']])
      }
      expect(
        check({ starter: config('s/vite.config.ts', '  plugins: [cloudflare()],\n') }),
      ).toEqual([['worker-build/plugin', 's/vite.config.ts']])
      expect(
        check({
          playground: config(
            'p/vite.config.ts',
            '  plugins: [cloudflare(), hollware()],\n  ...more,\n',
          ),
        }),
      ).toEqual([
        ['worker-build/plugin', 'p/vite.config.ts'],
        ['worker-build/project-root', 'p/vite.config.ts'],
      ])
    })

    it('reads a plugin list over several lines, and a config written as a function of the command', () => {
      expect(
        check({
          starter: file(
            's/vite.config.ts',
            `${IMPORT}export default defineConfig(({ command }) => ({\n${ROOT}  plugins: [\n    cloudflare({ config: command === 'serve' ? () => ({}) : undefined }),\n    hollware(),\n  ],\n}))\n`,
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
        { ...shims, 'character-entities': '/repo/node_modules/character-entities/index.js' },
        { ...shims, 'uc.micro': '/repo/node_modules/uc.micro/build/index.mjs' },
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

    it('reports a plugin that leaves the OpenTelemetry API to the SDK, or takes it from another package', () => {
      const { ofSdk, ofOthers } = telemetry()
      for (const bad of [
        { ofSdk: undefined, ofOthers },
        { ofSdk: '/repo/node_modules/@opentelemetry/api/index.js', ofOthers },
        { ofSdk, ofOthers: [undefined, ofSdk] },
        { ofSdk, ofOthers: [] },
      ]) {
        expect(check({ plugin: { ...real(), telemetry: bad } })).toEqual([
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
        ALIAS.replace('    "character-entities": "@hollware/server/entity-shims",\n', ''),
        ALIAS.replace('    "uc.micro": "@hollware/server/unicode-shims",\n', ''),
      ]) {
        expect(check({ conformance: wrangler(alias) })).toEqual([
          ['worker-build/conformance-as-deployed', 'w/wrangler.jsonc'],
        ])
      }
    })

    it('reports a project whose Vite root is not its own directory', () => {
      for (const root of [
        '',
        "  root: '.',\n",
        '  root: process.cwd(),\n',
        '  root: import.meta.dirname + "/src",\n',
      ]) {
        const elsewhere = (path: string) => file(path, config(path).text.replace(ROOT, root))
        expect(check({ playground: elsewhere('p/vite.config.ts') })).toEqual([
          ['worker-build/project-root', 'p/vite.config.ts'],
        ])
        expect(check({ starter: elsewhere('s/vite.config.ts') })).toEqual([
          ['worker-build/project-root', 's/vite.config.ts'],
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
