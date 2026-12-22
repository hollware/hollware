import { createBuilder, loadConfigFromFile, parseSync, Visitor } from 'vite-plus'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { newId } from '../packages/core/src/ids.ts'
import { generatePersonalToken, hashPersonalToken } from '../packages/core/src/tokens.ts'

const KIB = 1024

export interface Ceiling {
  readonly gzipKiB: number
  readonly reason: string
}

export interface StartupCeiling {
  readonly ms: number
  readonly reason: string
}

export interface Budgets {
  readonly main: Ceiling
  readonly total: Ceiling
  readonly adminEntry: Ceiling
  readonly admin: Ceiling
  readonly startup: StartupCeiling
  readonly lazyPackages: { readonly packages: readonly string[]; readonly reason: string }
  readonly lazySources: { readonly files: readonly string[]; readonly reason: string }
  readonly lazyChunks: { readonly min: number; readonly max: number; readonly reason: string }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readCeiling(value: unknown, name: string): Ceiling {
  if (
    !isRecord(value) ||
    typeof value.gzipKiB !== 'number' ||
    !Number.isFinite(value.gzipKiB) ||
    value.gzipKiB <= 0 ||
    typeof value.reason !== 'string' ||
    value.reason.trim() === ''
  ) {
    throw new Error(
      `budgets.json: "${name}" must be { "gzipKiB": <a positive number>, "reason": "<why>" }`,
    )
  }
  return { gzipKiB: value.gzipKiB, reason: value.reason }
}

export function parseBudgets(text: string): Budgets {
  const json: unknown = JSON.parse(text)
  if (!isRecord(json)) throw new Error('budgets.json must hold an object')
  const lazy = json.lazyPackages
  if (
    !isRecord(lazy) ||
    !Array.isArray(lazy.packages) ||
    lazy.packages.length === 0 ||
    !lazy.packages.every((name): name is string => typeof name === 'string' && name !== '') ||
    typeof lazy.reason !== 'string' ||
    lazy.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "lazyPackages" must be { "packages": [<names>], "reason": "<why>" } with at least one name',
    )
  }
  const sources = json.lazySources
  if (
    !isRecord(sources) ||
    !Array.isArray(sources.files) ||
    sources.files.length === 0 ||
    !sources.files.every((file): file is string => typeof file === 'string' && file !== '') ||
    typeof sources.reason !== 'string' ||
    sources.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "lazySources" must be { "files": [<paths from the root>], "reason": "<why>" } with at least one path',
    )
  }
  const startup = json.startup
  if (
    !isRecord(startup) ||
    typeof startup.ms !== 'number' ||
    !Number.isFinite(startup.ms) ||
    startup.ms <= 0 ||
    typeof startup.reason !== 'string' ||
    startup.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "startup" must be { "ms": <a positive number>, "reason": "<why>" }',
    )
  }
  const chunks = json.lazyChunks
  if (
    !isRecord(chunks) ||
    !Number.isInteger(chunks.min) ||
    !Number.isInteger(chunks.max) ||
    typeof chunks.min !== 'number' ||
    typeof chunks.max !== 'number' ||
    chunks.min < 0 ||
    chunks.max < chunks.min ||
    typeof chunks.reason !== 'string' ||
    chunks.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "lazyChunks" must be { "min": <an integer from 0>, "max": <an integer from min>, "reason": "<why>" }',
    )
  }
  const main = readCeiling(json.main, 'main')
  const total = readCeiling(json.total, 'total')
  return {
    main,
    total,
    adminEntry: readCeiling(json.adminEntry, 'adminEntry'),
    admin: readCeiling(json.admin, 'admin'),
    startup: { ms: startup.ms, reason: startup.reason },
    lazyPackages: { packages: lazy.packages, reason: lazy.reason },
    lazySources: { files: sources.files, reason: sources.reason },
    lazyChunks: { min: chunks.min, max: chunks.max, reason: chunks.reason },
  }
}

export interface ModuleSize {
  readonly file: string
  readonly bytes: number
  readonly gzipBytes: number
  readonly read?: 'published' | 'preview' | undefined
  readonly startup: boolean
  readonly packages: readonly string[]
  readonly sources: readonly string[]
  readonly imports: readonly string[]
}

export interface Measurement {
  readonly main: string
  readonly modules: readonly ModuleSize[]
  readonly cycles: readonly (readonly string[])[]
  readonly startupGzipBytes: number
  readonly totalGzipBytes: number
}

export function gzipBytes(content: Uint8Array): number {
  return gzipSync(content).length
}

export function packageOfSource(source: string): string | null {
  const marker = 'node_modules/'
  const at = source.lastIndexOf(marker)
  if (at === -1) return null
  const [first, second] = source.slice(at + marker.length).split('/')
  if (first === undefined || first === '') return null
  return first.startsWith('@') && second !== undefined ? `${first}/${second}` : first
}

