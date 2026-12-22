import { minifySync, parseSync, Visitor } from 'vite-plus'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { newId } from '../packages/core/src/ids.ts'
import { lazily } from '../packages/server/src/lazily.ts'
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

export interface EarlyRead {
  readonly file: string
  readonly cycle: readonly string[]
  readonly names: readonly string[]
  readonly statement: string
}

export interface Measurement {
  readonly main: string
  readonly modules: readonly ModuleSize[]
  readonly earlyReads: readonly EarlyRead[]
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
  const codeOf = (file: string) => readFileSync(join(directory, file), 'utf8')
  return {
    main,
    earlyReads: chunkCycles(modules).flatMap((cycle) => earlyReads(cycle, codeOf)),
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

type Node = Record<string, unknown> & { readonly type: string }

const isNode = (value: unknown): value is Node => isRecord(value) && typeof value.type === 'string'

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

function nameOf(value: unknown): string | undefined {
  if (!isNode(value)) return undefined
  if (typeof value.name === 'string') return value.name
  return typeof value.value === 'string' ? value.value : undefined
}

function topLevel(code: string, file: string): Node[] {
  const body: unknown = parseSync(file, code).program.body
  return Array.isArray(body) ? body.filter(isNode) : []
}

function hoistedExports(body: readonly Node[]): Set<string> {
  const functions = new Set(
    body.flatMap((node) =>
      node.type === 'FunctionDeclaration' && nameOf(node.id) !== undefined ? [nameOf(node.id)] : [],
    ),
  )
  const hoisted = new Set<string>()
  for (const node of body) {
    if (node.type !== 'ExportNamedDeclaration' || node.source !== null) continue
    const declared = isNode(node.declaration) ? node.declaration : undefined
    const name = nameOf(declared?.id)
    if (declared?.type === 'FunctionDeclaration' && name !== undefined) hoisted.add(name)
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []
    for (const specifier of specifiers) {
      const local = nameOf(specifier.local)
      const exported = nameOf(specifier.exported)
      if (local !== undefined && exported !== undefined && functions.has(local))
        hoisted.add(exported)
    }
  }
  return hoisted
}

const unwrapped = (value: unknown): unknown =>
  isNode(value) && value.type === 'ParenthesizedExpression' ? unwrapped(value.expression) : value

const DEFERRING = new Set(['setTimeout', 'setInterval', 'queueMicrotask', 'Proxy'])

const DEFERRING_METHODS = new Set(['then', 'catch', 'finally'])

const bodyOf = (fn: unknown): unknown => {
  const one = isNode(fn) && fn.type === 'MethodDefinition' ? fn.value : fn
  return isNode(one) && FUNCTIONS.has(one.type) ? [one.params, one.body] : one
}

const calleeOf = (value: unknown): unknown => {
  const one = unwrapped(value)
  if (!isNode(one) || one.type !== 'SequenceExpression' || !Array.isArray(one.expressions))
    return one
  return calleeOf(one.expressions.at(-1))
}

function patternNames(pattern: unknown): string[] {
  if (!isNode(pattern)) return []
  if (pattern.type === 'Identifier') return typeof pattern.name === 'string' ? [pattern.name] : []
  if (pattern.type === 'AssignmentPattern') return patternNames(pattern.left)
  if (pattern.type === 'RestElement') return patternNames(pattern.argument)
  const parts = pattern.type === 'ArrayPattern' ? pattern.elements : pattern.properties
  if (!['ArrayPattern', 'ObjectPattern'].includes(pattern.type) || !Array.isArray(parts)) return []
  return parts.flatMap((part: unknown) =>
    patternNames(isNode(part) && part.type === 'Property' ? part.value : part),
  )
}

function within(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const one of value) within(one, visit)
    return
  }
  if (!isNode(value)) return
  visit(value)
  if (FUNCTIONS.has(value.type) || value.type === 'MethodDefinition') return
  for (const [key, child] of Object.entries(value)) if (key !== 'type') within(child, visit)
}

interface Bound {
  readonly value: unknown
  readonly scope?: Node
}

interface Static {
  readonly fn?: Node
  readonly outer?: Node
  readonly declared: ReadonlySet<string>
  readonly bindings: ReadonlyMap<string, readonly Bound[]>
  readonly keyed: ReadonlySet<string>
}

interface Entry {
  readonly value: unknown
  readonly frame: Frame
  readonly whole?: boolean
}

