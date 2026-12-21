import { isDeepStrictEqual } from 'node:util'
import { defaultConfigEntry, defaultConfigSource } from '../support/ast.ts'
import { parseJsonc } from '../support/jsonc.ts'
import { arrayAt, recordAt, stringAt } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

const STARTUP_GROUP = { name: 'startup', tags: ['$initial'] }
const READ_GROUP = {
  name: 'read',
  test: /\/(alternates|block-reads|menu-targets|revision-reads|translation-states|cloudflare|fallbacks|indexed|layout-read|menu-read|parts|redirects|search|versions|where)(?:\.ts|-[0-9a-f]+\.mjs)$/,
}
const MARKDOWN_GROUP = {
  name: 'markdown',
  test: /\/node_modules\/(?:comark|@comark\/html|markdown-exit|linkify-it|mdurl|uc\.micro|punycode\.js|character-entities(?:-legacy)?)\//,
}
const YAML_GROUP = { name: 'yaml', test: /\/node_modules\/js-yaml\// }
const LAZY_GROUP = { name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 98_304 }
const CHUNK_NAMES = '[hash].js'
const MCP_SHIMS =
  "{alias:{'@modelcontextprotocol/server/_shims':fileURLToPath(import.meta.resolve('@hollware/server/mcp-shims')),'@opentelemetry/api':fileURLToPath(import.meta.resolve('@hollware/server/otel-shims'))}}"

const SHIMS = {
  '@modelcontextprotocol/server/_shims': '@hollware/server/mcp-shims',
  '@opentelemetry/api': '@hollware/server/otel-shims',
}
const STRING = String.raw`'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"`

const outsideStrings = (source: string, pattern: string): string =>
  source.replace(new RegExp(`(${STRING})|${pattern}`, 'g'), (_, literal?: string) => literal ?? '')

const compact = (source: string | undefined): string | undefined =>
  source === undefined
    ? undefined
    : outsideStrings(outsideStrings(source, String.raw`\s+`), String.raw`,(?=[}\])])`)

const resolveOf = (config: TextFile): string | undefined =>
  compact(defaultConfigSource(config.path, config.text, 'resolve'))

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
  if (
    !isDeepStrictEqual(groups, [
      STARTUP_GROUP,
      READ_GROUP,
      { name: 'preview', test: '/candidate' },
      MARKDOWN_GROUP,
      YAML_GROUP,
      LAZY_GROUP,
    ])
  ) {
    violations.push({
      rule: 'worker-build/merged-lazy-chunks',
      file: playground.path,
      message:
        'Keep the read group after startup, including indexed queries. Isolate candidate previews, the Markdown packages and js-yaml, and merge remaining lazy chunks up to 96 KiB: a merged chunk that mixes Comark with Hollware modules can import a chunk that imports it back, and the Worker then reads a constant before it is set.',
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
  if (resolveOf(playground) !== MCP_SHIMS) {
    violations.push({
      rule: 'worker-build/mcp-shims',
      file: playground.path,
      message: `Give the Worker \`resolve: { alias: { '@modelcontextprotocol/server/_shims': fileURLToPath(import.meta.resolve('@hollware/server/mcp-shims')), '@opentelemetry/api': fileURLToPath(import.meta.resolve('@hollware/server/otel-shims')) } }\`, and no other resolve: the MCP SDK inlines its own copy of @cfworker/json-schema in its shims, and @hollware/server/mcp-shims validates with the one Hollware already loads, about 6 KiB less gzipped; its OpenTelemetry runs only with \`openTelemetry: true\`, which Hollware never sets, and @hollware/server/otel-shims answers its imports with nothing, about 2.7 KiB less.`,
    })
  }
  if (
    !isDeepStrictEqual(buildOf(starter), measured) ||
    resolveOf(starter) !== resolveOf(playground)
  ) {
    violations.push({
      rule: 'worker-build/as-measured',
      file: starter.path,
      message: `Give the starter the \`build\` and the \`resolve\` of ${playground.path}: budgets.json measures the playground, and a project deploys what the starter builds.`,
    })
  }
  const wrangler = parseJsonc(conformance.text)
  if (!isDeepStrictEqual(wrangler.ok ? recordAt(wrangler.value, 'alias') : undefined, SHIMS)) {
    violations.push({
      rule: 'worker-build/conformance-as-deployed',
      file: conformance.path,
      message: `Give the conformance Worker \`"alias": ${JSON.stringify(SHIMS)}\`, and no other alias: the suite runs against the MCP SDK as a project deploys it, with the JSON Schema validator of @hollware/server/mcp-shims and no OpenTelemetry API.`,
    })
  }
  return violations
}