function moduleFiles(directory: string, base = directory): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : moduleFiles(path, base)
    return /\.m?js$/.test(entry.name) ? [relative(base, path).split('\\').join('/')] : []
  })
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

const READERS = [
  'rpc/methods',
  'db/reads',
  'db/indexed',
  'ops/read-handlers',
  'ops/get-entry',
  'ops/resolve',
  'ops/describe-site',
  'ops/list-entries',
  'ops/search',
].map((name) => '/server/src/' + name + '.ts')
const PREVIEW = '/server/src/ops/candidate.ts'

function sourcesOf(path: string, reads: Set<string>): string[] {
  if (!existsSync(`${path}.map`)) return []
  const map = readJson(`${path}.map`)
  const sources = isRecord(map) && Array.isArray(map.sources) ? map.sources : []
  const contents = isRecord(map) && Array.isArray(map.sourcesContent) ? map.sourcesContent : []
  for (const [i, source] of sources.entries()) {
    if (typeof source !== 'string' || !READERS.some((file) => source.endsWith(file))) continue
    const text: unknown = contents[i]
    if (typeof text !== 'string')
      throw new Error(`Missing source text for ${source} in ${path}.map`)
    new Visitor({
      ImportExpression({ source: node }) {
        const name =
          node.type === 'Literal'
            ? node.value
            : node.type === 'TemplateLiteral' && node.expressions.length === 0
              ? node.quasis[0]?.value.cooked
              : null
        if (typeof name === 'string' && name.startsWith('.') && name.endsWith('.ts'))
          reads.add(resolve(dirname(path), dirname(source), name).split('\\').join('/'))
      },
    }).visit(parseSync(source, text).program)
  }
  return sources.filter((source): source is string => typeof source === 'string')
}

function packagesIn(sources: readonly string[]): string[] {
  const names = new Set<string>()
  for (const source of sources) {
    const name = packageOfSource(source)
    if (name !== null) names.add(name)
  }
  return [...names].sort()
}

function ownSourcesIn(path: string, sources: readonly string[]): string[] {
  return sources
    .filter((source) => packageOfSource(source) === null)
    .map((source) => resolve(dirname(path), source).split('\\').join('/'))
    .sort()
}

function graphOf(directory: string) {
  const manifestPath = join(directory, '.vite', 'manifest.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`${manifestPath} does not exist: the build must write its Vite manifest`)
  }
  const manifest = readJson(manifestPath)
  const chunks = isRecord(manifest) ? Object.values(manifest).filter(isRecord) : []
  const byKey = new Map(Object.entries(isRecord(manifest) ? manifest : {}))
  const importsOf = (file: string): string[] => {
    const chunk = chunks.find((entry) => entry.file === file)
    const keys = chunk !== undefined && Array.isArray(chunk.imports) ? chunk.imports : []
    return keys
      .map((key) => byKey.get(String(key)))
      .flatMap((entry) => (isRecord(entry) && typeof entry.file === 'string' ? [entry.file] : []))
      .sort()
  }
  const closure = (roots: string[]) => {
    const files = new Set<string>()
    const pending: unknown[] = roots.map((root) => {
      const entry = chunks.find((chunk) => chunk.file === root)
      if (entry === undefined) throw new Error(`the Vite manifest has no chunk for ${root}`)
      return entry
    })
    for (let chunk = pending.pop(); chunk !== undefined; chunk = pending.pop()) {
      if (!isRecord(chunk) || typeof chunk.file !== 'string' || files.has(chunk.file)) continue
      files.add(chunk.file)
      if (Array.isArray(chunk.imports)) {
        for (const key of chunk.imports) pending.push(byKey.get(String(key)))
      }
    }
    return files
  }
  return { closure, importsOf }
}

export function measureBuild(directory: string, requireReaders = false): Measurement {
  const config = readJson(join(directory, 'wrangler.json'))
  const main = isRecord(config) && typeof config.main === 'string' ? config.main : undefined
  if (main === undefined) throw new Error(`${directory}/wrangler.json has no "main"`)
  const { closure, importsOf } = graphOf(directory)
  const startup = closure([main])
  const roots = new Set<string>()
  const modules = moduleFiles(directory)
    .sort()
    .map((file): ModuleSize => {
      const path = join(directory, file)
      const content = readFileSync(path)
      const sources = sourcesOf(path, roots)
      return {
        file,
        bytes: content.length,
        gzipBytes: gzipBytes(content),
        startup: startup.has(file),
        packages: packagesIn(sources),
        sources: ownSourcesIn(path, sources),
        imports: importsOf(file),
      }
    })
  if (!modules.some((module) => module.file === main)) {
    throw new Error(`the main module ${main} is not among the files of ${directory}`)
  }
  if (requireReaders) {
    for (const file of READERS) {
      if (!modules.some((m) => m.sources.some((source) => source.endsWith(file))))
        throw new Error(`Missing RPC reader ${file} in the source maps`)
    }
  }
  const reachable = (preview: boolean) =>
    closure(
      modules
        .filter(
          (m) =>
            !m.startup &&
            m.sources.some((source) => roots.has(source) && source.endsWith(PREVIEW) === preview),
        )
        .map((m) => m.file),
    )
  const published = reachable(false)
  const previews = reachable(true)
  const sum = (selected: readonly ModuleSize[]) =>
    selected.reduce((total, module) => total + module.gzipBytes, 0)
  return {
    main,
    cycles: chunkCycles(modules),
    modules: modules.map((m) => ({
      ...m,
      read: published.has(m.file) ? 'published' : previews.has(m.file) ? 'preview' : undefined,
    })),
    startupGzipBytes: sum(modules.filter((module) => module.startup)),
    totalGzipBytes: sum(modules),
  }
}