interface Frame extends Static {
  readonly parent?: Frame
  readonly file: string
  readonly passed: ReadonlyMap<string, readonly Entry[]>
  readonly argv?: readonly Entry[]
  readonly assigned: Map<string, Entry[]>
}

interface Result {
  readonly entries: readonly Entry[]
  readonly unknown: boolean
}

const NONE: Result = { entries: [], unknown: false }

const UNKNOWN: Result = { entries: [], unknown: true }

const DEPTH = 64

const BINDING = new Set(['=', '??=', '||=', '&&='])

function declaredIn(fn: Node): Set<string> {
  const names = Array.isArray(fn.params) ? fn.params.flatMap(patternNames) : []
  if (fn.type === 'FunctionExpression') names.push(...patternNames(fn.id))
  const body = isNode(fn.body) && Array.isArray(fn.body.body) ? fn.body.body.filter(isNode) : []
  for (const statement of body) {
    if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration')
      names.push(...patternNames(statement.id))
    if (statement.type === 'VariableDeclaration' && Array.isArray(statement.declarations))
      for (const one of statement.declarations.filter(isNode)) names.push(...patternNames(one.id))
  }
  within(fn.body, (node) => {
    if (node.type !== 'VariableDeclaration' || node.kind !== 'var') return
    if (Array.isArray(node.declarations))
      for (const one of node.declarations.filter(isNode)) names.push(...patternNames(one.id))
  })
  return new Set(names)
}

interface Scanned {
  readonly fn?: Node
  readonly outer?: Node
  readonly declared: Set<string>
  readonly bindings: Map<string, Bound[]>
  readonly keyed: Set<string>
}

const statics = new WeakMap<Node, Static>()

function scan(root: unknown): Static {
  const make = (fn?: Node, outer?: Node): Scanned => ({
    fn,
    outer,
    declared: fn === undefined ? new Set() : declaredIn(fn),
    bindings: new Map(),
    keyed: new Set(),
  })
  const module = make()
  const visit = (value: unknown, chain: readonly Scanned[]): void => {
    if (Array.isArray(value)) {
      for (const one of value) visit(one, chain)
      return
    }
    if (!isNode(value)) return
    const here = chain.at(-1) ?? module
    const declaring = (name: string): Scanned =>
      chain.findLast((one) => one.declared.has(name)) ?? module
    const add = (target: Scanned, key: string, bound: unknown) =>
      target.bindings.set(key, [
        ...(target.bindings.get(key) ?? []),
        { value: bound, scope: target === here ? undefined : here.fn },
      ])
    const bind = (target: Scanned, name: string | undefined, bound: unknown) => {
      const one = unwrapped(bound)
      if (name === undefined || !isNode(one)) return
      if (RUNNABLE.has(one.type)) {
        if (!FUNCTIONS.has(one.type)) target.keyed.add(name)
        for (const [key, fn] of runnables(name, one)) add(target, key, fn)
      } else if (BOUND.has(one.type)) add(target, name, one)
    }
    if (value.type === 'FunctionDeclaration' || value.type === 'ClassDeclaration')
      bind(here, nameOf(value.id), value)
    if (value.type === 'VariableDeclarator' && isNode(value.id) && value.id.type === 'Identifier')
      bind(here, nameOf(value.id), value.init)
    if (
      value.type === 'AssignmentExpression' &&
      BINDING.has(String(value.operator)) &&
      isNode(value.left)
    ) {
      const { left } = value
      const name = nameOf(left.type === 'Identifier' ? left : unwrapped(left.object))
      const right = unwrapped(value.right)
      if (left.type === 'Identifier' && name !== undefined) bind(declaring(name), name, right)
      const owner = unwrapped(left.object)
      if (
        left.type === 'MemberExpression' &&
        left.computed !== true &&
        isNode(owner) &&
        owner.type === 'Identifier' &&
        name !== undefined &&
        isNode(right) &&
        CALLABLE.has(right.type)
      )
        add(declaring(name), `${name}.${nameOf(left.property)}`, right)
    }
    if (FUNCTIONS.has(value.type)) {
      const inner = make(value, here.fn)
      statics.set(value, inner)
      visit([value.params, value.body], [...chain, inner])
      return
    }
    for (const [key, child] of Object.entries(value)) if (key !== 'type') visit(child, chain)
  }
  visit(root, [])
  return module
}

const staticOf = (fn: Node): Static => {
  const known = statics.get(fn)
  if (known !== undefined) return known
  scan(fn)
  return statics.get(fn) ?? { declared: new Set(), bindings: new Map(), keyed: new Set() }
}

