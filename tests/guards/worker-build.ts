import { isDeepStrictEqual } from 'node:util'
import {
  defaultConfigCalls,
  defaultConfigEntry,
  defaultConfigSource,
  importBindings,
} from '../support/ast.ts'
import { parseJsonc } from '../support/jsonc.ts'
import { arrayAt, recordAt, stringAt } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

const STARTUP_GROUP = { name: 'startup', tags: ['$initial'] }
const CHUNKS_PLUGIN = 'hollwareChunks'
const CHUNK_NAMES = '[hash].js'
const PROJECT_ROOT = 'import.meta.dirname'
const ONE_JSON_SCHEMA =
  "{alias:{'@modelcontextprotocol/server/_shims':fileURLToPath(import.meta.resolve('@hollware/server/mcp-shims'))}}"

const SHIMS = { '@modelcontextprotocol/server/_shims': '@hollware/server/mcp-shims' }
const STRING = String.raw`'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"`

const outsideStrings = (source: string, pattern: string): string =>
  source.replace(new RegExp(`(${STRING})|${pattern}`, 'g'), (_, literal?: string) => literal ?? '')

const compact = (source: string | undefined): string | undefined =>
  source === undefined
    ? undefined
    : outsideStrings(outsideStrings(source, String.raw`\s+`), String.raw`,(?=[}\])])`)

const resolveOf = (config: TextFile): string | undefined =>
  compact(defaultConfigSource(config.path, config.text, 'resolve'))

const addsHollwareChunks = (config: TextFile): boolean =>
  importBindings(config.path, config.text).some(
    ({ specifier, imported, local }) =>
      specifier === 'hollware/vite' && imported === CHUNKS_PLUGIN && local === CHUNKS_PLUGIN,
  ) &&
  (defaultConfigCalls(config.path, config.text, 'plugins') ?? []).filter(
    (call) => call === `${CHUNKS_PLUGIN}()`,
  ).length === 1

const buildOf = (config: TextFile): unknown => {
  const build = defaultConfigEntry(config.path, config.text, 'build', true)
  return build.ok ? build.value : undefined
}

const groupsOf = (build: unknown): unknown[] | undefined =>
  arrayAt(
    recordAt(recordAt(recordAt(build, 'rolldownOptions'), 'output'), 'codeSplitting'),
    'groups',
  )

export function checkWorkerBuild(input: {
  readonly playground: TextFile
  readonly starter: TextFile
  readonly conformance: TextFile
}): Violation[] {
  const { playground, starter, conformance } = input
  const violations: Violation[] = []
  const measured = buildOf(playground)
  const groups = groupsOf(measured)
  if (!isDeepStrictEqual(groups?.[0], STARTUP_GROUP)) {
    violations.push({
      rule: 'worker-build/one-startup-chunk',
      file: playground.path,
      message: 'Build startup first with the $initial tag.',
    })
  }
  if (!isDeepStrictEqual(groups, [STARTUP_GROUP]) || !addsHollwareChunks(playground)) {
    violations.push({
      rule: 'worker-build/merged-lazy-chunks',
      file: playground.path,
      message:
        "Name only the startup group in `build.rolldownOptions.output.codeSplitting.groups` and add `hollwareChunks()` of `import { hollwareChunks } from 'hollware/vite'` to `plugins`, once and with no options: it appends the groups of the reads, the candidate previews and the remaining lazy chunks, which it merges up to 96 KiB without making two chunks import each other, and the groups the playground measures are the ones a project builds with.",
    })
  }
  if (
    stringAt(recordAt(recordAt(measured, 'rolldownOptions'), 'output'), 'chunkFileNames') !==
    CHUNK_NAMES
  ) {
    violations.push({
      rule: 'worker-build/short-chunk-names',
      file: playground.path,
      message: `Name the chunks of the Worker \`chunkFileNames: '${CHUNK_NAMES}'\` in \`build.rolldownOptions.output\`: every chunk imports the others by name, and the names rolldown gives by default list the modules of each, about 4 KiB more gzipped in all.`,
    })
  }
  if (resolveOf(playground) !== ONE_JSON_SCHEMA) {
    violations.push({
      rule: 'worker-build/one-json-schema',
      file: playground.path,
      message: `Give the Worker \`resolve: { alias: { '@modelcontextprotocol/server/_shims': fileURLToPath(import.meta.resolve('@hollware/server/mcp-shims')) } }\`, and no other resolve: the MCP SDK inlines its own copy of @cfworker/json-schema there, and @hollware/server/mcp-shims validates with the one Hollware already loads, about 6 KiB less gzipped.`,
    })
  }
  if (
    !isDeepStrictEqual(buildOf(starter), measured) ||
    resolveOf(starter) !== resolveOf(playground) ||
    addsHollwareChunks(starter) !== addsHollwareChunks(playground)
  ) {
    violations.push({
      rule: 'worker-build/as-measured',
      file: starter.path,
      message: `Give the starter the \`build\`, the \`resolve\` and the \`hollwareChunks()\` plugin of ${playground.path}: budgets.json measures the playground, and a project deploys what the starter builds.`,
    })
  }
  for (const project of [playground, starter]) {
    if (compact(defaultConfigSource(project.path, project.text, 'root')) !== PROJECT_ROOT) {
      violations.push({
        rule: 'worker-build/project-root',
        file: project.path,
        message: `Give the Worker \`root: ${PROJECT_ROOT}\`: hollwareChunks() names the lazy chunks by the path of each module from the Vite root, which is otherwise the directory Vite runs in, so a build run from another directory, as with \`vp build -c <project>/vite.config.ts\`, would name them otherwise.`,
      })
    }
  }
  const wrangler = parseJsonc(conformance.text)
  if (!isDeepStrictEqual(wrangler.ok ? recordAt(wrangler.value, 'alias') : undefined, SHIMS)) {
    violations.push({
      rule: 'worker-build/conformance-as-deployed',
      file: conformance.path,
      message: `Give the conformance Worker \`"alias": ${JSON.stringify(SHIMS)}\`, and no other alias: the suite runs against the MCP SDK as a project deploys it, with the JSON Schema validator of @hollware/server/mcp-shims.`,
    })
  }
  return violations
}