export interface AdminMeasurement {
  readonly entryGzipBytes: number
  readonly totalGzipBytes: number
}

export function measureAdmin(directory: string): AdminMeasurement {
  const html = readFileSync(join(directory, 'index.html'), 'utf8')
  const files = readdirSync(join(directory, 'assets'), {
    encoding: 'utf8',
    recursive: true,
  }).filter((name) => /\.(?:js|css)$/.test(name))
  const sum = (names: readonly string[]) =>
    names.reduce(
      (total, name) => total + gzipBytes(readFileSync(join(directory, 'assets', name))),
      0,
    )
  const entry = files.filter((name) => html.includes(`/assets/${name}"`))
  if (entry.length === 0) throw new Error(`${directory}/index.html loads none of its assets`)
  return { entryGzipBytes: sum(entry), totalGzipBytes: sum(files) }
}

export interface Violation {
  readonly rule:
    | 'main-ceiling'
    | 'total-ceiling'
    | 'admin-entry-ceiling'
    | 'admin-ceiling'
    | 'read-imports-write'
    | 'not-lazy'
    | 'no-lazy-chunk'
    | 'warm-write-ceiling'
    | 'startup-ceiling'
    | 'chunk-cycle'
    | 'lazy-chunk-count'
    | 'rebuild-lookups'
    | 'rebuild-cycle'
    | 'rebuild-chunks'
  readonly message: string
}

function kib(bytes: number): string {
  return `${(bytes / KIB).toFixed(2)} KiB`
}

function overCeiling(
  rule: Violation['rule'],
  what: string,
  bytes: number,
  ceiling: Ceiling,
): Violation[] {
  if (bytes <= ceiling.gzipKiB * KIB) return []
  return [
    {
      rule,
      message: `${what} is ${kib(bytes)} gzipped, over the ceiling of ${ceiling.gzipKiB} KiB in budgets.json. ${ceiling.reason} Make the build smaller; raising a ceiling says why in its reason.`,
    },
  ]
}

export function checkAdmin(measurement: AdminMeasurement, budgets: Budgets): Violation[] {
  return [
    ...overCeiling(
      'admin-entry-ceiling',
      'what the admin loads before its first screen',
      measurement.entryGzipBytes,
      budgets.adminEntry,
    ),
    ...overCeiling('admin-ceiling', 'the whole admin', measurement.totalGzipBytes, budgets.admin),
  ]
}

export function chunkCycles(modules: readonly ModuleSize[]): string[][] {
  const importsOf = new Map(modules.map((module) => [module.file, module.imports]))
  const order = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const cycles: string[][] = []
  const visit = (file: string): void => {
    order.set(file, order.size)
    low.set(file, order.get(file) ?? 0)
    stack.push(file)
    for (const next of importsOf.get(file) ?? []) {
      if (!importsOf.has(next)) continue
      if (!order.has(next)) {
        visit(next)
        low.set(file, Math.min(low.get(file) ?? 0, low.get(next) ?? 0))
      } else if (stack.includes(next)) {
        low.set(file, Math.min(low.get(file) ?? 0, order.get(next) ?? 0))
      }
    }
    if (low.get(file) !== order.get(file)) return
    const component: string[] = []
    for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
      component.push(top)
      if (top === file) break
    }
    if (component.length > 1 || (importsOf.get(file) ?? []).includes(file)) {
      cycles.push(component.sort())
    }
  }
  for (const module of [...modules].sort((a, b) => a.file.localeCompare(b.file))) {
    if (!order.has(module.file)) visit(module.file)
  }
  return cycles.sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''))
}