const framed = (
  known: Static,
  parent: Frame | undefined,
  file: string,
  passed: ReadonlyMap<string, readonly Entry[]> = new Map(),
  argv?: readonly Entry[],
): Frame => ({ ...known, parent, file, passed, argv, assigned: new Map() })

const lexicals = new WeakMap<Frame, Map<Node, Frame>>()

const lexical = (scope: Node | undefined, at: Frame): Frame => {
  if (scope === undefined || scope === at.fn) return at
  const cached = lexicals.get(at) ?? new Map<Node, Frame>()
  lexicals.set(at, cached)
  const known = cached.get(scope)
  if (known !== undefined) return known
  const outer = staticOf(scope)
  const made = framed(outer, lexical(outer.outer, at), at.file)
  cached.set(scope, made)
  return made
}

const returns = new WeakMap<Node, unknown[]>()

function returnsOf(fn: Node): unknown[] {
  const known = returns.get(fn)
  if (known !== undefined) return known
  const values: unknown[] = []
  if (fn.type === 'ArrowFunctionExpression' && fn.expression === true) values.push(fn.body)
  else
    within(fn.body, (node) => {
      if (node.type === 'ReturnStatement' && isNode(node.argument)) values.push(node.argument)
    })
  returns.set(fn, values)
  return values
}

const argsOf = (call: Node): unknown[] => (Array.isArray(call.arguments) ? call.arguments : [])

const ids = new WeakMap<object, number>()

let nextId = 0

const idOf = (value: unknown): number => {
  if (typeof value !== 'object' || value === null) return 0
  const known = ids.get(value)
  if (known !== undefined) return known
  nextId += 1
  ids.set(value, nextId)
  return nextId
}

interface Module {
  readonly file: string
  readonly body: readonly Node[]
  readonly frame: Frame
  readonly imports: ReadonlyMap<string, readonly [string, string]>
  readonly lazy: ReadonlySet<string>
}

interface Scope {
  readonly file: string
  readonly values: ReadonlySet<string>
  readonly calls: ReadonlySet<string>
  readonly moduleOf: (file: string) => Module
  readonly exportsOf: (file: string) => ReadonlyMap<string, unknown>
}

