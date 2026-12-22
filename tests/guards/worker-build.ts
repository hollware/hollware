import { isDeepStrictEqual } from 'node:util'
import { defaultConfigEntry, defaultConfigSource, importBindings } from '../support/ast.ts'
import { parseJsonc } from '../support/jsonc.ts'
import { arrayAt, recordAt, stringAt } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

const STARTUP_GROUP = { name: 'startup', tags: ['$initial'] }
const HOLLWARE_GROUPS = ['readChunks', 'previewChunks', 'lazyChunks'] as const
const CHUNK_NAMES = '[hash].js'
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

const importsHollwareGroups = (config: TextFile): boolean => {
  const bindings = importBindings(config.path, config.text)
  return HOLLWARE_GROUPS.every((name) =>
    bindings.some(
      ({ specifier, imported, local }) =>
        specifier === 'hollware/vite' && imported === name && local === name,
    ),
  )
}

const LAZY_ROOTS = {
  playground: "lazyChunks({ root: fileURLToPath(new URL('../..', import.meta.url)) })",
  starter: 'lazyChunks({ root: import.meta.dirname })',
} as const

const buildOf = (config: TextFile, call: string): unknown => {
  const text = config.text.replace(call, 'lazyChunks()')
  const build = defaultConfigEntry(config.path, text, 'build', true)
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
  const measured = buildOf(playground, LAZY_ROOTS.playground)
  const groups = groupsOf(measured)
  if (!isDeepStrictEqual(groups?.[0], STARTUP_GROUP)) {
    violations.push({
      rule: 'worker-build/one-startup-chunk',
      file: playground.path,
      message: 'Build startup first with the $initial tag.',
    })
  }
  if (
    !isDeepStrictEqual(groups, [STARTUP_GROUP, ...HOLLWARE_GROUPS.map((call) => ({ call }))]) ||
    !importsHollwareGroups(playground)
  ) {
    violations.push({
      rule: 'worker-build/merged-lazy-chunks',
      file: playground.path,
      message:
        "After the startup group, take the reads with `readChunks()`, the candidate previews with `previewChunks()` and merge the remaining lazy chunks with `lazyChunks()`, all three of `import { lazyChunks, previewChunks, readChunks } from 'hollware/vite'`: the groups the playground measures are the ones a project builds with, and `lazyChunks()` merges up to 96 KiB and makes no two chunks import each other.",
    })
  }
  for (const [config, call] of [
    [playground, LAZY_ROOTS.playground],
    [starter, LAZY_ROOTS.starter],
  ] as const) {
    if (config.text.includes('lazyChunks(') && !config.text.includes(call)) {
      violations.push({
        rule: 'worker-build/lazy-chunks-root',
        file: config.path,
        message: `Give the lazy group \`${call}\`: lazyChunks() keys each module by its path under that root, so the playground, whose sources sit in the packages of the workspace, takes the root of the workspace, and a project takes its own directory, and one commit names the same chunks from any checkout.`,
      })
    }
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
    !isDeepStrictEqual(buildOf(starter, LAZY_ROOTS.starter), measured) ||
    resolveOf(starter) !== resolveOf(playground) ||
    importsHollwareGroups(starter) !== importsHollwareGroups(playground)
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
      message: `Give the conformance Worker \`"alias": ${JSON.stringify(SHIMS)}\`, and no other alias: the suite runs against the MCP SDK as a project deploys it, with the JSON Schema validator of @hollware/server/mcp-shims.`,
    })
  }
  return violations
}