export function checkBudgets(measurement: Measurement, budgets: Budgets): Violation[] {
  const violations = [
    ...overCeiling(
      'main-ceiling',
      `the main module and what it imports at startup`,
      measurement.startupGzipBytes,
      budgets.main,
    ),
    ...overCeiling(
      'total-ceiling',
      'all the modules together',
      measurement.totalGzipBytes,
      budgets.total,
    ),
  ]

  for (const m of measurement.modules) {
    if (!m.read) continue
    const heavy =
      m.packages.find(
        (name) =>
          budgets.lazyPackages.packages.includes(name) &&
          !(
            name === '@cfworker/json-schema' &&
            m.read === 'preview' &&
            m.sources.some((s) => s.endsWith(PREVIEW))
          ),
      ) ??
      m.sources.find((source) =>
        /\/server\/src\/(?:mcp\/endpoint|ops\/(?:index|publish|create-draft|update-draft|trash|grants|menus|blocks|block-types|move|unpublish|schedule-unpublish)|db\/writes|http\/gateway|oauth\/grants)\.ts$/.test(
          source,
        ),
      )
    if (heavy)
      violations.push({
        rule: 'read-imports-write',
        message: `An RPC read loads ${heavy} through ${m.file}.`,
      })
  }
  for (const cycle of measurement.cycles) {
    violations.push({
      rule: 'chunk-cycle',
      message: `The chunks ${cycle.join(', ')} import each other: whichever an isolate loads first is evaluated before the others have set what it reads, and the Worker answers 500 or a handler is undefined. Group the lazy chunks with hollwareChunks() of hollware/vite, which merges none into a cycle.`,
    })
  }
  const lazyCount = measurement.modules.filter((module) => !module.startup).length
  const { min, max } = budgets.lazyChunks
  if (lazyCount < min || lazyCount > max) {
    violations.push({
      rule: 'lazy-chunk-count',
      message: `The Worker has ${lazyCount} lazy chunks, outside the ${min} to ${max} of lazyChunks in budgets.json. ${budgets.lazyChunks.reason}`,
    })
  }
  const withMaps = measurement.modules.some((module) => module.packages.length > 0)
  for (const name of budgets.lazyPackages.packages) {
    const inStartup = measurement.modules.filter(
      (module) => module.startup && module.packages.includes(name),
    )
    if (inStartup.length > 0) {
      violations.push({
        rule: 'not-lazy',
        message: `${name} is in the startup modules (${inStartup.map((module) => module.file).join(', ')}), so every cold start evaluates it. ${budgets.lazyPackages.reason}`,
      })
    } else if (!measurement.modules.some((module) => module.packages.includes(name))) {
      violations.push({
        rule: 'no-lazy-chunk',
        message: withMaps
          ? `${name} is in no module of the build, so nothing shows that it stays lazy: if it left the Worker, remove it from lazyPackages in budgets.json`
          : `the build has no source maps, so ${name} cannot be placed: build with --sourcemap hidden`,
      })
    }
  }
  for (const file of budgets.lazySources.files) {
    const holds = (module: ModuleSize) =>
      module.sources.some((source) => source.endsWith(`/${file}`))
    const inStartup = measurement.modules.filter((module) => module.startup && holds(module))
    if (inStartup.length > 0) {
      violations.push({
        rule: 'not-lazy',
        message: `${file} is in the startup modules (${inStartup.map((module) => module.file).join(', ')}), so every cold start evaluates it. ${budgets.lazySources.reason}`,
      })
    } else if (!measurement.modules.some(holds)) {
      violations.push({
        rule: 'no-lazy-chunk',
        message: withMaps
          ? `${file} is in no module of the build, so nothing shows that it stays lazy: if it left the Worker, remove it from lazySources in budgets.json`
          : `the build has no source maps, so ${file} cannot be placed: build with --sourcemap hidden`,
      })
    }
  }
  return violations
}

export function checkStartup(samples: readonly number[], budgets: Budgets): Violation[] {
  const ms = median(samples)
  if (ms <= budgets.startup.ms) return []
  return [
    {
      rule: 'startup-ceiling',
      message: `startup takes ${ms.toFixed(1)} ms, the median of ${samples.length} runs of wrangler check startup, over the ceiling of ${budgets.startup.ms} ms in budgets.json. ${budgets.startup.reason} Evaluate less when the Worker loads; raising the ceiling says why in its reason.`,
    },
  ]
}

export function checkRun(
  measurement: Measurement,
  startup: readonly number[] | null,
  budgets: Budgets,
): Violation[] {
  return [
    ...checkBudgets(measurement, budgets),
    ...(startup === null ? [] : checkStartup(startup, budgets)),
  ]
}

export function median(samples: readonly number[]): number {
  if (samples.length === 0) throw new RangeError('the median of nothing')
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const high = sorted[middle]
  const low = sorted[middle - 1]
  if (high === undefined) throw new RangeError('the median of nothing')
  return sorted.length % 2 === 1 || low === undefined ? high : (low + high) / 2
}

export function parseStartupActive(output: string): number {
  const match = /Active:\s+([\d.]+) ms/.exec(output)
  const active = match?.[1] === undefined ? Number.NaN : Number(match[1])
  if (!Number.isFinite(active)) {
    throw new Error(`wrangler check startup printed no "Active: <n> ms" line:\n${output}`)
  }
  return active
}

const RUNS = 5