function analyser(scope: Scope, running = false): (root: unknown) => string[] {
  const { file, values, calls, moduleOf, exportsOf } = scope
  const home = moduleOf(file).frame
  const summaries = new Map<string, ReadonlySet<string>>()
  const frames = new Map<string, Frame>()
  const outcomes = new Map<string, Result>()
  const visited = new Set<string>()
  const stack: { readonly key: string; readonly found: Set<string>; tainted: boolean }[] = []
  let depth = 0
  const note = (name: string): void => {
    stack.at(-1)?.found.add(name)
  }
  const once = (key: string, run: () => void): void => {
    const known = summaries.get(key)
    if (known !== undefined) {
      for (const name of known) note(name)
      return
    }
    const at = stack.findIndex((one) => one.key === key)
    for (const one of at === -1 ? [] : stack.slice(at + 1)) one.tainted = true
    if (visited.has(key)) return
    visited.add(key)
    const pending = { key, found: new Set<string>(), tainted: false }
    stack.push(pending)
    try {
      run()
    } finally {
      stack.pop()
    }
    for (const name of pending.found) note(name)
    if (!pending.tainted) summaries.set(key, pending.found)
  }
  const shadowed = (name: string, frame: Frame): boolean => {
    for (let at = frame; at.parent !== undefined; at = at.parent)
      if (at.declared.has(name)) return true
    return false
  }
  const read = (name: string, frame: Frame): void => {
    if (frame.file === file && values.has(name) && !shadowed(name, frame)) note(name)
  }
  const loader = (value: unknown, frame: Frame): boolean => {
    if (!isNode(value) || value.type !== 'CallExpression') return false
    const callee = calleeOf(value.callee)
    const name = isNode(callee) && callee.type === 'Identifier' ? nameOf(callee) : undefined
    return name !== undefined && moduleOf(frame.file).lazy.has(name) && !shadowed(name, frame)
  }
  const merge = (results: readonly Result[]): Result => ({
    entries: results.flatMap((one) => one.entries),
    unknown: results.some((one) => one.unknown),
  })
  const membersOf = (entry: Entry, method: string): Result => {
    const one = unwrapped(entry.value)
    if (!isNode(one)) return UNKNOWN
    if (one.type === 'Identifier') {
      const name = nameOf(one)
      return name === undefined ? UNKNOWN : targetsOf(name, method, entry.frame)
    }
    if (FUNCTIONS.has(one.type)) return { entries: [{ ...entry, whole: true }], unknown: false }
    if (one.type !== 'ObjectExpression' || !Array.isArray(one.properties)) return UNKNOWN
    const parts = one.properties.filter(isNode)
    const hit = parts.findLast(
      (part) => part.type === 'Property' && part.computed !== true && nameOf(part.key) === method,
    )
    if (hit !== undefined)
      return { entries: [{ value: hit.value, frame: entry.frame }], unknown: false }
    return {
      entries: [],
      unknown: parts.some((part) => part.type !== 'Property' || part.computed === true),
    }
  }
  const targetsOf = (name: string, method: string | undefined, frame: Frame): Result => {
    const key = method === undefined ? name : `${name}.${method}`
    const results: Result[] = []
    for (let at: Frame | undefined = frame; at !== undefined; at = at.parent) {
      const top = at.parent === undefined
      if (top && at.file === file) {
        if (calls.has(key) || (method !== undefined && calls.has(name) && !at.keyed.has(name))) {
          note(`${key}()`)
          return NONE
        }
        if (values.has(name)) {
          note(name)
          return NONE
        }
      }
      for (const entry of [...(at.passed.get(name) ?? []), ...(at.assigned.get(name) ?? [])])
        results.push(
          method === undefined ? { entries: [entry], unknown: false } : membersOf(entry, method),
        )
      const own = method === undefined || !at.keyed.has(name) ? (at.bindings.get(name) ?? []) : []
      const members = method === undefined ? [] : (at.bindings.get(key) ?? [])
      const scope = at
      results.push({
        entries: [
          ...own.map((bound) => ({
            value: bound.value,
            frame: lexical(bound.scope, scope),
            whole: method !== undefined,
          })),
          ...members.map((bound) => ({ value: bound.value, frame: lexical(bound.scope, scope) })),
          ...(method === undefined ? [] : (at.assigned.get(key) ?? [])),
        ],
        unknown: false,
      })
      const imported = top ? moduleOf(at.file).imports.get(name) : undefined
      const fn = imported === undefined ? undefined : exportsOf(imported[0]).get(imported[1])
      if (imported !== undefined && fn !== undefined && method === undefined)
        results.push({
          entries: [{ value: fn, frame: moduleOf(imported[0]).frame }],
          unknown: false,
        })
      if (top || at.declared.has(name)) {
        const result = merge(results)
        return result.entries.length === 0 ? UNKNOWN : result
      }
    }
    return UNKNOWN
  }
  const releaseAll = (args: readonly unknown[], frame: Frame): void => {
    for (const arg of args) release(arg, frame)
  }
  const argKey = (arg: unknown, frame: Frame): string => {
    const one = unwrapped(arg)
    const name = isNode(one) && one.type === 'Identifier' ? nameOf(one) : undefined
    for (let at = frame; name !== undefined && at.parent !== undefined; at = at.parent) {
      const [entry] = at.passed.get(name) ?? []
      if (entry !== undefined) return argKey(entry.value, entry.frame)
      if (at.declared.has(name)) break
    }
    return String(idOf(one))
  }
  const enter = (fn: Node, args: readonly unknown[], argFrame: Frame, parent: Frame): Frame => {
    const key = [idOf(fn), ...args.map((arg) => argKey(arg, argFrame)), idOf(parent)].join(':')
    once(`enter:${key}`, () => {
      const spread = args.some((arg) => isNode(arg) && arg.type === 'SpreadElement')
      const given = args.map((value) => ({ value, frame: argFrame }))
      const passed = new Map<string, Entry[]>()
      const params: unknown[] = Array.isArray(fn.params) ? fn.params : []
      if (spread) releaseAll(args, argFrame)
      else
        for (const [index, param] of params.entries()) {
          const simple = isNode(param) && param.type === 'AssignmentPattern' ? param.left : param
          const name = isNode(simple) && simple.type === 'Identifier' ? nameOf(simple) : undefined
          const rest = isNode(param) && param.type === 'RestElement'
          const entry = given[index]
          if (name !== undefined && entry !== undefined) passed.set(name, [entry])
          else releaseAll(args.slice(index, rest ? undefined : index + 1), argFrame)
        }
      const arrow = fn.type === 'ArrowFunctionExpression'
      const frame = framed(staticOf(fn), parent, parent.file, passed, arrow ? undefined : given)
      frames.set(key, frame)
      within(params, (node) => {
        if (node.type === 'AssignmentPattern') walk(node.right, frame)
      })
      walk(fn.body, frame)
    })
    return frames.get(key) ?? parent
  }
  const construct = (made: Node, args: readonly unknown[], argFrame: Frame, frame: Frame) => {
    once(`construct:${[made, ...args, frame].map(idOf).join(':')}`, () => {
      const members = isNode(made.body) && Array.isArray(made.body.body) ? made.body.body : []
      const parts = members.filter(isNode)
      for (const member of parts)
        if (member.type === 'PropertyDefinition' && member.static !== true)
          walk(member.value, frame)
      const builder = parts.find((member) => member.kind === 'constructor')
      if (isNode(builder?.value)) enter(builder.value, args, argFrame, frame)
      else if (isNode(made.superClass)) invoke(made.superClass, args, frame, argFrame)
    })
  }
  const apply = (targets: Result, args: readonly unknown[], argFrame: Frame): Result => {
    if (targets.unknown) releaseAll(args, argFrame)
    const results = targets.entries.map((target) => {
      if (target.whole !== true) return invoke(target.value, args, target.frame, argFrame)
      releaseAll(args, argFrame)
      return invoke(target.value, [], target.frame, target.frame)
    })
    return merge([{ entries: [], unknown: targets.unknown }, ...results])
  }
  const invoke = (
    callee: unknown,
    args: readonly unknown[],
    frame: Frame,
    argFrame: Frame,
  ): Result => {
    if (depth > DEPTH) {
      releaseAll(args, argFrame)
      return UNKNOWN
    }
    const key = `invoke:${[callee, ...args, frame, argFrame].map(idOf).join(':')}`
    depth += 1
    try {
      once(key, () => outcomes.set(key, invoked(callee, args, frame, argFrame)))
    } finally {
      depth -= 1
    }
    return outcomes.get(key) ?? NONE
  }
  const invoked = (
    callee: unknown,
    args: readonly unknown[],
    frame: Frame,
    argFrame: Frame,
  ): Result => {
    const one = calleeOf(callee)
    if (!isNode(one)) return apply(UNKNOWN, args, argFrame)
    if (FUNCTIONS.has(one.type)) {
      const inner = enter(one, args, argFrame, frame)
      return { entries: returnsOf(one).map((value) => ({ value, frame: inner })), unknown: false }
    }
    if (CLASSES.has(one.type)) {
      construct(one, args, argFrame, frame)
      return NONE
    }
    if (loader(one, frame)) {
      invoke(argsOf(one)[0], [], frame, frame)
      return NONE
    }
    if (one.type === 'CallExpression')
      return apply(invoke(one.callee, argsOf(one), frame, frame), args, argFrame)
    if (one.type === 'Identifier') {
      const name = nameOf(one)
      return apply(name === undefined ? UNKNOWN : targetsOf(name, undefined, frame), args, argFrame)
    }
    const owner =
      one.type === 'MemberExpression' && one.computed !== true ? unwrapped(one.object) : undefined
    const method = nameOf(one.property)
    if (!isNode(owner) || method === undefined) return apply(UNKNOWN, args, argFrame)
    const name = owner.type === 'Identifier' ? nameOf(owner) : undefined
    if (name !== undefined) return apply(targetsOf(name, method, frame), args, argFrame)
    if (owner.type === 'ObjectExpression')
      return apply(membersOf({ value: owner, frame }, method), args, argFrame)
    return apply(UNKNOWN, args, argFrame)
  }
  const releaseName = (name: string, frame: Frame): void => {
    for (let at: Frame | undefined = frame; at !== undefined; at = at.parent) {
      const own = at.parent === undefined && at.file === file
      if (own && values.has(name)) note(name)
      for (const entry of at.passed.get(name) ?? []) release(entry.value, entry.frame)
      for (const [key, list] of at.assigned)
        if (key === name || key.startsWith(`${name}.`))
          for (const entry of list) invoke(entry.value, [], entry.frame, entry.frame)
      for (const [key, list] of at.bindings) {
        if (key !== name && !key.startsWith(`${name}.`)) continue
        if (own && calls.has(key)) note(`${key}()`)
        else for (const bound of list) invoke(bound.value, [], lexical(bound.scope, at), at)
      }
      if (own && calls.has(name)) note(`${name}()`)
      if (at.declared.has(name)) return
    }
  }
  const release = (arg: unknown, frame: Frame): void => {
    const one = unwrapped(arg)
    if (!isNode(one)) return
    once(`release:${idOf(one)}:${idOf(frame)}`, () => released(one, frame))
  }
  const released = (one: Node, frame: Frame): void => {
    if (one.type === 'SpreadElement') return release(one.argument, frame)
    const parts =
      one.type === 'ObjectExpression'
        ? one.properties
        : one.type === 'ArrayExpression'
          ? one.elements
          : undefined
    if (parts !== undefined) {
      for (const part of Array.isArray(parts) ? parts : [])
        release(isNode(part) && part.type === 'Property' ? part.value : part, frame)
      return
    }
    const name = one.type === 'Identifier' ? nameOf(one) : undefined
    if (name !== undefined) return releaseName(name, frame)
    invoke(one, [], frame, frame)
  }
  const escape = (name: string, frame: Frame, member?: string): void => {
    for (let at = frame; at.parent !== undefined; at = at.parent) {
      if (name === 'arguments' && !at.declared.has(name) && at.argv !== undefined) {
        for (const entry of at.argv) release(entry.value, entry.frame)
        return
      }
      for (const entry of at.passed.get(name) ?? []) {
        const hit = member === undefined ? undefined : membersOf(entry, member)
        if (hit === undefined || hit.unknown) release(entry.value, entry.frame)
        for (const target of hit?.entries ?? []) release(target.value, target.frame)
      }
      if (at.declared.has(name)) return
    }
  }
  const assign = (
    name: string | undefined,
    member: string | undefined,
    value: unknown,
    frame: Frame,
  ) => {
    if (name === undefined) return
    let at = frame
    while (at.parent !== undefined && !at.declared.has(name)) at = at.parent
    if (at.parent === undefined && running) return
    const key = member === undefined ? name : `${name}.${member}`
    at.assigned.set(key, [...(at.assigned.get(key) ?? []), { value, frame }])
  }
  const touch = (callee: unknown, frame: Frame): void => {
    const one = unwrapped(callee)
    if (!isNode(one)) return
    if (one.type === 'SequenceExpression' && Array.isArray(one.expressions)) {
      walk(one.expressions.slice(0, -1), frame)
      return touch(one.expressions.at(-1), frame)
    }
    const owner =
      one.type === 'MemberExpression' && one.computed !== true ? unwrapped(one.object) : one
    const name = isNode(owner) && owner.type === 'Identifier' ? nameOf(owner) : undefined
    if (name === undefined) return walk(one, frame)
    read(name, frame)
  }
  const walk = (value: unknown, frame: Frame): void => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one, frame)
      return
    }
    if (!isNode(value)) return
    if (FUNCTIONS.has(value.type) || value.type === 'MethodDefinition') return
    if (value.type === 'PropertyDefinition' && value.static !== true) return
    if (value.type === 'Property' && value.computed !== true) return walk(value.value, frame)
    if (value.type === 'VariableDeclarator') return walk(value.init, frame)
    if (value.type === 'MemberExpression' && value.computed !== true) {
      const owner = unwrapped(value.object)
      const name = isNode(owner) && owner.type === 'Identifier' ? nameOf(owner) : undefined
      if (name === undefined) return walk(value.object, frame)
      read(name, frame)
      return escape(name, frame, nameOf(value.property))
    }
    if (value.type === 'Identifier') {
      const name = nameOf(value)
      if (name === undefined) return
      read(name, frame)
      return escape(name, frame)
    }
    if (
      value.type === 'AssignmentExpression' &&
      BINDING.has(String(value.operator)) &&
      isNode(value.left)
    ) {
      const { left } = value
      const owner = unwrapped(left.object)
      walk(value.right, frame)
      if (left.type === 'Identifier') return assign(nameOf(left), undefined, value.right, frame)
      if (left.type !== 'MemberExpression' || left.computed === true || !isNode(owner))
        return walk(left, frame)
      if (owner.type !== 'Identifier') return walk(left, frame)
      return assign(nameOf(owner), nameOf(left.property), value.right, frame)
    }
    if (value.type === 'CallExpression' || value.type === 'NewExpression') {
      const args = argsOf(value)
      touch(value.callee, frame)
      for (const arg of args) {
        const one = unwrapped(arg)
        const name = isNode(one) && one.type === 'Identifier' ? nameOf(one) : undefined
        if (name === undefined) walk(arg, frame)
        else read(name, frame)
      }
      if (loader(value, frame)) return
      const callee = calleeOf(value.callee)
      const member = isNode(callee) && callee.type === 'MemberExpression'
      const named = nameOf(member ? unwrapped(callee.object) : callee)
      const method = member ? nameOf(callee.property) : undefined
      const deferred =
        (method !== undefined && DEFERRING_METHODS.has(method)) ||
        (!member && named !== undefined && DEFERRING.has(named) && !shadowed(named, frame))
      if (!deferred) invoke(value.callee, args, frame, frame)
      return
    }
    for (const [key, child] of Object.entries(value)) if (key !== 'type') walk(child, frame)
  }
  return (root) => {
    visited.clear()
    const top = { key: '', found: new Set<string>(), tainted: false }
    stack.splice(0, stack.length, top)
    if (running && Array.isArray(root))
      for (const bound of root.filter(isRecord)) {
        const at = lexical(isNode(bound.scope) ? bound.scope : undefined, home)
        invoke(bound.value, [], at, at)
      }
    else walk(root, home)
    return [...top.found].sort()
  }
}

