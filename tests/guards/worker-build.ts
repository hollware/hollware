import { isDeepStrictEqual } from 'node:util'
import {
  defaultConfigCalls,
  defaultConfigSource,
  defaultConfigValue,
  importBindings,
} from '../support/ast.ts'
import { parseJsonc } from '../support/jsonc.ts'
import { arrayAt, isRecord, recordAt } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

export const PLUGIN_SOURCE = 'packages/cli/src/vite/groups.ts'

const STARTUP_GROUP = { name: 'startup', tags: ['$initial'] }
const READ_GROUP = {
  name: 'read',
  test: /\/(alternates|block-reads|menu-targets|revision-reads|translation-states|cloudflare|fallbacks|indexed|layout-read|menu-read|parts|redirects|search|versions|where)(?:\.ts|-[0-9a-f]+\.mjs)$/,
}
const PREVIEW_GROUP = { name: 'preview', test: '/candidate' }
const MERGE_BYTES = 98_304
const CHUNK_NAMES = '[hash].js'
const PLUGIN = 'hollware'
const PROJECT_ROOT = 'import.meta.dirname'

const SHIMS = {
  '@modelcontextprotocol/server/_shims': '@hollware/server/mcp-shims',
  '@opentelemetry/api': '@hollware/server/otel-shims',
  'character-entities': '@hollware/server/entity-shims',
  'uc.micro': '@hollware/server/unicode-shims',
}
const SHIM_FILES = {
  '@modelcontextprotocol/server/_shims': '/packages/server/src/mcp-shims.ts',
  'character-entities': '/packages/server/src/entity-shims.ts',
  'uc.micro': '/packages/server/src/unicode-shims.ts',
}

const TELEMETRY_FILE = '/packages/server/src/otel-shims.ts'

export interface WorkerPlugin {
  readonly environment: unknown
  readonly alias: unknown
  readonly telemetry: { readonly ofSdk: unknown; readonly ofOthers: readonly unknown[] }
  readonly mergeBytes: unknown
}

const compact = (source: string | undefined): string | undefined => source?.replace(/\s+/g, '')

const usesPlugin = (config: TextFile): boolean =>
  importBindings(config.path, config.text).some(
    ({ specifier, imported, local }) =>
      specifier === 'hollware/vite' && imported === PLUGIN && local === PLUGIN,
  ) &&
  (defaultConfigCalls(config.path, config.text, 'plugins') ?? []).filter(
    (call) => call === `${PLUGIN}()`,
  ).length === 1 &&
  /^\[(?:.*,)?hollware\(\)(?:,.*)?,?\]$/.test(
    compact(defaultConfigSource(config.path, config.text, 'plugins')) ?? '',
  ) &&
  defaultConfigValue(config.path, config.text, 'build') === undefined &&
  defaultConfigValue(config.path, config.text, 'resolve') === undefined

const isLazyGroup = (group: unknown): boolean =>
  isRecord(group) &&
  Object.keys(group).sort().join() === 'name,test' &&
  typeof group.name === 'function' &&
  typeof group.test === 'function'

const isFile = (path: unknown, file: string): boolean =>
  typeof path === 'string' && path.split('\\').join('/').endsWith(file)

const resolvesShims = (alias: unknown): boolean =>
  isRecord(alias) &&
  isDeepStrictEqual(Object.keys(alias).sort(), Object.keys(SHIM_FILES).sort()) &&
  Object.entries(SHIM_FILES).every(([specifier, file]) => isFile(alias[specifier], file))

const answersTelemetryToSdkAlone = ({ ofSdk, ofOthers }: WorkerPlugin['telemetry']): boolean =>
  isFile(ofSdk, TELEMETRY_FILE) &&
  ofOthers.length > 0 &&
  ofOthers.every((answer) => answer === undefined)