function measureStartup(root: string, workerDirectory: string, env: NodeJS.ProcessEnv): number[] {
  const samples: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const result = spawnSync(
      join(root, 'node_modules/.bin/wrangler'),
      ['check', 'startup', '-c', 'wrangler.json', '--outfile', `startup-${run}.cpuprofile`],
      { cwd: workerDirectory, env, encoding: 'utf8', timeout: 120_000 },
    )
    if (result.status !== 0) {
      throw new Error(
        `wrangler check startup failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`,
      )
    }
    samples.push(parseStartupActive(result.stdout))
  }
  return samples
}

const COLD_RUNS = 3
const WARM_WRITES = 10
const FLOOR_REQUESTS = 5

export interface WriteCost {
  readonly fixture: string
  readonly cold: number
  readonly warm: number
  readonly warmMax: number
  readonly floor: number
}

const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': '2026-07-28',
  'mcp-method': 'tools/call',
  'mcp-name': 'create_draft',
}

interface SeedStatement {
  bind(...values: unknown[]): SeedStatement
}
interface SeedDatabase {
  prepare(sql: string): SeedStatement
  batch(statements: SeedStatement[]): Promise<unknown>
}

async function measureWrites(root: string, workerDirectory: string): Promise<WriteCost> {
  const { createTestHarness } = await import('wrangler')
  const origin = 'http://localhost'
  const fixturePath = join(root, 'tests/fixtures/content/bench/long-post.md')
  const post = readFileSync(fixturePath, 'utf8')
  const cold: number[] = []
  const warm: number[] = []
  const floor: number[] = []
  for (let run = 0; run < COLD_RUNS; run++) {
    const server = createTestHarness({
      workers: [
        {
          configPath: join(workerDirectory, 'wrangler.json'),
          vars: { HOLLWARE_PUBLIC_URL: origin },
        },
      ],
    })
    try {
      await server.listen()
      await server.getWorker().applyD1Migrations('DB')
      const { DB } = await server.getWorker<{ DB: SeedDatabase }>().getEnv()
      const now = new Date().toISOString()
      const owner = newId('usr')
      const token = generatePersonalToken()
      await DB.batch([
        DB.prepare('INSERT INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)').bind(
          'playground',
          now,
        ),
        DB.prepare(
          "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Owner', 'owner', ?2, ?2)",
        ).bind(owner, now),
        DB.prepare(
          "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, 'playground', ?2, 'owner', ?3, ?3)",
        ).bind(newId('mbr'), owner, now),
        DB.prepare(
          "INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, created_at, updated_at) VALUES (?1, 'playground', ?2, 'budget', ?3, ?4, ?5, ?5)",
        ).bind(
          newId('tok'),
          owner,
          await hashPersonalToken(token),
          JSON.stringify(['content:read', 'content:write', 'content:publish', 'schema:admin']),
          now,
        ),
      ])

      const write = async (n: number): Promise<number> => {
        const markdown = post.replace(
          'translationGroup: long-post\n',
          `translationGroup: long-post-${n}\n`,
        )
        if (markdown === post) {
          throw new Error('the fixture has no "translationGroup: long-post" line')
        }
        const started = performance.now()
        const response = await server.fetch(`${origin}/mcp`, {
          method: 'POST',
          headers: { ...MCP_HEADERS, authorization: `Bearer ${token}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'create_draft',
              arguments: { collection: 'blog', locale: 'en', slug: `long-post-${n}`, markdown },
              _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': { name: 'check-budgets', version: '0.0.0' },
                'io.modelcontextprotocol/clientCapabilities': {},
              },
            },
          }),
        })
        const text = await response.text()
        const elapsed = performance.now() - started
        if (response.status !== 200 || !text.includes('"outcome":"saved"')) {
          throw new Error(`create_draft was not saved (${response.status}): ${text.slice(0, 300)}`)
        }
        return elapsed
      }

      cold.push(await write(0))
      for (let n = 1; n <= WARM_WRITES; n++) warm.push(await write(n))
      for (let n = 0; n < FLOOR_REQUESTS; n++) {
        const started = performance.now()
        const response = await server.fetch(`${origin}/health`)
        await response.text()
        floor.push(performance.now() - started)
      }
    } finally {
      await server.close()
    }
  }
  return {
    fixture: relative(root, fixturePath),
    cold: median(cold),
    warm: median(warm),
    warmMax: Math.max(...warm),
    floor: median(floor),
  }
}

export function findWorkerDirectory(outDir: string): string {
  const found = readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(outDir, entry.name, 'wrangler.json')))
    .map((entry) => join(outDir, entry.name))
  const [only, ...others] = found
  if (only === undefined || others.length > 0) {
    throw new Error(`expected one Worker in the build at ${outDir}, found ${found.length}`)
  }
  return only
}

export interface Rebuild {
  readonly label: string
  readonly asked: readonly (readonly string[])[]
  readonly modules: number
  readonly measurement: Measurement
}

const lazyCount = (measurement: Measurement): number =>
  measurement.modules.filter((module) => !module.startup).length

export function checkRebuild(builds: readonly Rebuild[]): Violation[] {
  const violations: Violation[] = []
  for (const build of builds) {
    const asked = build.asked.flat()
    const times = new Map<string, number>()
    for (const id of asked) times.set(id, (times.get(id) ?? 0) + 1)
    const most = Math.max(0, ...times.values())
    if (asked.length === 0 || most > 1 || asked.length > build.modules) {
      violations.push({
        rule: 'rebuild-lookups',
        message: `The ${build.label} of the playground through one vite.config asked rolldown ${asked.length} times about ${times.size} of its ${build.modules} modules, about one module ${most} times, through ${build.asked.length} context objects, through hollwareChunks() of hollware/vite, which looks up each module of a build once, when it plans the graph of the first module named, and answers the rest of the build from that plan: more makes a build quadratic in its modules, and none means the build never named a lazy module.`,
      })
    }
    for (const cycle of build.measurement.cycles) {
      violations.push({
        rule: 'rebuild-cycle',
        message: `The ${build.label} of the playground through one vite.config has the chunks ${cycle.join(', ')}, which import each other: hollwareChunks() of hollware/vite planned it with the graph of an earlier build.`,
      })
    }
  }
  const counts = builds.map((build) => lazyCount(build.measurement))
  if (new Set(counts).size > 1) {
    violations.push({
      rule: 'rebuild-chunks',
      message: `Builds of the playground through one vite.config made ${counts.join(', ')} lazy chunks of one graph: hollwareChunks() of hollware/vite carried a plan from one build into the next.`,
    })
  }
  return violations
}

function isNamedGroup(value: unknown): value is Record<string, unknown> & { name: Function } {
  return isRecord(value) && typeof value.name === 'function'
}

interface Watcher {
  close(): Promise<void>
}

function isWatcher(value: unknown): value is Watcher {
  return isRecord(value) && typeof value.close === 'function'
}

interface Lookups {
  readonly contexts: Map<object, string[]>
  modules: number
}

interface Waiter {
  readonly done: (lookups: Lookups) => void
  readonly fail: (error: unknown) => void
}

interface ModuleIds {
  getModuleIds(): Iterable<string>
}

const WATCH_TIMEOUT_MS = 300_000
const TRIGGER_INTERVAL_MS = 1_000

export async function whenWritten<T>(
  writing: Promise<T>,
  start: () => Promise<unknown>,
  failed: (error: unknown) => void,
): Promise<T> {
  const starting = start()
  starting.catch(failed)
  const [written] = await Promise.all([writing, starting])
  return written
}

function workerOf<T extends { readonly config: { readonly consumer: string } }>(
  environments: Readonly<Record<string, T>>,
): T {
  const worker = Object.values(environments).find(
    (environment) => environment.config.consumer === 'server',
  )
  if (worker === undefined) throw new Error('the playground builds no Worker environment')
  return worker
}

function lazyGroupOf(output: unknown): Record<string, unknown> & { name: Function } {
  const splitting = isRecord(output) ? output.codeSplitting : undefined
  const groups = isRecord(splitting) && Array.isArray(splitting.groups) ? splitting.groups : []
  const lazy: unknown = groups.find(isNamedGroup)
  if (!isNamedGroup(lazy))
    throw new Error('the Worker of the playground names no codeSplitting group with a function')
  return lazy
}

async function rebuildPlayground(root: string, outDir: string): Promise<Rebuild[]> {
  const playground = join(root, 'apps/playground')
  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(playground, 'vite.config.ts'),
    playground,
    'silent',
  )
  if (loaded === null) throw new Error(`${playground}/vite.config.ts did not load`)
  const wrappedGroups = new WeakSet<object>()
  const wrapped = new WeakSet<object>()
  let current: Lookups = { contexts: new Map(), modules: 0 }
  const lookupsOf = (graph: object): string[] => {
    const known = current.contexts.get(graph)
    if (known !== undefined) return known
    const fresh: string[] = []
    current.contexts.set(graph, fresh)
    return fresh
  }
  const instrument = (lazy: Record<string, unknown> & { name: Function }) => {
    if (wrappedGroups.has(lazy)) return
    wrappedGroups.add(lazy)
    const name = lazy.name
    lazy.name = (id: unknown, graph: unknown): unknown => {
      if (isRecord(graph)) {
        lookupsOf(graph)
        if (!wrapped.has(graph)) {
          wrapped.add(graph)
          const lookup: unknown = graph.getModuleInfo
          graph.getModuleInfo = (module: string): unknown => {
            lookupsOf(graph).push(module)
            return typeof lookup === 'function' ? Reflect.apply(lookup, graph, [module]) : null
          }
        }
      }
      return Reflect.apply(name, lazy, [id, graph])
    }
  }
  mkdirSync(outDir, { recursive: true })
  const trigger = join(realpathSync(outDir), 'trigger.txt')
  writeFileSync(trigger, '0')
  let waiter: Waiter | undefined
  let starts = 0
  let watching = false
  const boundaries = {
    name: 'check-budgets-builds',
    applyToEnvironment: (environment: { config: { consumer: string } }) =>
      environment.config.consumer === 'server',
    buildStart(this: { addWatchFile: (path: string) => void }) {
      if (watching) this.addWatchFile(trigger)
      starts += 1
      current = { contexts: new Map(), modules: 0 }
    },
    buildEnd(this: ModuleIds, error?: Error) {
      current.modules = [...this.getModuleIds()].length
      if (error !== undefined) waiter?.fail(error)
    },
    renderError(error: Error) {
      waiter?.fail(error)
    },
    writeBundle() {
      waiter?.done(current)
    },
  }
  const configOf = (directory: string, watch: boolean) => ({
    ...loaded.config,
    root: playground,
    configFile: false as const,
    logLevel: 'silent' as const,
    plugins: [...(loaded.config.plugins ?? []), boundaries],
    build: {
      ...loaded.config.build,
      outDir: directory,
      manifest: true,
      sourcemap: 'hidden' as const,
      ...(watch ? { watch: {} } : {}),
    },
  })
  const measured = (label: string, directory: string, lookups: Lookups): Rebuild => ({
    label,
    asked: [...lookups.contexts.values()],
    modules: lookups.modules,
    measurement: measureBuild(findWorkerDirectory(directory)),
  })
  const builds: Rebuild[] = []
  const app = join(outDir, 'app')
  const once = await createBuilder(configOf(app, false), null)
  instrument(lazyGroupOf(workerOf(once.environments).config.build.rolldownOptions?.output))
  await once.buildApp()
  builds.push(measured('build', app, current))
  const watched = join(outDir, 'watch')
  watching = true
  const builder = await createBuilder(configOf(watched, true), null)
  const worker = workerOf(builder.environments)
  instrument(lazyGroupOf(worker.config.build.rolldownOptions?.output))
  const written = async (label: string, what: string, start: () => Promise<unknown>) => {
    const writing = new Promise<Rebuild>((done, fail) => {
      const timer = setTimeout(() => {
        waiter = undefined
        fail(
          new Error(
            `the watched build of the playground did not write ${what} in ${WATCH_TIMEOUT_MS} ms`,
          ),
        )
      }, WATCH_TIMEOUT_MS)
      waiter = {
        done: (lookups) => {
          clearTimeout(timer)
          waiter = undefined
          try {
            done(measured(label, watched, lookups))
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)))
          }
        },
        fail: (error) => {
          clearTimeout(timer)
          waiter = undefined
          fail(error instanceof Error ? error : new Error(String(error)))
        },
      }
    })
    return await whenWritten(writing, start, (error) => waiter?.fail(error))
  }
  let watcher: Watcher | undefined
  try {
    const first = await written('watched build', 'its first build', async () => {
      const started: unknown = await builder.build(worker)
      if (!isWatcher(started)) throw new Error('vite build with build.watch returned no watcher')
      watcher = started
    })
    builds.push(first)
    const rebuilt = await written('rebuild', `a rebuild after ${trigger} changed`, async () => {
      const before = starts
      for (let change = 1; starts === before && waiter !== undefined; change += 1) {
        writeFileSync(trigger, String(change))
        await new Promise((done) => setTimeout(done, TRIGGER_INTERVAL_MS))
      }
    })
    builds.push(rebuilt)
  } finally {
    await watcher?.close()
  }
  return builds
}

async function withoutMetrics<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.WRANGLER_SEND_METRICS
  process.env.WRANGLER_SEND_METRICS = 'false'
  try {
    return await run()
  } finally {
    if (before === undefined) delete process.env.WRANGLER_SEND_METRICS
    else process.env.WRANGLER_SEND_METRICS = before
  }
}

function buildPlayground(root: string, outDir: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(
    join(root, 'node_modules/.bin/vp'),
    ['build', '--sourcemap', 'hidden', '--manifest', '--outDir', outDir],
    { cwd: join(root, 'apps/playground'), env, encoding: 'utf8', timeout: 300_000 },
  )
  if (result.status !== 0) {
    throw new Error(
      `vp build failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`,
    )
  }
  return findWorkerDirectory(outDir)
}

function buildAdmin(root: string, outDir: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(
    join(root, 'node_modules/.bin/vp'),
    ['build', '--config', 'vite.app.config.ts', '--outDir', outDir],
    { cwd: join(root, 'packages/admin'), env, encoding: 'utf8', timeout: 300_000 },
  )
  if (result.status !== 0) {
    throw new Error(
      `vp build of the admin failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`,
    )
  }
  return outDir
}

function report(measurement: Measurement, budgets: Budgets): string {
  const width = Math.max(...measurement.modules.map((module) => module.file.length))
  const lines = measurement.modules.map(
    (module) =>
      `  ${module.file.padEnd(width)}  ${String(module.bytes).padStart(9)} B  ${kib(module.gzipBytes).padStart(11)}  ${module.startup ? 'startup' : 'lazy'}`,
  )
  return [
    `Modules of the built Worker (gzipped one by one):`,
    ...lines,
    '',
    `  main module and startup imports  ${kib(measurement.startupGzipBytes)}  (ceiling ${budgets.main.gzipKiB} KiB)`,
    `  all modules together             ${kib(measurement.totalGzipBytes)}  (ceiling ${budgets.total.gzipKiB} KiB)`,
  ].join('\n')
}

export const USAGE = [
  'Usage: node scripts/check-budgets.ts [--sizes-only]',
  '',
  "Builds the playground's Worker and the admin and checks them against budgets.json, then builds the playground three times through one vite.config, the third a rebuild of vite build --watch.",
  '',
  '  --sizes-only  check the sizes and the chunks of one build: no startup time, no write cost and no rebuilds',
  '  --help        print this',
].join('\n')

export function parseArguments(argv: readonly string[]): { sizesOnly: boolean } | 'help' | null {
  if (argv.includes('--help')) return 'help'
  if (argv.some((argument) => argument !== '--sizes-only')) return null
  return { sizesOnly: argv.includes('--sizes-only') }
}

export async function main(root: string, argv: readonly string[]): Promise<number> {
  const parsed = parseArguments(argv)
  if (parsed === 'help') {
    console.log(USAGE)
    return 0
  }
  if (parsed === null) {
    console.error(USAGE)
    return 2
  }
  const { sizesOnly } = parsed
  const budgets = parseBudgets(readFileSync(join(root, 'budgets.json'), 'utf8'))
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  const outDir = mkdtempSync(join(tmpdir(), 'check-budgets-'))
  try {
    const workerDirectory = buildPlayground(root, outDir, env)
    const measurement = measureBuild(workerDirectory, true)
    const startup = sizesOnly ? null : measureStartup(root, workerDirectory, env)
    const admin = measureAdmin(buildAdmin(root, join(outDir, 'admin'), env))
    const rebuilt = sizesOnly
      ? []
      : await withoutMetrics(() => rebuildPlayground(root, join(outDir, 'rebuilds')))
    const ofWorker = checkRun(measurement, startup, budgets)
    const violations = [...ofWorker, ...checkRebuild(rebuilt), ...checkAdmin(admin, budgets)]
    console.log(report(measurement, budgets))
    console.log(
      `  admin: ${kib(admin.entryGzipBytes)} before its first screen (ceiling ${budgets.adminEntry.gzipKiB} KiB), ${kib(admin.totalGzipBytes)} in all (ceiling ${budgets.admin.gzipKiB} KiB)`,
    )
    if (ofWorker.every((violation) => violation.rule === 'startup-ceiling')) {
      const lazy = measurement.modules.filter((module) => !module.startup).length
      console.log(
        `  ${budgets.lazyPackages.packages.join(' and ')} and ${budgets.lazySources.files.length} sources of Hollware sit in ${lazy} lazy chunks, none in the startup modules`,
      )
    }
    for (const build of rebuilt) {
      console.log(
        `  ${build.label} through one vite.config: ${new Set(build.asked.flat()).size} of ${build.modules} modules looked up ${build.asked.flat().length} times through ${build.asked.length} context objects, ${lazyCount(build.measurement)} lazy chunks`,
      )
    }
    if (startup !== null) {
      console.log(
        `\nStartup, active time of \`wrangler check startup\`, ${RUNS} runs: median ${median(startup).toFixed(1)} ms (${startup.map((ms) => ms.toFixed(1)).join(', ')}) (ceiling ${budgets.startup.ms} ms)`,
      )
    }
    for (const violation of violations)
      console.error(`FAIL ${violation.rule}: ${violation.message}`)

    if (!sizesOnly) {
      const cost = await measureWrites(root, workerDirectory)
      console.log(
        [
          `Write of ${cost.fixture} (2,027 words), create_draft through the built Worker, local D1:`,
          `  cold  ${cost.cold.toFixed(1)} ms  (the first request of a fresh Worker, median of ${COLD_RUNS})`,
          `  warm  ${cost.warm.toFixed(1)} ms  (median of ${COLD_RUNS * WARM_WRITES}, slowest ${cost.warmMax.toFixed(1)} ms)`,
          `  floor ${cost.floor.toFixed(1)} ms  (GET /health, median of ${COLD_RUNS * FLOOR_REQUESTS}: what a request costs through the harness)`,
          '  Request time seen from outside, an upper bound of the CPU time of the write; no ceiling: `vp run bench` holds the CPU of the pipeline.',
        ].join('\n'),
      )
    }
    return violations.length === 0 ? 0 : 1
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

const invoked = process.argv[1]
if (invoked !== undefined && pathToFileURL(resolve(invoked)).href === import.meta.url) {
  main(resolve(import.meta.dirname, '..'), process.argv.slice(2)).then(
    (code) => {
      process.exit(code)
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    },
  )
}