function runnables(name: string, node: Node): [string, unknown][] {
  if (FUNCTIONS.has(node.type)) return [[name, node]]
  const object = node.type === 'ObjectExpression'
  const members = object ? node.properties : Object(node.body).body
  const runs: [string, unknown][] = object ? [] : [[name, node]]
  for (const member of Array.isArray(members) ? members.filter(isNode) : []) {
    const key = nameOf(member.key)
    const value = unwrapped(member.value)
    const fn = isNode(value) && FUNCTIONS.has(value.type)
    const held = isNode(value) && object && BOUND.has(value.type)
    if (member.computed === true || key === undefined || member.kind === 'constructor') continue
    if (held || (fn && (object || member.static === true))) runs.push([`${name}.${key}`, value])
  }
  return runs
}

const CLASSES = new Set(['ClassDeclaration', 'ClassExpression'])

const RUNNABLE = new Set([...FUNCTIONS, ...CLASSES, 'ObjectExpression'])

const BOUND = new Set(['Identifier', 'CallExpression'])

const CALLABLE = new Set([...FUNCTIONS, ...BOUND])

function functionsIn(statements: unknown): [string, unknown][] {
  if (!Array.isArray(statements)) return []
  return statements.filter(isNode).flatMap((node): [string, unknown][] => {
    const name = nameOf(node.id)
    if (node.type === 'FunctionDeclaration' && name !== undefined) return [[name, node]]
    if (node.type !== 'VariableDeclaration' || !Array.isArray(node.declarations)) return []
    return node.declarations.filter(isNode).flatMap((declarator): [string, unknown][] => {
      const local = nameOf(declarator.id)
      const init = unwrapped(declarator.init)
      return local !== undefined && isNode(init) && FUNCTIONS.has(init.type) ? [[local, init]] : []
    })
  })
}