export function checkWorkerBuild(input: {
  readonly playground: TextFile
  readonly starter: TextFile
  readonly conformance: TextFile
  readonly plugin: WorkerPlugin
}): Violation[] {
  const { playground, starter, conformance, plugin } = input
  const violations: Violation[] = []
  for (const config of [playground, starter]) {
    if (!usesPlugin(config)) {
      violations.push({
        rule: 'worker-build/plugin',
        file: config.path,
        message:
          "Build the Worker with `import { hollware } from 'hollware/vite'` and `hollware()` once in `plugins`, with no options, and give the config no `build` and no `resolve` of its own: budgets.json measures the playground, a project deploys what the starter builds, and the plugin gives both the chunks and the shims Hollware measured.",
      })
    }
    if (compact(defaultConfigSource(config.path, config.text, 'root')) !== PROJECT_ROOT) {
      violations.push({
        rule: 'worker-build/project-root',
        file: config.path,
        message: `Give the Worker \`root: ${PROJECT_ROOT}\`: hollware() names the lazy chunks by the path of each module from the Vite root, which is otherwise the directory Vite runs in, so a build run from another directory, as with \`vp build -c <project>/vite.config.ts\`, would name them otherwise.`,
      })
    }
  }
  const build = recordAt(plugin.environment, 'build')
  const output = recordAt(recordAt(build, 'rolldownOptions'), 'output')
  const groups = arrayAt(recordAt(output, 'codeSplitting'), 'groups')
  if (!isDeepStrictEqual(groups?.[0], STARTUP_GROUP)) {
    violations.push({
      rule: 'worker-build/one-startup-chunk',
      file: PLUGIN_SOURCE,
      message: 'Build startup first with the $initial tag.',
    })
  }
  if (
    groups?.length !== 4 ||
    !isDeepStrictEqual(groups.slice(0, 3), [STARTUP_GROUP, READ_GROUP, PREVIEW_GROUP]) ||
    !isLazyGroup(groups[3]) ||
    plugin.mergeBytes !== MERGE_BYTES
  ) {
    violations.push({
      rule: 'worker-build/merged-lazy-chunks',
      file: PLUGIN_SOURCE,
      message:
        'Keep the read group after startup, including indexed queries, isolate candidate previews, and merge the remaining lazy chunks up to 96 KiB with hollwareChunks() of packages/cli/src/vite.ts alone: it merges two chunks only when neither reaches the other through a third, so no chunk imports one that imports it back and reads a constant before it is set.',
    })
  }
  if (build?.minify !== true || output?.chunkFileNames !== CHUNK_NAMES) {
    violations.push({
      rule: 'worker-build/short-chunk-names',
      file: PLUGIN_SOURCE,
      message: `Minify the Worker and name its chunks \`chunkFileNames: '${CHUNK_NAMES}'\`: every chunk imports the others by name, and the names rolldown gives by default list the modules of each, about 4 KiB more gzipped in all.`,
    })
  }
  if (!resolvesShims(plugin.alias) || !answersTelemetryToSdkAlone(plugin.telemetry)) {
    violations.push({
      rule: 'worker-build/mcp-shims',
      file: PLUGIN_SOURCE,
      message: `Alias \`@modelcontextprotocol/server/_shims\` to the file of \`@hollware/server/mcp-shims\`, \`character-entities\` to the file of \`@hollware/server/entity-shims\` and \`uc.micro\` to the file of \`@hollware/server/unicode-shims\`, as the project resolves them, and nothing else, and resolve \`@opentelemetry/api\` to the file of \`@hollware/server/otel-shims\` for the MCP SDK alone, as any other package may call what the shim leaves out: the MCP SDK inlines its own copy of @cfworker/json-schema in its shims, and @hollware/server/mcp-shims validates with the one Hollware already loads, about 6 KiB less gzipped; its OpenTelemetry runs only with \`openTelemetry: true\`, which Hollware never sets, and @hollware/server/otel-shims answers its imports with nothing, about 2.7 KiB less; and @hollware/server/entity-shims packs the same 2,125 character references the Markdown parser reads, about 5 KiB less, as @hollware/server/unicode-shims packs its Unicode categories, about 1 KiB less.`,
    })
  }
  const wrangler = parseJsonc(conformance.text)
  if (!isDeepStrictEqual(wrangler.ok ? recordAt(wrangler.value, 'alias') : undefined, SHIMS)) {
    violations.push({
      rule: 'worker-build/conformance-as-deployed',
      file: conformance.path,
      message: `Give the conformance Worker \`alias: ${JSON.stringify(SHIMS)}\` in its wrangler.config.ts, and no other alias: the suite runs against the MCP SDK as a project deploys it, with the JSON Schema validator of @hollware/server/mcp-shims no OpenTelemetry API and the packed tables of Markdown.`,
    })
  }
  return violations
}