const shape = (value: unknown): string =>
  JSON.stringify(value, (key, part: unknown) =>
    key === 'start' || key === 'end' || key === 'name'
      ? undefined
      : typeof part === 'bigint'
        ? `${part}n`
        : part,
  )

const LAZILY = shape(
  bodyOf(
    topLevel(minifySync('lazily.js', `export ${String(lazily)}`).code, 'lazily.js')[0]?.declaration,
  ),
)

const isLazily = (fn: unknown): boolean =>
  isNode(fn) && FUNCTIONS.has(fn.type) && shape(bodyOf(fn)) === LAZILY

function exportedFunctions(body: readonly Node[]): Map<string, unknown> {
  const locals = new Map(functionsIn(body))
  const exported = new Map<string, unknown>()
  for (const node of body) {
    if (node.type !== 'ExportNamedDeclaration' || node.source !== null) continue
    for (const [name, fn] of functionsIn([node.declaration])) exported.set(name, fn)
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []
    for (const specifier of specifiers) {
      const local = nameOf(specifier.local)
      const name = nameOf(specifier.exported)
      if (local !== undefined && name !== undefined && locals.has(local))
        exported.set(name, locals.get(local))
    }
  }
  return exported
}

export function earlyReads(
  cycle: readonly string[],
  codeOf: (file: string) => string,
): EarlyRead[] {
  const bodies = new Map<string, Node[]>()
  const bodyIn = (file: string): Node[] => {
    const known = bodies.get(file) ?? topLevel(codeOf(file), file)
    bodies.set(file, known)
    return known
  }
  const exports = new Map<string, ReadonlyMap<string, unknown>>()
  const exportsOf = (file: string): ReadonlyMap<string, unknown> => {
    const known = exports.get(file) ?? exportedFunctions(bodyIn(file))
    exports.set(file, known)
    return known
  }
  const modules = new Map<string, Module>()
  const moduleOf = (file: string): Module => {
    const known = modules.get(file)
    if (known !== undefined) return known
    const body = bodyIn(file)
    const imports = new Map<string, readonly [string, string]>()
    for (const node of body) {
      if (node.type !== 'ImportDeclaration' || !isNode(node.source)) continue
      const source = String(node.source.value)
      if (!/^\..*\.m?js$/.test(source)) continue
      const from = posix.join(posix.dirname(file), source)
      const specifiers = Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []
      for (const specifier of specifiers) {
        const local = nameOf(specifier.local)
        const imported = nameOf(specifier.imported)
        if (local !== undefined) imports.set(local, [from, imported ?? ''])
      }
    }
    const scanned = scan(body)
    const lazy = new Set<string>()
    for (const [local, [from, name]] of imports)
      if (isLazily(exportsOf(from).get(name))) lazy.add(local)
    for (const [name, list] of scanned.bindings)
      if (list.some((bound) => isLazily(bound.value))) lazy.add(name)
    const made = { file, body, frame: framed(scanned, undefined, file), imports, lazy }
    modules.set(file, made)
    return made
  }
  const hoisted = new Map(cycle.map((file) => [file, hoistedExports(bodyIn(file))]))
  const reads: EarlyRead[] = []
  for (const file of cycle) {
    const { body, imports, frame } = moduleOf(file)
    const values = new Set<string>()
    const calls = new Set<string>()
    for (const [local, [from, imported]] of imports) {
      if (!cycle.includes(from)) continue
      ;(hoisted.get(from)?.has(imported) === true ? calls : values).add(local)
    }
    if (values.size === 0 && calls.size === 0) continue
    const scope = { file, values, calls, moduleOf, exportsOf }
    for (let grew = true; grew;) {
      grew = false
      const summarise = analyser(scope, true)
      for (const [name, list] of frame.bindings) {
        if (calls.has(name) || summarise(list).length === 0) continue
        calls.add(name)
        grew = true
      }
    }
    const code = codeOf(file)
    const uses = analyser(scope)
    for (const node of body) {
      if (node.type === 'ImportDeclaration' || node.type === 'FunctionDeclaration') continue
      if (node.type === 'ExportNamedDeclaration' && !isNode(node.declaration)) continue
      const names = uses(node)
      if (names.length === 0) continue
      const start = typeof node.start === 'number' ? node.start : 0
      const end = typeof node.end === 'number' ? node.end : start
      reads.push({ file, cycle, names, statement: code.slice(start, Math.min(end, start + 80)) })
    }
  }
  return reads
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
  for (const read of measurement.earlyReads) {
    violations.push({
      rule: 'chunk-cycle',
      message: `${read.file} reads ${read.names.join(', ')} while it is evaluated, from chunks that import it back (${read.cycle.join(', ')}): whichever chunk an isolate loads first runs before the others have set what it reads, and the Worker answers 500 or a handler is undefined. Read them inside a function, not at the top level of a module: ${read.statement}`,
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

function findWorkerDirectory(outDir: string): string {
  const found = readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(outDir, entry.name, 'wrangler.json')))
    .map((entry) => join(outDir, entry.name))
  const [only, ...others] = found
  if (only === undefined || others.length > 0) {
    throw new Error(`expected one Worker in the build at ${outDir}, found ${found.length}`)
  }
  return only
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

export async function main(root: string, argv: readonly string[]): Promise<number> {
  const sizesOnly = argv.includes('--sizes-only')
  const budgets = parseBudgets(readFileSync(join(root, 'budgets.json'), 'utf8'))
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  const outDir = mkdtempSync(join(tmpdir(), 'check-budgets-'))
  try {
    const workerDirectory = buildPlayground(root, outDir, env)
    const measurement = measureBuild(workerDirectory, true)
    const startup = sizesOnly ? null : measureStartup(root, workerDirectory, env)
    const admin = measureAdmin(buildAdmin(root, join(outDir, 'admin'), env))
    const ofWorker = checkRun(measurement, startup, budgets)
    const violations = [...ofWorker, ...checkAdmin(admin, budgets)]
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
